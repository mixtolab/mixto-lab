/**
 * The services of the installation itself, which connections never reach (ADR 0121), whatever
 * `CONNECTOR_PRIVATE_NETWORKS` says: the app's database, its object store, its cache, the app itself
 * (its address and the port it listens on) and what the installation declares in
 * `CONNECTOR_INSTALLATION_SERVICES`.
 *
 * How a destination is compared with the list. When it is compared by address is the team's decision
 * of 23 November 2026; that by name it is always compared was added by the review:
 * - **By name and port, always** (`serviceByName`): the written name (or that of each hop of a
 *   redirect) against the names of the list, and the addresses against the IPs the configuration
 *   brings written. It does not depend on what the DNS answers: the name of a service is that
 *   service.
 * - **Also by resolved address and port** if any address of the destination is private, shared,
 *   link-local or of this machine (`comparesByAddress`). That way it is not skipped with another
 *   name or with another way of writing the address. The names of the list are resolved at that
 *   moment, on each attempt: nothing is kept from one attempt to another.
 * - If all are public, only by name. Many sites fit at a public address (a platform, a managed
 *   database, a cloud's store): comparing by address would leave them all out.
 *
 * This machine is a single destination: a service that listens on all its addresses answers on any
 * of them. If a service of the list resolves to the machine itself, its port is blocked on
 * `127.0.0.0/8`, `::1` and each address of its interfaces, which are read on each attempt.
 */
import { domainToASCII } from "node:url";
import {
  INSTALLATION_ALLOWABLE,
  type InstallationAllowable,
  isOwnMachineHost,
  readInstallationService,
} from "@mixto/core";
import { classifyIp, type IpAddress, parseIp, sameAddress, sameDestination } from "./addresses";

/**
 * Which service of the installation a destination is. The error names it and it decides what
 * `CONNECTOR_INSTALLATION_ALLOW` can open:
 * - `database`, `files`, `cache` and `app` come from the configuration (`DATABASE_URL`,
 *   `S3_ENDPOINT`, `REDIS_URL` and `APP_URL`), and can be opened one by one.
 * - `listener`, the port the app listens on in this machine (`PORT`), is never opened.
 * - `declared`, what the installation names in `CONNECTOR_INSTALLATION_SERVICES`, neither: whoever
 *   does not want to block something does not declare it.
 */
export type InstallationService = InstallationAllowable | "listener" | "declared";

/** The configuration variable each service comes from, to tell whoever administers. */
export const INSTALLATION_SERVICE_VARIABLES: Readonly<Record<InstallationService, string>> = {
  database: "DATABASE_URL",
  files: "S3_ENDPOINT",
  cache: "REDIS_URL",
  app: "APP_URL",
  listener: "PORT",
  declared: "CONNECTOR_INSTALLATION_SERVICES",
};

export interface InstallationDestination {
  readonly service: InstallationService;
  /** An already normalized name (`normalizeName`), an IP, or `null`: the machine itself. */
  readonly host: string | null;
  /** The port, or `null`: the whole server, on all its ports. */
  readonly port: number | null;
}

/** The installation list, built once on startup. Its names are resolved on using it. */
export interface Installation {
  readonly destinations: readonly InstallationDestination[];
}

/** A server and its port as the configuration says them. */
export interface ServiceAddress {
  /** A name, an IP, or the path of a Unix socket (which is the machine itself). */
  readonly host: string;
  readonly port: number;
}

/**
 * What startup knows of each service, already read from the configuration and from who connects.
 */
export interface InstallationSettings {
  /** The server and port the driver of the app database connects to. */
  readonly database?: ServiceAddress | undefined;
  /** The servers the object store connects to. */
  readonly files?: readonly ServiceAddress[] | undefined;
  readonly cache?: ServiceAddress | undefined;
  /** The server and port of `APP_URL`. */
  readonly app?: ServiceAddress | undefined;
  /** The port the app listens on (`PORT`). */
  readonly listenPort?: number | undefined;
  /** `CONNECTOR_INSTALLATION_SERVICES`. */
  readonly declared?: string | readonly string[] | undefined;
  /** `CONNECTOR_INSTALLATION_ALLOW`. */
  readonly allow?: string | readonly string[] | undefined;
}

export interface InstallationProblem {
  readonly variable: "CONNECTOR_INSTALLATION_SERVICES" | "CONNECTOR_INSTALLATION_ALLOW";
  readonly problem: string;
}

export type InstallationResult =
  | { readonly ok: true; readonly installation: Installation }
  | { readonly ok: false; readonly problems: readonly InstallationProblem[] };

/**
 * A server name in a single form: without capitals, without brackets, without the final dot and in
 * its ASCII form if it is an international name (`bäse` and `xn--bse-qla` are the same). An IP
 * stays as it was written: it is compared by its bytes, not by its text.
 */
export function normalizeName(text: string): string {
  let name = text.trim().toLowerCase();
  if (name.startsWith("[") && name.endsWith("]")) name = name.slice(1, -1);
  if (name.endsWith(".")) name = name.slice(0, -1);
  if (parseIp(name)) return name;
  const ascii = domainToASCII(name);
  return ascii === "" ? name : ascii;
}

function listOf(text: string | readonly string[] | undefined): string[] {
  const items = typeof text === "string" ? text.split(",") : [...(text ?? [])];
  return items.map((item) => item.trim()).filter((item) => item !== "");
}

/**
 * A server of the configuration: the machine itself if its name says so, if it is a socket or if it
 * is an address that does not leave it. That is any of `127.0.0.0/8` and its forms in IPv6, and
 * also `0.0.0.0` and `::`: they are not a destination, and whoever connects there reaches this same
 * machine. A database written as `0.0.0.0:5432` is the one that answers on `127.0.0.1:5432`.
 */
function hostOf(host: string): string | null {
  if (host.startsWith("/") || isOwnMachineHost(host)) return null;
  const written = parseIp(host);
  if (written) {
    const kind = classifyIp(written);
    if (kind === "loopback" || kind === "unspecified") return null;
  }
  return normalizeName(host);
}

/**
 * Builds the list from the configuration. `allow` leaves out the services the installation opens on
 * purpose, and only those: the port the app listens on and what is declared always stay.
 */
export function installationFrom(settings: InstallationSettings): InstallationResult {
  const problems: InstallationProblem[] = [];
  const allowed = new Set<InstallationAllowable>();
  for (const item of listOf(settings.allow)) {
    const word = item.toLowerCase();
    const known = INSTALLATION_ALLOWABLE.find((one) => one === word);
    if (known) allowed.add(known);
    else
      problems.push({
        variable: "CONNECTOR_INSTALLATION_ALLOW",
        problem: `"${item}" is not one of ${INSTALLATION_ALLOWABLE.join(", ")}`,
      });
  }
  const destinations: InstallationDestination[] = [];
  const derived = (service: InstallationAllowable, address: ServiceAddress | undefined) => {
    if (address === undefined || allowed.has(service)) return;
    destinations.push({ service, host: hostOf(address.host), port: address.port });
  };
  derived("database", settings.database);
  for (const address of settings.files ?? []) derived("files", address);
  derived("cache", settings.cache);
  derived("app", settings.app);
  if (settings.listenPort !== undefined) {
    destinations.push({ service: "listener", host: null, port: settings.listenPort });
  }
  for (const item of listOf(settings.declared)) {
    const entry = readInstallationService(item);
    if (entry)
      destinations.push({ service: "declared", host: hostOf(entry.host), port: entry.port });
    else
      problems.push({
        variable: "CONNECTOR_INSTALLATION_SERVICES",
        problem: `"${item}" is not a server name or IP address with an optional port, like proxy:8080`,
      });
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    installation: Object.freeze({ destinations: Object.freeze(destinations) }),
  };
}

// ── Comparing ───────────────────────────────────────────────────────────────────────────

/** Whether the address is of this machine: `127.0.0.0/8`, `::1` or one of its interfaces. */
export function isThisMachine(ip: IpAddress, local: readonly IpAddress[]): boolean {
  return classifyIp(ip) === "loopback" || local.some((address) => sameDestination(ip, address));
}

/**
 * **The team's decision, in a single place:** whether a destination is also compared by address
 * (true) or only by name. By address when any of its addresses is not public or is of this machine:
 * between a public and a private one, the private one wins. By name it is always compared.
 */
export function comparesByAddress(
  addresses: readonly IpAddress[],
  local: readonly IpAddress[],
): boolean {
  return addresses.some((ip) => classifyIp(ip) !== "public" || isThisMachine(ip, local));
}

const portMatches = (destination: { readonly port: number | null }, port: number) =>
  destination.port === null || destination.port === port;

/**
 * The installation service a destination leads to by its name, or `null`. The written name is
 * looked at and, against the IPs the configuration brings written, its addresses. It holds for
 * every destination; for a public one it is the only comparison.
 */
export function serviceByName(
  host: string,
  addresses: readonly IpAddress[],
  port: number,
  installation: Installation,
): InstallationService | null {
  const name = parseIp(host) ? null : normalizeName(host);
  for (const destination of installation.destinations) {
    if (destination.host === null || !portMatches(destination, port)) continue;
    const written = parseIp(destination.host);
    const same = written
      ? addresses.some((ip) => sameDestination(ip, written))
      : name !== null && destination.host === name;
    if (same) return destination.service;
  }
  return null;
}

/** A destination of the list, resolved in this attempt. `null`: the machine itself. */
export interface ResolvedDestination {
  readonly service: InstallationService;
  readonly port: number | null;
  readonly addresses: readonly IpAddress[] | null;
}

/** The installation service an address with its port leads to, or `null`. */
export function serviceByAddress(
  ip: IpAddress,
  port: number,
  resolved: readonly ResolvedDestination[],
  local: readonly IpAddress[],
): InstallationService | null {
  const here = isThisMachine(ip, local);
  for (const destination of resolved) {
    if (!portMatches(destination, port)) continue;
    const { addresses } = destination;
    const same =
      addresses === null
        ? here
        : addresses.some(
            (address) => sameDestination(ip, address) || (here && isThisMachine(address, local)),
          );
    if (same) return destination.service;
  }
  return null;
}

/** The written addresses of this machine, read; what cannot be read as an address is left out. */
export function localAddressesFrom(texts: readonly string[]): IpAddress[] {
  const found: IpAddress[] = [];
  for (const text of texts) {
    const ip = parseIp(text);
    if (ip && !found.some((other) => sameAddress(other, ip))) found.push(ip);
  }
  return found;
}
