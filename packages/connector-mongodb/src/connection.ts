/**
 * Opening a connection to MongoDB through the context's network gateway, and choosing which server
 * to read from.
 *
 * The driver knows how to discover on its own the servers of a replica set and connect to each one
 * with the name they announce. Here it is not allowed to: those names are said by the source, and
 * following them would skip the destination check (a source could announce an internal service).
 * That is why each server, whether the person wrote it, another announces it or the DNS says it, is
 * requested from `context.network.endpoint`, and the driver receives a single address, already
 * checked, with `directConnection`. A session reads from one server and does not change: if it
 * stops serving, the read fails and is requested again, because a cursor does not survive that
 * change either.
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

/** How long is waited for a server to answer on connecting. */
export const CONNECT_TIMEOUT_MS = 15_000;
/** How long is waited, in total, to find a server to read from. */
export const FIND_SERVER_TIMEOUT_MS = 30_000;
/** How long is waited for the server to receive a cut, or for a connection to close. */
export const CLOSE_TIMEOUT_MS = 5000;

/**
 * Waits for a promise until it is cancelled: after that, what happens with it no longer matters.
 */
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

/** Is the certificate for `serverName`? Returns why not, or `undefined` if it is. */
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
    // The name announced to the server. An address is not announced.
    ...(isIpLiteral(serverName) ? {} : { servername: serverName }),
    ...(settings.sslMode === "require"
      ? { rejectUnauthorized: false }
      : {
          rejectUnauthorized: true,
          // Against what the person wrote (or the set announced), never against the address.
          checkServerIdentity: (_host: string, certificate: { raw?: unknown }) =>
            identityProblem(certificate.raw, serverName),
        }),
  };
}

/** Up to which step of the connection test it got with a server. */
export type ReachStep = "resolve" | "connect" | "authenticate";

/** What did not let a server be used, and at which step. */
export class ReachError extends Error {
  constructor(
    readonly step: ReachStep,
    readonly error: SourceError,
  ) {
    super("The server cannot be used");
  }
}

/** An open connection to a server. */
export interface Link {
  readonly client: MongoClient;
  /** What the server says of itself. */
  readonly hello: Document;
}

/**
 * A MongoDB that does not encrypt cuts the connection when asked to, without explaining anything.
 */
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

/** Closes without failing, and without waiting too long for a server that does not answer. */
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
    // One to read and another to ask for the cut while the first waits.
    maxPoolSize: 2,
    serverMonitoringMode: "poll",
    heartbeatFrequencyMS: 30_000,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
    waitQueueTimeoutMS: CONNECT_TIMEOUT_MS,
    // A failure is said at once. The caller decides whether to ask again.
    retryReads: false,
    retryWrites: false,
  });
  let answered = false;
  client.on("serverHeartbeatSucceeded", () => {
    answered = true;
  });
  // The driver retries until its deadline; with the first failure it is already known why it is not
  // reached.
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
    // If the server had already answered, what it rejected is the credential.
    const step = answered || serverCodeOf(error) !== undefined ? "authenticate" : "connect";
    throw new ReachError(step, toSourceError(error));
  }
}

/**
 * What a server is to whoever wants to read. `any`: it is not part of a set, or distributes on its
 * own.
 */
export function roleOf(hello: Document): "any" | "primary" | "secondary" | "none" {
  if (hello.msg === "isdbgrid") return "any";
  if (hello.isreplicaset === true || hello.arbiterOnly === true) return "none";
  if (typeof hello.setName !== "string") return "any";
  if (hello.isWritablePrimary === true) return "primary";
  return hello.secondary === true ? "secondary" : "none";
}

/** The servers a replica set announces, the primary first. */
function membersOf(hello: Document): NetworkTarget[] {
  const lists: unknown[] = [[hello.primary], hello.hosts, hello.passives];
  return lists
    .flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .flatMap((name) => (typeof name === "string" ? (serverOf(name) ?? []) : []));
}

/** The set answered, but its primary server cannot be reached. */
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
 * Looks for the server to read from, starting with those the person wrote (or those behind the name
 * they wrote) and going on with those the set announces. With "a copy, if there is one" and none at
 * hand, the primary serves.
 *
 * It throws `ReachError`, unless cancelled.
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
        // The same credential is good for all: if one rejects it, the others are not tried.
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
