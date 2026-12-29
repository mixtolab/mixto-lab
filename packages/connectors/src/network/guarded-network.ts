/**
 * La puerta a la red de los conectores (`ConnectorNetwork`), con la revisión de destinos.
 *
 * Cada destino se revisa después de resolver el nombre y antes de conectar, y el conector se
 * conecta a la dirección revisada, no al nombre: así un nombre que cambia de dirección entre la
 * revisión y la conexión no la salta. Si un nombre resuelve a varias direcciones, todas tienen
 * que estar permitidas.
 *
 * Con la lista de la instalación (`installation`), un destino que lleva a uno de sus servicios
 * (su base, su almacén, la app...) se rechaza siempre, con las redes privadas abiertas o no
 * (ADR 0121). Cómo se compara está en `installation.ts`. Ningún error de esa regla nombra un
 * servidor ni una dirección de la configuración que la persona no haya escrito.
 *
 * `discover` only asks: what the DNS answers are unchecked destinations, and each one goes through
 * `endpoint` before connecting, with the same rules as one typed by hand (ADR 0293).
 *
 * `fetch` sigue las redirecciones por su cuenta, y revisa el destino de cada salto igual que el
 * primero. Al pasar a otro origen no lleva la credencial ni las cookies del anterior.
 *
 * La conexión sale directo de este proceso a la dirección revisada, con agentes propios: no usa
 * el agente global de Node, que puede estar armado para salir por un intermediario del entorno.
 * A un intermediario la petición le llega con el nombre, y es él quien lo resuelve y conecta, sin
 * pasar por esta revisión.
 *
 * Una dirección puede traer una credencial (en el usuario, en la ruta o en un parámetro), así que
 * ningún error de aquí la escribe entera, ni guarda como causa un error que la traiga: de un
 * destino se nombra solo el servidor.
 */
import dns, { lookup as dnsLookup } from "node:dns/promises";
import {
  Agent as HttpAgent,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { Readable } from "node:stream";
import { fitsAddressFormat } from "../address-format";
import type {
  ConnectorNetwork,
  NetworkEndpoint,
  NetworkService,
  NetworkTarget,
} from "../connector";
import { SourceError } from "../errors";
import { ALWAYS_BLOCKED_KINDS, classifyIp, formatIp, type IpAddress, parseIp } from "./addresses";
import {
  comparesByAddress,
  INSTALLATION_SERVICE_VARIABLES,
  type Installation,
  type InstallationService,
  isThisMachine,
  localAddressesFrom,
  type ResolvedDestination,
  serviceByAddress,
  serviceByName,
} from "./installation";
import { type AddressVerdict, checkIp, type NetworkPolicy } from "./policy";

/** Resuelve un nombre a todas sus direcciones. */
export type Resolver = (host: string) => Promise<readonly string[]>;

/** A server of a service, as the DNS lists it. */
export interface ServiceRecord {
  readonly name: string;
  readonly port: number;
  readonly priority: number;
  readonly weight: number;
}

/** The SRV records of a name that is already built (`_service._tcp.name`). */
export type ServiceResolver = (name: string) => Promise<readonly ServiceRecord[]>;

/** Un nombre de la lista de la instalación que no se pudo resolver: para el registro. */
export interface InstallationUnresolved {
  /** El nombre, como lo dice la configuración. */
  readonly host: string;
  readonly service: InstallationService;
  /** La variable de donde sale, para saber qué arreglar. */
  readonly variable: string;
  /** El código de la falla (`ENOTFOUND`, `EAI_AGAIN`...), si lo trae. */
  readonly code: string | undefined;
}

export interface GuardedNetworkOptions {
  readonly policy: NetworkPolicy;
  /**
   * Los servicios de la propia instalación, que no se alcanzan nunca (ADR 0121). Sin esto,
   * ninguno: es lo que reciben las pruebas y los arneses de los conectores.
   */
  readonly installation?: Installation;
  /**
   * Avisa cuando un nombre de la lista de la instalación no se pudo resolver. La puerta no escribe
   * en el registro: quien la arma decide dónde va.
   */
  readonly onInstallationUnresolved?: (problem: InstallationUnresolved) => void;
  /**
   * No llegar nunca a esta máquina: además de `127.0.0.0/8` y `::1`, cada dirección de sus
   * interfaces, también las públicas. La regla de `policy` mira la clase de la dirección, y la
   * pública de la propia máquina es `public`. La usan las imágenes (ADR 0212), cuyas direcciones
   * las escribe cualquiera; una conexión la configura quien administra.
   */
  readonly denyThisMachine?: boolean;
  /** Las direcciones de esta máquina. Para las pruebas; por defecto, las de sus interfaces. */
  readonly localAddresses?: () => readonly string[];
  /** Para las pruebas. Por defecto, el del sistema. */
  readonly resolve?: Resolver;
  /** For tests. The system's by default. */
  readonly resolveService?: ServiceResolver;
  /** Cuánto se espera sin respuesta, al resolver un nombre o en una petición, antes de cortar. */
  readonly timeoutMs?: number;
  /** Cuántas redirecciones sigue `fetch` como máximo. */
  readonly maxRedirects?: number;
}

export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([204, 205, 304]);
/** Lo que no viaja a otro origen después de una redirección. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** Lo que describe un cuerpo, y se va con él cuando una redirección lo quita. */
const BODY_HEADERS = ["content-type", "content-encoding", "content-language", "content-location"];
/** Fallas al conectar o al hablar con el servidor: no se pudo llegar a la fuente. */
const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
  "EPIPE",
  "EPROTO",
]);
/**
 * Como el agente global de Node, pero propio de cada puerta: una conexión que queda abierta se
 * vuelve a usar solo para el mismo nombre y puerto, y siempre fue a una dirección revisada.
 */
const AGENT_OPTIONS = { keepAlive: true, scheduling: "lifo", timeout: 5_000 } as const;

interface Agents {
  readonly http: HttpAgent;
  readonly https: HttpsAgent;
}

const systemResolver: Resolver = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/** Asks the system's name servers; the local hosts file has no SRV records. */
const systemServiceResolver: ServiceResolver = (name) => dns.resolveSrv(name);

/** A service name as in the names registry (RFC 6335), without its underscore. */
const SERVICE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
/** A server name in the DNS: labels made of letters, digits, `-` and `_`. */
const DNS_NAME = /^(?=.{1,253}$)[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*$/i;

const DESCRIPTIONS: Readonly<Record<string, string>> = {
  metadata: "a cloud metadata address",
  link_local: "a link-local address",
  unspecified: "an unspecified address",
  multicast: "a multicast address",
  reserved: "a reserved address",
  loopback: "this machine",
  private: "a private network",
  shared: "a shared address space",
};

const INSTALLATION_DESCRIPTIONS: Readonly<Record<InstallationService, string>> = {
  database: "this installation's database",
  files: "this installation's object storage",
  cache: "this installation's cache",
  app: "this installation's app",
  listener: "this installation's app",
  declared: "a service of this installation",
};

/** Las direcciones de las interfaces de esta máquina, leídas ahora: pueden cambiar. */
const systemLocalAddresses = (): string[] =>
  Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((one) => one.address));

/** El mismo error de un destino prohibido, nombrando el servicio de la instalación. */
function installationNotAllowed(host: string, service: InstallationService) {
  return new SourceError("configuration", "That destination is not allowed", {
    sourceMessage: `${host} leads to ${INSTALLATION_DESCRIPTIONS[service]}, which connections cannot reach`,
  });
}

function notAllowed(host: string, verdict: Exclude<AddressVerdict, { allowed: true }>) {
  const what =
    verdict.reason === "blocked_by_installation"
      ? "an address this installation blocks"
      : verdict.kind === null
        ? "an invalid address"
        : (DESCRIPTIONS[verdict.kind] ?? "an address that is not allowed");
  return new SourceError("configuration", "That destination is not allowed", {
    sourceMessage: `${host} leads to ${what}, which connections cannot reach`,
  });
}

/** El mismo error de un destino prohibido, para `denyThisMachine`. */
function thisMachineNotAllowed(host: string) {
  return new SourceError("configuration", "That destination is not allowed", {
    sourceMessage: `${host} leads to this machine, which connections cannot reach`,
  });
}

function codeOf(error: unknown): string | undefined {
  const code: unknown =
    error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** Quita los corchetes de una IPv6 y el punto final de un nombre. */
function hostOf(text: string): string {
  const host = text.trim();
  if (host.startsWith("[") && host.endsWith("]")) return host.slice(1, -1);
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

function translateError(error: unknown, host: string): unknown {
  if (error instanceof SourceError) return error;
  const code = codeOf(error);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") {
    return new SourceError("unavailable", "Could not find the server by its name", {
      sourceMessage: `${code} ${host}`,
      cause: error,
    });
  }
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") {
    return new SourceError("timeout", "The server did not answer in time", { cause: error });
  }
  if (code !== undefined && UNREACHABLE.has(code)) {
    return new SourceError("unavailable", "Could not connect to the server", {
      sourceMessage: `${code} ${host}`,
      cause: error,
    });
  }
  if (code?.startsWith("HPE_")) {
    // El error de leer la respuesta trae pegados los bytes que mandó el servidor: no se guarda.
    return new SourceError("unavailable", "The server's answer could not be read", {
      sourceMessage: `${code} ${host}`,
    });
  }
  if (code !== undefined && /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
    return new SourceError("configuration", "The server's certificate could not be verified", {
      sourceMessage: `${code} ${host}`,
      cause: error,
    });
  }
  return error;
}

function serviceTimeout(name: string): SourceError {
  return new SourceError("timeout", "The server name took too long to resolve", {
    sourceMessage: `no answer resolving the servers behind ${name}`,
  });
}

/**
 * A failure to ask for the servers of a name. Separate from `translateError`: here a refused
 * connection comes from the name server, not from the source.
 */
function serviceError(error: unknown, name: string): unknown {
  if (error instanceof SourceError) return error;
  const code = codeOf(error);
  if (code === undefined) return error;
  if (code === "ETIMEOUT" || code === "ETIMEDOUT") return serviceTimeout(name);
  if (code === "ENOTFOUND" || code === "ENODATA") {
    return new SourceError("unavailable", "Could not find any server behind that name", {
      sourceMessage: `${code} ${name}`,
    });
  }
  return new SourceError("unavailable", "The name server could not answer", {
    sourceMessage: `${code} resolving the servers behind ${name}`,
  });
}

/**
 * Espera un trabajo que no se puede detener (preguntar por un nombre), pero no más allá del plazo
 * ni de la cancelación: pasado eso se deja de esperar y lo que llegue después se descarta.
 */
function within<T>(
  work: () => Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
  late: () => unknown,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      settle();
      reject(late());
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(work)
      .then(
        (value) => {
          settle();
          resolve(value);
        },
        (error: unknown) => {
          settle();
          reject(error);
        },
      );
  });
}

interface Hop {
  url: URL;
  endpoint: NetworkEndpoint;
  method: string;
  headers: Headers;
  body: Uint8Array | null;
  signal: AbortSignal | undefined;
}

function send(hop: Hop, timeoutMs: number, agents: Agents): Promise<IncomingMessage> {
  const { url, endpoint } = hop;
  const secure = url.protocol === "https:";
  // El nombre se resuelve a la dirección ya revisada: la conexión no vuelve a preguntar.
  const lookup: LookupFunction = (_hostname, options, callback) => {
    const family = parseIp(endpoint.host)?.version ?? 4;
    if (options.all) callback(null, [{ address: endpoint.host, family }]);
    else callback(null, endpoint.host, family);
  };
  const headers: Record<string, string> = {};
  hop.headers.forEach((value, key) => {
    headers[key] = value;
  });
  if (hop.body !== null) headers["content-length"] = String(hop.body.byteLength);
  const options: RequestOptions & { servername?: string } = {
    protocol: url.protocol,
    hostname: hostOf(url.hostname),
    port: endpoint.port,
    path: `${url.pathname}${url.search}`,
    method: hop.method,
    headers,
    lookup,
    agent: secure ? agents.https : agents.http,
    ...(hop.signal ? { signal: hop.signal } : {}),
    // El certificado se comprueba contra el nombre que escribió la persona.
    ...(secure && parseIp(endpoint.serverName) === null ? { servername: endpoint.serverName } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(options, resolve);
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" }));
    });
    req.on("error", reject);
    req.end(hop.body ?? undefined);
  });
}

function toResponse(message: IncomingMessage, url: URL, redirected: boolean): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(key, one);
  }
  const status = message.statusCode ?? 502;
  const hasBody = !NULL_BODY.has(status);
  if (!hasBody) message.resume();
  const body = hasBody ? (Readable.toWeb(message) as ReadableStream<Uint8Array>) : null;
  const response = new Response(body, { status, statusText: message.statusMessage ?? "", headers });
  Object.defineProperty(response, "url", { value: url.href });
  Object.defineProperty(response, "redirected", { value: redirected });
  return response;
}

/** La puerta a la red con la revisión de destinos de esta regla. */
export function createGuardedNetwork(options: GuardedNetworkOptions): ConnectorNetwork {
  const resolve = options.resolve ?? systemResolver;
  const resolveService = options.resolveService ?? systemServiceResolver;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const agents: Agents = {
    http: new HttpAgent(AGENT_OPTIONS),
    https: new HttpsAgent(AGENT_OPTIONS),
  };
  const installation = options.installation;
  const readLocal = options.localAddresses ?? systemLocalAddresses;

  /** Pregunta por un nombre dentro del plazo y de la cancelación, como por el del destino. */
  function lookup(host: string, signal: AbortSignal | undefined): Promise<readonly string[]> {
    return within(
      () => resolve(host),
      timeoutMs,
      signal,
      () =>
        new SourceError("timeout", "The server name took too long to resolve", {
          sourceMessage: `no answer resolving ${host}`,
        }),
    );
  }

  /**
   * Resuelve ahora cada nombre de la lista de la instalación. Nada se guarda de un intento a otro:
   * un contenedor que vuelve con otra dirección o un cambio de DNS cuentan desde el intento
   * siguiente. Si un nombre no se puede resolver, no se adivina: el intento se rechaza.
   *
   * A la persona se le dice de qué variable sale y con qué código falló, nunca el nombre: es de la
   * configuración de la instalación (el servidor de su base, por ejemplo), y el mensaje de la
   * fuente lo lee quien prueba una conexión o ejecuta una consulta. El nombre va a quien arma la
   * puerta (`onInstallationUnresolved`), que lo anota en el registro.
   */
  async function resolveInstallation(
    list: Installation,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedDestination[]> {
    return Promise.all(
      list.destinations.map(async ({ service, host, port }): Promise<ResolvedDestination> => {
        if (host === null) return { service, port, addresses: null };
        const written = parseIp(host);
        if (written) return { service, port, addresses: [written] };
        let code: string | undefined;
        let addresses: IpAddress[] = [];
        try {
          addresses = (await lookup(host, signal)).flatMap((text) => parseIp(text) ?? []);
          if (addresses.length === 0) code = "ENODATA";
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          code =
            error instanceof SourceError && error.errorClass === "timeout"
              ? "ETIMEOUT"
              : (codeOf(error) ?? "EUNKNOWN");
        }
        if (code === undefined) return { service, port, addresses };
        const variable = INSTALLATION_SERVICE_VARIABLES[service];
        options.onInstallationUnresolved?.({ host, service, variable, code });
        throw new SourceError(
          "unavailable",
          "Could not check the destination against this installation's services",
          {
            sourceMessage: `a server name from ${variable} could not be resolved (${code}): connections cannot be checked until it resolves, and this installation's log says which name it is`,
          },
        );
      }),
    );
  }

  /**
   * Si el destino lleva a un servicio de la propia instalación, cuál. Por nombre, siempre; y además
   * por dirección si alguna de sus direcciones no es pública o es de esta máquina.
   *
   * El nombre va primero y no depende de nada: el destino y la lista se preguntan por separado, y
   * un DNS que reparte (o que cambia entre las dos preguntas) le da una dirección a uno y otra a
   * la otra. El nombre de un servicio es ese servicio, resuelva a lo que resuelva.
   */
  async function installationServiceOf(
    host: string,
    addresses: readonly IpAddress[],
    port: number,
    signal: AbortSignal | undefined,
  ): Promise<InstallationService | null> {
    if (installation === undefined || installation.destinations.length === 0) return null;
    const named = serviceByName(host, addresses, port, installation);
    if (named !== null) return named;
    const local = localAddressesFrom(readLocal());
    if (!comparesByAddress(addresses, local)) return null;
    const resolved = await resolveInstallation(installation, signal);
    for (const ip of addresses) {
      const service = serviceByAddress(ip, port, resolved, local);
      if (service !== null) return service;
    }
    return null;
  }

  async function checked(target: NetworkTarget, signal?: AbortSignal): Promise<NetworkEndpoint> {
    const host = hostOf(target.host).toLowerCase();
    // What cannot be a server never reaches the DNS: the question would carry the whole text.
    if (!fitsAddressFormat("server", host)) {
      throw new SourceError("configuration", "The server name is not valid");
    }
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
      throw new SourceError("configuration", "The port is not valid");
    }
    let found: readonly string[];
    if (parseIp(host)) {
      found = [host];
    } else {
      try {
        // La pregunta por el nombre entra en el plazo y en la cancelación, igual que la petición.
        found = await lookup(host, signal);
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw translateError(error, host);
      }
    }
    // Todas tienen que pasar: un nombre que apunta también a una dirección prohibida no se usa.
    const ips: IpAddress[] = [];
    for (const text of found) {
      const ip = parseIp(text);
      if (!ip) throw notAllowed(host, { allowed: false, kind: null, reason: "invalid" });
      // Lo que se bloquea siempre (metadatos, enlace local...) no espera a la lista de la
      // instalación.
      if (ALWAYS_BLOCKED_KINDS.has(classifyIp(ip))) {
        const verdict = checkIp(ip, options.policy);
        if (!verdict.allowed) throw notAllowed(host, verdict);
      }
      ips.push(ip);
    }
    if (ips.length === 0) {
      throw new SourceError("unavailable", "Could not find the server by its name", {
        sourceMessage: `no addresses for ${host}`,
      });
    }
    // Los servicios de la propia instalación, diga lo que diga la regla de las redes privadas.
    const service = await installationServiceOf(host, ips, target.port, signal);
    if (service !== null) throw installationNotAllowed(host, service);
    const addresses: string[] = [];
    const here = options.denyThisMachine === true ? localAddressesFrom(readLocal()) : null;
    for (const ip of ips) {
      const verdict = checkIp(ip, options.policy);
      if (!verdict.allowed) throw notAllowed(host, verdict);
      if (here !== null && isThisMachine(ip, here)) throw thisMachineNotAllowed(host);
      // Se entrega la dirección que se revisó, escrita de nuevo, no el texto que llegó.
      addresses.push(formatIp(ip));
    }
    const [first] = addresses;
    if (first === undefined) {
      // No pasa: `ips` no está vacía y cada una dio una dirección o un error.
      throw new SourceError("unavailable", "Could not find the server by its name", {
        sourceMessage: `no addresses for ${host}`,
      });
    }
    return { host: first, port: target.port, serverName: host };
  }

  const endpoint = (target: NetworkTarget): Promise<NetworkEndpoint> => checked(target);

  async function discover({ host, service }: NetworkService): Promise<readonly NetworkTarget[]> {
    const name = hostOf(host).toLowerCase();
    if (!DNS_NAME.test(name) || parseIp(name) !== null || !SERVICE_NAME.test(service)) {
      throw new SourceError("configuration", "The server name is not valid");
    }
    const query = `_${service.toLowerCase()}._tcp.${name}`;
    let records: readonly ServiceRecord[];
    try {
      records = await within(
        () => resolveService(query),
        timeoutMs,
        undefined,
        () => serviceTimeout(name),
      );
    } catch (error) {
      throw serviceError(error, name);
    }
    // A target that is just a dot says the service is not available there (RFC 2782).
    const servers = records.filter((record) => hostOf(record.name) !== "");
    if (servers.length === 0) throw serviceError({ code: "ENODATA" }, name);
    return [...servers]
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
      .map((record) => {
        const target = { host: hostOf(record.name).toLowerCase(), port: record.port };
        const validPort = Number.isInteger(target.port) && target.port >= 1 && target.port <= 65535;
        if (!DNS_NAME.test(target.host) || !validPort) {
          throw new SourceError("unavailable", "The servers behind that name could not be read", {
            sourceMessage: `the name server answered with an invalid server for ${name}`,
          });
        }
        return target;
      });
  }

  async function guardedFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    let url: URL;
    try {
      url = new URL(String(input));
    } catch {
      // El error de `URL` trae la dirección entera: no se guarda como causa.
      throw new SourceError("configuration", "The address is not valid");
    }
    const assertPlain = (target: URL) => {
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        throw new SourceError("configuration", "Only http and https addresses are allowed");
      }
      if (target.username !== "" || target.password !== "") {
        throw new SourceError("configuration", "An address cannot carry a user or password");
      }
    };
    assertPlain(url);
    // `Request` lee cualquier forma de cuerpo y pone su tipo; se guarda en bytes para poder
    // mandarlo de nuevo si una redirección lo pide.
    const prepared = new Request(url, { ...init, redirect: "manual" });
    let method = prepared.method;
    const headers = new Headers(prepared.headers);
    let body: Uint8Array | null = prepared.body
      ? new Uint8Array(await prepared.arrayBuffer())
      : null;
    const mode = init.redirect ?? "follow";
    const signal = init.signal ?? undefined;
    for (let hop = 0; ; hop += 1) {
      assertPlain(url);
      const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
      const target = await checked({ host: url.hostname, port }, signal);
      let message: IncomingMessage;
      try {
        message = await send(
          { url, endpoint: target, method, headers, body, signal },
          timeoutMs,
          agents,
        );
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw translateError(error, target.serverName);
      }
      const status = message.statusCode ?? 0;
      if (status < 200 || status > 599) {
        // Una respuesta no puede llevar un estado así: se corta aquí, con un error propio.
        message.destroy();
        throw new SourceError("unavailable", "The server answered with an invalid status", {
          sourceMessage: `status ${status} from ${target.serverName}`,
        });
      }
      const location = message.headers.location;
      if (!REDIRECTS.has(status) || mode === "manual" || location === undefined) {
        return toResponse(message, url, hop > 0);
      }
      message.resume();
      if (mode === "error") {
        throw new SourceError("configuration", "The server answered with a redirection");
      }
      if (hop >= maxRedirects) {
        throw new SourceError("unavailable", "The server redirected too many times");
      }
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new SourceError("unavailable", "The server answered with an invalid redirection", {
          sourceMessage: `invalid redirection from ${hostOf(url.hostname)}`,
        });
      }
      if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
        if (method !== "HEAD") method = "GET";
        body = null;
        for (const name of BODY_HEADERS) headers.delete(name);
      }
      if (next.origin !== url.origin) {
        for (const name of CREDENTIAL_HEADERS) headers.delete(name);
      }
      url = next;
    }
  }

  return Object.freeze({ endpoint, discover, fetch: guardedFetch });
}
