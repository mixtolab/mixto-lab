/**
 * Abrir una conexión a MongoDB por la puerta a la red del contexto, y elegir de qué servidor leer.
 *
 * El controlador sabe descubrir solo los servidores de un conjunto de réplicas y conectarse a cada
 * uno con el nombre que ellos anuncian. Aquí no se le deja: esos nombres los dice la fuente, y
 * seguirlos se saltaría la revisión de destinos (una fuente podría anunciar un servicio interno).
 * Por eso cada servidor, lo haya escrito la persona, lo anuncie otro o lo diga el DNS, se pide a
 * `context.network.endpoint`, y el controlador recibe una sola dirección, ya revisada, con
 * `directConnection`. Una sesión lee de un servidor y no cambia: si deja de atender, la lectura
 * falla y se vuelve a pedir, porque un cursor tampoco sobrevive a ese cambio.
 */
import { X509Certificate } from "node:crypto";
import {
  type ConnectorContext,
  type NetworkEndpoint,
  type NetworkTarget,
  SourceError,
} from "@mixto/connectors";
import { type Document, MongoClient, type MongoClientOptions } from "mongodb";
import { serverCodeOf, toSourceError, wasCut } from "./errors";
import { belongsTo, MAX_SERVERS, type MongodbSettings, serverOf } from "./settings";

/** Cuánto se espera a que un servidor conteste al conectar. */
export const CONNECT_TIMEOUT_MS = 15_000;
/** Cuánto se espera, en total, a encontrar un servidor del que leer. */
export const FIND_SERVER_TIMEOUT_MS = 30_000;
/** Cuánto se espera a que el servidor reciba un corte, o a que se cierre una conexión. */
export const CLOSE_TIMEOUT_MS = 5000;

/** Espera una promesa hasta que se cancele: después, lo que pase con ella ya no importa. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, work]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    work.catch(() => {});
  }
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** ¿El certificado es de `serverName`? Devuelve por qué no, o `undefined` si lo es. */
export function identityProblem(raw: unknown, serverName: string): Error | undefined {
  if (raw instanceof Uint8Array) {
    const certificate = new X509Certificate(raw);
    const matches = isIpLiteral(serverName)
      ? certificate.checkIP(serverName)
      : certificate.checkHost(serverName, { partialWildcards: false });
    if (matches !== undefined) return undefined;
  }
  return Object.assign(new Error("The certificate is not for the name of the server"), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID",
  });
}

function tlsOf(settings: MongodbSettings, serverName: string): MongoClientOptions {
  if (settings.sslMode === "disable") return { tls: false };
  return {
    tls: true,
    // El nombre que se anuncia al servidor. Una dirección no se anuncia.
    ...(isIpLiteral(serverName) ? {} : { servername: serverName }),
    ...(settings.sslMode === "require"
      ? { rejectUnauthorized: false }
      : {
          rejectUnauthorized: true,
          // Contra lo que escribió la persona (o anunció el conjunto), nunca contra la dirección.
          checkServerIdentity: (_host: string, certificate: { raw?: unknown }) =>
            identityProblem(certificate.raw, serverName),
        }),
  };
}

/** Hasta qué paso de la prueba de conexión se llegó con un servidor. */
export type ReachStep = "resolve" | "connect" | "authenticate";

/** Lo que no dejó usar un servidor, y en qué paso. */
export class ReachError extends Error {
  constructor(
    readonly step: ReachStep,
    readonly error: SourceError,
  ) {
    super("The server cannot be used");
  }
}

/** Una conexión abierta a un servidor. */
export interface Link {
  readonly client: MongoClient;
  /** Lo que el servidor dice de sí mismo. */
  readonly hello: Document;
}

/** Un MongoDB que no cifra corta la conexión al pedírselo, sin explicar nada. */
function cutWhileEncrypting(error: unknown): SourceError {
  return new SourceError(
    "unavailable",
    "The server closed the connection instead of encrypting it",
    {
      sourceMessage: toSourceError(error).sourceMessage ?? "the connection was closed",
      help: {
        text: {
          en: "Most often the server does not encrypt. Turn encryption on in the server or, if you trust the network between both, choose not to encrypt in the connection's options.",
          es: "Casi siempre es porque el servidor no cifra. Actívale el cifrado o, si confías en la red entre ambos, elige no cifrar en las opciones de la conexión.",
        },
      },
    },
  );
}

/** Cierra sin fallar, y sin esperar de más a un servidor que no contesta. */
export async function dispose(client: MongoClient): Promise<void> {
  await untilAborted(client.close(true), AbortSignal.timeout(CLOSE_TIMEOUT_MS)).catch(() => {});
}

async function reach(
  settings: MongodbSettings,
  target: NetworkTarget,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Link> {
  let endpoint: NetworkEndpoint;
  try {
    endpoint = await untilAborted(context.network.endpoint(target), signal);
  } catch (error) {
    if (signal.aborted || !(error instanceof SourceError)) throw error;
    throw new ReachError("resolve", error);
  }
  const address = endpoint.host.includes(":") ? `[${endpoint.host}]` : endpoint.host;
  const { credential } = settings;
  const client = new MongoClient(`mongodb://${address}:${endpoint.port}/`, {
    directConnection: true,
    appName: "mixto",
    ...(credential === null
      ? {}
      : {
          auth: { username: credential.user, password: credential.password },
          authSource: credential.database,
        }),
    ...tlsOf(settings, endpoint.serverName),
    // Una para leer y otra para pedir el corte mientras la primera espera.
    maxPoolSize: 2,
    serverMonitoringMode: "poll",
    heartbeatFrequencyMS: 30_000,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
    waitQueueTimeoutMS: CONNECT_TIMEOUT_MS,
    // Una falla se dice de inmediato. Quien llama decide si vuelve a pedir.
    retryReads: false,
    retryWrites: false,
  });
  let answered = false;
  client.on("serverHeartbeatSucceeded", () => {
    answered = true;
  });
  // El controlador reintenta hasta su plazo; con la primera falla ya se sabe por qué no se llega.
  const failed = new Promise<never>((_, reject) => {
    client.once("serverHeartbeatFailed", (event) => reject(event.failure));
  });
  failed.catch(() => {});
  try {
    await untilAborted(Promise.race([client.connect(), failed]), signal);
    const hello = await untilAborted(client.db("admin").command({ hello: 1 }), signal);
    return { client, hello };
  } catch (error) {
    void dispose(client);
    if (signal.aborted) throw error;
    if (settings.sslMode !== "disable" && !answered && wasCut(error)) {
      throw new ReachError("connect", cutWhileEncrypting(error));
    }
    // Si el servidor ya había contestado, lo que rechazó es la credencial.
    const step = answered || serverCodeOf(error) !== undefined ? "authenticate" : "connect";
    throw new ReachError(step, toSourceError(error));
  }
}

/** Qué es un servidor para quien quiere leer. `any`: no es parte de un conjunto, o reparte solo. */
export function roleOf(hello: Document): "any" | "primary" | "secondary" | "none" {
  if (hello.msg === "isdbgrid") return "any";
  if (hello.isreplicaset === true || hello.arbiterOnly === true) return "none";
  if (typeof hello.setName !== "string") return "any";
  if (hello.isWritablePrimary === true) return "primary";
  return hello.secondary === true ? "secondary" : "none";
}

/** Los servidores que anuncia un conjunto de réplicas, primero el principal. */
function membersOf(hello: Document): NetworkTarget[] {
  const lists: unknown[] = [[hello.primary], hello.hosts, hello.passives];
  return lists
    .flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .flatMap((name) => (typeof name === "string" ? (serverOf(name) ?? []) : []));
}

/** El conjunto contestó, pero su servidor principal no se alcanza. */
function noPrimary(hello: Document, failure: ReachError | undefined): SourceError {
  const name = typeof hello.primary === "string" ? hello.primary : undefined;
  const why = failure?.error.sourceMessage ?? failure?.error.message;
  return new SourceError("unavailable", "The main server of the replica set cannot be reached", {
    sourceMessage: [
      name === undefined ? "the replica set has no main server now" : `main server: ${name}`,
      ...(why === undefined ? [] : [why]),
    ].join("; "),
    help: {
      text: {
        en: "The servers you wrote are copies, and the main one cannot be reached with the name the replica set gives it. Make that name work from this installation, or choose to read from a copy in the connection's options.",
        es: "Los servidores que escribiste son copias, y al principal no se llega con el nombre que le da el conjunto. Haz que ese nombre funcione desde esta instalación, o elige leer de una copia en las opciones de la conexión.",
      },
    },
  });
}

/**
 * The servers to start from: the typed ones, or those the DNS lists behind the name. It asks on every
 * connection, so a change in the DNS counts from the next one. Being of the same domain does not make
 * a server good: it still has to go through the network gateway.
 */
async function startingServers(
  { servers, clusterName }: MongodbSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<readonly NetworkTarget[]> {
  if (clusterName === null) return servers;
  const { network } = context;
  try {
    if (network.discover === undefined) {
      throw new SourceError("configuration", "This network cannot look up the servers of a name");
    }
    const found = await untilAborted(
      network.discover({ host: clusterName, service: "mongodb" }),
      signal,
    );
    const stranger = found.find((target) => !belongsTo(target.host, clusterName));
    if (stranger !== undefined) {
      throw new SourceError("configuration", "The name leads to a server of another domain", {
        sourceMessage: `${clusterName} leads to ${stranger.host}, which is not of its domain`,
      });
    }
    return found;
  } catch (error) {
    if (signal.aborted || !(error instanceof SourceError)) throw error;
    throw new ReachError("resolve", error);
  }
}

/**
 * Busca el servidor del que leer, partiendo por los que escribió la persona (o los que hay detrás del
 * nombre que escribió) y siguiendo por los que anuncia el conjunto. Con «una copia, si hay» y ninguna
 * a mano, sirve el principal.
 *
 * Lanza `ReachError`, salvo que se cancele.
 */
export async function openLink(
  settings: MongodbSettings,
  context: ConnectorContext,
): Promise<Link> {
  context.signal.throwIfAborted();
  const deadline = AbortSignal.timeout(FIND_SERVER_TIMEOUT_MS);
  const signal = AbortSignal.any([context.signal, deadline]);
  const seen = new Set<string>();
  const failures = new Map<string, ReachError>();
  let spare: Link | undefined;
  let copy: Document | undefined;
  const keyOf = (target: NetworkTarget) => `${target.host.toLowerCase()} ${target.port}`;

  try {
    const queue = [...(await startingServers(settings, context, signal))];
    for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
      const key = keyOf(target);
      if (seen.has(key)) continue;
      if (seen.size >= MAX_SERVERS) break;
      seen.add(key);
      let link: Link;
      try {
        link = await reach(settings, target, context, signal);
      } catch (error) {
        // La misma credencial vale para todos: si uno la rechaza, no se prueba con los demás.
        if (!(error instanceof ReachError) || error.step === "authenticate") throw error;
        failures.set(key, error);
        continue;
      }
      const role = roleOf(link.hello);
      if (role === "any" || role === settings.readFrom) {
        const found = link;
        return found;
      }
      queue.push(...membersOf(link.hello));
      if (role === "secondary") copy ??= link.hello;
      if (role === "primary" && spare === undefined) spare = link;
      else void dispose(link.client);
    }
    if (spare !== undefined) {
      const found = spare;
      spare = undefined;
      return found;
    }
  } catch (error) {
    if (deadline.aborted && !context.signal.aborted) {
      throw new ReachError(
        "connect",
        new SourceError("timeout", "The server did not answer in time"),
      );
    }
    throw error;
  } finally {
    if (spare !== undefined) void dispose(spare.client);
  }

  if (copy !== undefined) {
    const primary = typeof copy.primary === "string" ? serverOf(copy.primary) : undefined;
    const failure = primary === undefined ? undefined : failures.get(keyOf(primary));
    throw new ReachError("connect", noPrimary(copy, failure));
  }
  const [first] = failures.values();
  if (first !== undefined) throw first;
  throw new ReachError(
    "connect",
    new SourceError("unavailable", "None of the servers can be read from now"),
  );
}
