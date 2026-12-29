/**
 * Who the installation accepts talking to without encryption (ADR 0120). It is the only answer to
 * that question: the identity provider address, the S3 store address and the database one in
 * serverless mode use it, so none of this is written twice.
 *
 * It is decided only by the text of the address. A name is never resolved: a resolution would
 * depend on a name server and on when it is asked, and today's answer is no good tomorrow. Whoever
 * wants to talk to another machine without encryption declares it in `PLAINTEXT_NETWORKS`.
 *
 * It does not use `node:net`: browser components also load `core`.
 */
import { z } from "zod";

const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

/** What says "this same machine", without going to any network. */
const OWN_MACHINE_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

/** A server as written in an address: without capitals and without IPv6 brackets. */
export function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/** True if the server is this same machine (`localhost`, `127.0.0.1` or `::1`). */
export function isOwnMachineHost(host: string): boolean {
  return OWN_MACHINE_HOSTS.has(normalizeHost(host));
}

interface Address {
  readonly bits: 32 | 128;
  readonly value: bigint;
}

function parseIpv4(text: string): Address | undefined {
  if (!ipv4.safeParse(text).success) return undefined;
  let value = 0n;
  for (const octet of text.split(".")) value = (value << 8n) | BigInt(octet);
  return { bits: 32, value };
}

function parseIpv6(text: string): Address | undefined {
  if (!ipv6.safeParse(text).success) return undefined;
  let rest = text;
  // A tail written as IPv4 (`::ffff:10.0.0.1`) is the last two groups.
  const lastColon = rest.lastIndexOf(":");
  const tail = rest.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (v4 === undefined) return undefined;
    rest = `${rest.slice(0, lastColon + 1)}${(v4.value >> 16n).toString(16)}:${(v4.value & 0xffffn).toString(16)}`;
  }
  const halves = rest.split("::");
  if (halves.length > 2) return undefined;
  const groupsOf = (part: string | undefined) =>
    part === undefined || part === "" ? [] : part.split(":");
  const head = groupsOf(halves[0]);
  const after = groupsOf(halves[1]);
  const missing = 8 - head.length - after.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  let value = 0n;
  for (const group of [
    ...head,
    ...Array<string>(halves.length === 2 ? missing : 0).fill("0"),
    ...after,
  ]) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return undefined;
    value = (value << 16n) | BigInt(`0x${group}`);
  }
  return { bits: 128, value };
}

/** An IPv6 that is an IPv4 written as `::ffff:a.b.c.d` is taken as that IPv4. */
function parseAddress(text: string): Address | undefined {
  const v4 = parseIpv4(text);
  if (v4 !== undefined) return v4;
  const v6 = parseIpv6(text);
  if (v6 !== undefined && v6.value >> 32n === 0xffffn) {
    return { bits: 32, value: v6.value & 0xffff_ffffn };
  }
  return v6;
}

/** An IP or a range (`10.0.0.0/8`): its base and how many bits it fixes. */
function parseRange(entry: string): (Address & { readonly prefix: number }) | undefined {
  const slash = entry.indexOf("/");
  if (slash === -1) {
    const address = parseAddress(entry);
    return address === undefined ? undefined : { ...address, prefix: address.bits };
  }
  const text = entry.slice(slash + 1);
  if (!/^\d{1,3}$/.test(text)) return undefined;
  const base = entry.slice(0, slash);
  const address = parseIpv4(base) ?? parseIpv6(base);
  const prefix = Number(text);
  if (address === undefined || prefix > address.bits) return undefined;
  return { ...address, prefix };
}

/** True if the text is an IP or a range like `10.0.0.0/8`. */
export function isAddressOrRange(entry: string): boolean {
  return parseRange(entry) !== undefined;
}

/** True if the text is the name of a server, without protocol, port or path. */
export function isServerName(entry: string): boolean {
  return entry.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(entry);
}

function inRange(address: Address, range: Address & { readonly prefix: number }): boolean {
  if (address.bits !== range.bits) return false;
  const shift = BigInt(address.bits - range.prefix);
  return address.value >> shift === range.value >> shift;
}

/**
 * True if talking without encryption to this server is allowed: it is this same machine, or an
 * entry of `declared` (`PLAINTEXT_NETWORKS`) covers it.
 *
 * - A server written as an IP matches only the entries that are IPs or ranges.
 * - A server written as a name matches only names, with the exact entry or with a subdomain of it
 *   at a label boundary: `bucket.minio.interno` matches `minio.interno` and `malminio.interno` does
 *   not. Subdomains matter because the store in `virtual` style connects to `<bucket>.<server>`.
 */
export function allowsPlaintext(host: string, declared: readonly string[]): boolean {
  const name = normalizeHost(host);
  if (name === "") return false;
  if (isOwnMachineHost(name)) return true;
  const address = parseAddress(name);
  if (address !== undefined) {
    return declared.some((entry) => {
      const range = parseRange(entry);
      return range !== undefined && inRange(address, range);
    });
  }
  return declared.some((entry) => {
    if (isAddressOrRange(entry)) return false;
    const declaredName = normalizeHost(entry);
    return name === declaredName || name.endsWith(`.${declaredName}`);
  });
}
