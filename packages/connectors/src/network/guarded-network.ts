/**
 * The connectors' gateway to the network (`ConnectorNetwork`), with the check of destinations.
 *
 * Each destination is checked after resolving the name and before connecting, and the connector
 * connects to the checked address, not to the name: that way a name that changes address between
 * the check and the connection does not skip it. If a name resolves to several addresses, all have
 * to be allowed.
 *
 * With the installation list (`installation`), a destination that leads to one of its services (its
 * database, its store, the app...) is always rejected, with private networks open or not (ADR
 * 0121). How it is compared is in `installation.ts`. No error of that rule names a server or an
 * address of the configuration that the person did not write.
 *
 * `discover` only asks: what the DNS answers are unchecked destinations, and each one goes through
 * `endpoint` before connecting, with the same rules as one typed by hand (ADR 0293).
 *
 * `fetch` follows redirects on its own, and checks the destination of each hop the same as the
 * first. On moving to another origin it does not carry the previous one's credential or cookies.
 *
 * The connection goes straight out from this process to the checked address, with its own agents:
 * it does not use Node's global agent, which may be set up to go out through an intermediary of the
 * environment. To an intermediary the request arrives with the name, and it is the one that
 * resolves it and connects, without going through this check.
 *
 * An address may bring a credential (in the user, in the path or in a parameter), so no error here
 * writes it whole, or keeps as cause an error that brings it: of a destination only the server is
 * named.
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

/** Resolves a name to all its addresses. */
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

/** A name of the installation list that could not be resolved: for the log. */
export interface InstallationUnresolved {
  /** The name, as the configuration says it. */
  readonly host: string;
  readonly service: InstallationService;
  /** The variable it comes from, to know what to fix. */
  readonly variable: string;
  /** The failure code (`ENOTFOUND`, `EAI_AGAIN`...), if it brings one. */
  readonly code: string | undefined;
}

export interface GuardedNetworkOptions {
  readonly policy: NetworkPolicy;
  /**
   * The services of the installation itself, which are never reached (ADR 0121). Without this,
   * none: it is what the tests and the harnesses of the connectors receive.
   */
  readonly installation?: Installation;
  /**
   * Warns when a name of the installation list could not be resolved. The gateway does not write to
   * the log: whoever builds it decides where it goes.
   */
  readonly onInstallationUnresolved?: (problem: InstallationUnresolved) => void;
  /**
   * Never reaching this machine: besides `127.0.0.0/8` and `::1`, each address of its interfaces,
   * also the public ones. The `policy` rule looks at the kind of the address, and the public one of
   * the machine itself is `public`. It is used by images (ADR 0212), whose addresses anyone writes;
   * a connection is configured by whoever administers.
   */
  readonly denyThisMachine?: boolean;
  /** The addresses of this machine. For tests; by default, those of its interfaces. */
  readonly localAddresses?: () => readonly string[];
  /** For tests. The system's by default. */
  readonly resolve?: Resolver;
  /** For tests. The system's by default. */
  readonly resolveService?: ServiceResolver;
  /** How long is waited without a response, on resolving a name or in a request, before cutting. */
  readonly timeoutMs?: number;
  /** How many redirects `fetch` follows at most. */
  readonly maxRedirects?: number;
}

export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([204, 205, 304]);
/** What does not travel to another origin after a redirect. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** What describes a body, and goes with it when a redirect removes it. */
const BODY_HEADERS = ["content-type", "content-encoding", "content-language", "content-location"];
/** Failures on connecting or talking to the server: the source could not be reached. */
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
 * Like Node's global agent, but each gateway's own: a connection that stays open is reused only for
 * the same name and port, and it always went to a checked address.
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

/** The addresses of the interfaces of this machine, read now: they can change. */
const systemLocalAddresses = (): string[] =>
  Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((one) => one.address));

/** The same error of a forbidden destination, naming the service of the installation. */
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

/** The same error of a forbidden destination, for `denyThisMachine`. */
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

/** Removes the brackets of an IPv6 and the final dot of a name. */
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
    // The error of reading the response comes with the bytes the server sent stuck to it: it is not
    // kept.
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
 * Waits for a job that cannot be stopped (asking for a name), but not beyond the deadline or the
 * cancellation: past that it stops being awaited and what arrives later is discarded.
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
  // The name is resolved to the already checked address: the connection does not ask again.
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
    // The certificate is checked against the name the person wrote.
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

/** The gateway to the network with the destination check of this rule. */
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

  /** Asks for a name within the deadline and the cancellation, as for the destination's. */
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
   * Resolves now each name of the installation list. Nothing is kept from one attempt to another: a
   * container that comes back with another address or a DNS change count from the next attempt. If
   * a name cannot be resolved, it is not guessed: the attempt is rejected.
   *
   * The person is told which variable it comes from and with which code it failed, never the name:
   * it is of the installation's configuration (the server of its database, for example), and the
   * source message is read by whoever tests a connection or runs a query. The name goes to whoever
   * builds the gateway (`onInstallationUnresolved`), who notes it in the log.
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
   * If the destination leads to a service of the installation itself, which one. By name, always;
   * and also by address if any of its addresses is not public or is of this machine.
   *
   * The name goes first and depends on nothing: the destination and the list are asked about
   * separately, and a DNS that rotates (or that changes between the two questions) gives one
   * address to one and another to the other. The name of a service is that service, whatever it
   * resolves to.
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
        // The question about the name falls within the deadline and the cancellation, like the
        // request.
        found = await lookup(host, signal);
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw translateError(error, host);
      }
    }
    // All have to pass: a name that also points to a forbidden address is not used.
    const ips: IpAddress[] = [];
    for (const text of found) {
      const ip = parseIp(text);
      if (!ip) throw notAllowed(host, { allowed: false, kind: null, reason: "invalid" });
      // What is always blocked (metadata, link-local...) does not wait for the installation list.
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
    // The services of the installation itself, whatever the private networks rule says.
    const service = await installationServiceOf(host, ips, target.port, signal);
    if (service !== null) throw installationNotAllowed(host, service);
    const addresses: string[] = [];
    const here = options.denyThisMachine === true ? localAddressesFrom(readLocal()) : null;
    for (const ip of ips) {
      const verdict = checkIp(ip, options.policy);
      if (!verdict.allowed) throw notAllowed(host, verdict);
      if (here !== null && isThisMachine(ip, here)) throw thisMachineNotAllowed(host);
      // The address that was checked is delivered, written again, not the text that arrived.
      addresses.push(formatIp(ip));
    }
    const [first] = addresses;
    if (first === undefined) {
      // Does not happen: `ips` is not empty and each one gave an address or an error.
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
      // The `URL` error brings the whole address: it is not kept as cause.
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
    // `Request` reads any form of body and sets its type; it is kept in bytes to be able to send it
    // again if a redirect asks for it.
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
        // A response cannot carry such a status: it is cut here, with an error of its own.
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
