/**
 * The services of the installation itself, which connections do not reach (ADR 0121): how each one
 * is written in `CONNECTOR_INSTALLATION_SERVICES` and which services `CONNECTOR_INSTALLATION_ALLOW`
 * can open. It is read here only once: the configuration uses it to decide whether to start and the
 * connectors' network gateway to build its list, so both understand the same.
 *
 * It does not use `node:net`: browser components also load `core`.
 */
import { z } from "zod";
import { isServerName } from "./plaintext-hosts";

/**
 * The services that come out of the configuration and that `CONNECTOR_INSTALLATION_ALLOW` can open:
 * the app's database (`DATABASE_URL`), the object store (`S3_ENDPOINT`), the cache (`REDIS_URL`)
 * and the app's address (`APP_URL`). The port the app listens on and what the installation declares
 * are never opened.
 */
export const INSTALLATION_ALLOWABLE = ["database", "files", "cache", "app"] as const;
export type InstallationAllowable = (typeof INSTALLATION_ALLOWABLE)[number];

/** A declared service: the server and, if it carries it, the port. */
export interface InstallationServiceEntry {
  /** A name in lowercase, or an IP without brackets. */
  readonly host: string;
  /** The port, or `null`: the whole server, on all its ports. */
  readonly port: number | null;
}

const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

/** A written port: from 1 to 65535, without leading zeros. */
function portOf(text: string | undefined): number | null | undefined {
  if (text === undefined) return null;
  if (!/^[1-9]\d{0,4}$/.test(text)) return undefined;
  const port = Number(text);
  return port <= 65_535 ? port : undefined;
}

/**
 * Reads an entry of `CONNECTOR_INSTALLATION_SERVICES`: `name`, `name:port`, an IPv4 with or without
 * port, or an IPv6, alone or in brackets and with port (`[fd00::5]:8080`). Without a port it is the
 * whole server. `undefined` if it cannot be read.
 */
export function readInstallationService(text: string): InstallationServiceEntry | undefined {
  const entry = text.trim().toLowerCase();
  if (entry === "") return undefined;
  const bracketed = /^\[([^\]]+)\](?::(.*))?$/.exec(entry);
  if (bracketed) {
    const [, host = "", portText] = bracketed;
    const port = portOf(portText);
    return ipv6.safeParse(host).success && port !== undefined ? { host, port } : undefined;
  }
  // An IPv6 without brackets cannot carry a port: the colons already belong to the address.
  if (ipv6.safeParse(entry).success) return { host: entry, port: null };
  const [host = "", portText, extra] = entry.split(":");
  if (extra !== undefined) return undefined;
  const port = portOf(portText);
  if (port === undefined) return undefined;
  if (ipv4.safeParse(host).success) return { host, port };
  // Only digits and dots that are not an IPv4 (`300.1.2.3`) are not a name: it is a badly written
  // IP.
  if (/^[\d.]+$/.test(host) || !isServerName(host)) return undefined;
  return { host, port };
}
