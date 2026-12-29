/**
 * What kind of address an IP is, to decide whether a connector can reach it. The already resolved
 * address is looked at, never the text the person wrote: that way `2130706433`, `0x7f.1` or a name
 * pointing to an internal address end up in the same check.
 *
 * An IPv6 address that carries an IPv4 inside (IPv4 written as IPv6, NAT64 translation, 6to4,
 * ISATAP) is also judged by the IPv4 it carries, and the more restrictive of the two holds.
 *
 * Whoever checks an address then delivers `formatIp` of what was read, not the text received: that
 * way what is connected to is, byte by byte, what was checked.
 */

/**
 * - `metadata`: the addresses where a cloud delivers credentials and data of the machine.
 * - `link_local`: link-local (`169.254.0.0/16`, `fe80::/10`). Almost all the metadata ones live
 *   there.
 * - `unspecified`: `0.0.0.0/8` and `::`.
 * - `multicast`.
 * - `reserved`: what is not routed or must not be used: documentation, benchmarking, broadcast,
 *   `240.0.0.0/4`, Teredo, local NAT64, the retired forms of carrying an IPv4 (`::a.b.c.d`,
 *   `::ffff:0:a.b.c.d`), and all IPv6 outside the assigned blocks.
 * - `loopback`: the machine itself (`127.0.0.0/8`, `::1`).
 * - `private`: private networks (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`).
 * - `shared`: the shared space of access providers (`100.64.0.0/10`).
 * - `public`: everything else.
 */
export const ADDRESS_KINDS = [
  "metadata",
  "link_local",
  "unspecified",
  "multicast",
  "reserved",
  "loopback",
  "private",
  "shared",
  "public",
] as const;

export type AddressKind = (typeof ADDRESS_KINDS)[number];

/** Kinds that are always blocked, whatever the installation says. */
export const ALWAYS_BLOCKED_KINDS: ReadonlySet<AddressKind> = new Set<AddressKind>([
  "metadata",
  "link_local",
  "unspecified",
  "multicast",
  "reserved",
]);

/** Kinds the installation allows or not (`CONNECTOR_PRIVATE_NETWORKS`). */
export const PRIVATE_KINDS: ReadonlySet<AddressKind> = new Set<AddressKind>([
  "loopback",
  "private",
  "shared",
]);

/** How much each kind restricts: between two, the one with the higher number holds. */
const SEVERITY: Readonly<Record<AddressKind, number>> = {
  metadata: 5,
  link_local: 4,
  unspecified: 4,
  multicast: 4,
  reserved: 4,
  loopback: 3,
  private: 2,
  shared: 2,
  public: 0,
};

export interface IpAddress {
  readonly version: 4 | 6;
  readonly bytes: Uint8Array;
  /** The zone of an IPv6 (`fe80::1%eth0`). It only makes sense in link-local. */
  readonly zone?: string;
}

export interface IpRange {
  readonly version: 4 | 6;
  readonly bytes: Uint8Array;
  readonly prefix: number;
}

// ── Reading addresses and ranges ──────────────────────────────────────────────────────────

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

function parseIpv4(text: string): Uint8Array | null {
  const match = IPV4.exec(text);
  if (!match) return null;
  const bytes = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    const part = match[i + 1] ?? "";
    // A leading zero is read as octal in some places: it is not guessed.
    if (part.length > 1 && part.startsWith("0")) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes[i] = value;
  }
  return bytes;
}

/** The groups of one half of an IPv6. The dotted IPv4 is only valid at the end of the address. */
function parseGroups(text: string, atEnd: boolean): number[] | null {
  if (text === "") return [];
  const groups: number[] = [];
  const parts = text.split(":");
  for (const [index, part] of parts.entries()) {
    if (atEnd && index === parts.length - 1 && part.includes(".")) {
      const v4 = parseIpv4(part);
      if (!v4) return null;
      groups.push(((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0));
      continue;
    }
    if (!HEX_GROUP.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function parseIpv6(text: string): Uint8Array | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = parseGroups(halves[0] ?? "", halves.length === 1);
  const tail = halves.length === 2 ? parseGroups(halves[1] ?? "", true) : [];
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => 0),
    ...tail,
  ];
  const bytes = new Uint8Array(16);
  groups.forEach((group, i) => {
    bytes[i * 2] = group >> 8;
    bytes[i * 2 + 1] = group & 0xff;
  });
  return bytes;
}

/** Reads an IP written in its usual form. Accepts IPv6 between brackets. Null if it is not one. */
export function parseIp(text: string): IpAddress | null {
  let value = text.trim();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const v4 = parseIpv4(value);
  if (v4) return { version: 4, bytes: v4 };
  const percent = value.indexOf("%");
  const zone = percent >= 0 ? value.slice(percent + 1) : undefined;
  if (zone === "") return null;
  const v6 = parseIpv6(percent >= 0 ? value.slice(0, percent) : value);
  if (!v6) return null;
  return zone === undefined ? { version: 6, bytes: v6 } : { version: 6, bytes: v6, zone };
}

/**
 * Writes an address in its usual form, from its bytes: IPv4 with dots, IPv6 in hexadecimal with the
 * longest run of zeros abbreviated. It is what is delivered to connect.
 */
export function formatIp(ip: IpAddress): string {
  if (ip.version === 4) return Array.from(ip.bytes.subarray(0, 4)).join(".");
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((ip.bytes[i] ?? 0) << 8) | (ip.bytes[i + 1] ?? 0));
  let bestStart = -1;
  let bestLength = 1;
  for (let start = 0; start < 8; start += 1) {
    let length = 0;
    while (start + length < 8 && groups[start + length] === 0) length += 1;
    if (length > bestLength) {
      bestStart = start;
      bestLength = length;
    }
  }
  const hex = (part: readonly number[]) => part.map((group) => group.toString(16)).join(":");
  const text =
    bestStart < 0
      ? hex(groups)
      : `${hex(groups.slice(0, bestStart))}::${hex(groups.slice(bestStart + bestLength))}`;
  return ip.zone === undefined ? text : `${text}%${ip.zone}`;
}

/** Reads a range (`10.0.0.0/8`, `fd00::/8`) or a single address, which is a range of one. */
export function parseIpRange(text: string): IpRange | null {
  const [address = "", prefixText, extra] = text.trim().split("/");
  if (extra !== undefined) return null;
  const ip = parseIp(address);
  if (!ip || ip.zone !== undefined) return null;
  const max = ip.version === 4 ? 32 : 128;
  if (prefixText === undefined) return { version: ip.version, bytes: ip.bytes, prefix: max };
  if (!/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  if (prefix > max) return null;
  return { version: ip.version, bytes: ip.bytes, prefix };
}

function range(text: string): IpRange {
  const parsed = parseIpRange(text);
  if (!parsed) throw new Error(`invalid built-in range ${text}`);
  return parsed;
}

/**
 * Whether the address falls in the range. An IPv4 does not fall in an IPv6 range, or the reverse.
 */
export function inRange(ip: IpAddress, target: IpRange): boolean {
  if (ip.version !== target.version) return false;
  const full = Math.floor(target.prefix / 8);
  for (let i = 0; i < full; i += 1) if (ip.bytes[i] !== target.bytes[i]) return false;
  const rest = target.prefix % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return ((ip.bytes[full] ?? 0) & mask) === ((target.bytes[full] ?? 0) & mask);
}

// ── Classifying ─────────────────────────────────────────────────────────────────────────

/**
 * Known metadata addresses. The link-local ones are already blocked for being so; the others fall
 * in ranges the installation could allow (private, shared or public), and that is why they are
 * named one by one. `fd00:ec2::/32` goes whole: in that block a cloud puts, besides the metadata,
 * the address that delivers credentials to each container.
 *
 * The list cannot be complete: there are clouds that deliver metadata at any address of their
 * private network. For those there is `CONNECTOR_BLOCKED_NETWORKS`.
 */
const METADATA = [
  "169.254.169.254/32",
  "169.254.170.2/32",
  "169.254.170.23/32",
  "100.100.100.200/32",
  "168.63.129.16/32",
  "192.0.0.192/32",
  "fd00:ec2::/32",
  "fd20:ce::254/128",
  "fd00:42::42/128",
  "fd00:a9fe:a9fe::1/128",
  "fd00:c1::a9fe:a9fe/128",
].map(range);

function table(entries: readonly (readonly [string, AddressKind])[]): [IpRange, AddressKind][] {
  return entries.map(([text, kind]) => [range(text), kind]);
}

/** IPv4 ranges. They do not overlap each other; the metadata ones are checked first. */
const IPV4_RANGES = table([
  ["0.0.0.0/8", "unspecified"],
  ["10.0.0.0/8", "private"],
  ["100.64.0.0/10", "shared"],
  ["127.0.0.0/8", "loopback"],
  ["169.254.0.0/16", "link_local"],
  ["172.16.0.0/12", "private"],
  ["192.0.0.0/24", "reserved"],
  ["192.0.2.0/24", "reserved"],
  ["192.88.99.0/24", "reserved"],
  ["192.168.0.0/16", "private"],
  ["198.18.0.0/15", "reserved"],
  ["198.51.100.0/24", "reserved"],
  ["203.0.113.0/24", "reserved"],
  ["224.0.0.0/4", "multicast"],
  ["240.0.0.0/4", "reserved"],
]);

/** IPv6 ranges that do not carry an IPv4 inside. */
const IPV6_RANGES = table([
  ["::/128", "unspecified"],
  ["::1/128", "loopback"],
  ["64:ff9b:1::/48", "reserved"],
  ["100::/64", "reserved"],
  ["2001::/32", "reserved"],
  ["2001:2::/48", "reserved"],
  ["2001:10::/28", "reserved"],
  ["2001:20::/28", "reserved"],
  ["2001:db8::/32", "reserved"],
  ["3fff::/20", "reserved"],
  ["fc00::/7", "private"],
  ["fe80::/10", "link_local"],
  ["fec0::/10", "reserved"],
  ["ff00::/8", "multicast"],
  // The public IPv6 addresses are all here; what is left outside is not assigned.
  ["2000::/3", "public"],
]);

/**
 * IPv6 ranges that carry an IPv4 inside: where it starts and what kind the IPv6 has by itself. The
 * last two forms are retired and no system uses them to reach the IPv4: they stay reserved, and if
 * the IPv4 inside is worse, that one holds.
 */
const EMBEDDING: readonly [IpRange, number, AddressKind][] = [
  [range("::ffff:0:0/96"), 12, "public"],
  [range("64:ff9b::/96"), 12, "public"],
  [range("2002::/16"), 2, "public"],
  [range("::ffff:0:0:0/96"), 12, "reserved"],
  [range("::/96"), 12, "reserved"],
];

/** `::` and `::1` fall in `::/96` but do not carry an IPv4. */
function isUnspecifiedOrLoopback(ip: IpAddress): boolean {
  return ip.bytes.subarray(0, 15).every((b) => b === 0) && (ip.bytes[15] ?? 0) <= 1;
}

/** ISATAP: in any network, the last 64 bits are `0000:5efe` or `0200:5efe` and the IPv4. */
function isIsatap(ip: IpAddress): boolean {
  const b = ip.bytes;
  return ((b[8] ?? 0) & 0xfd) === 0 && b[9] === 0 && b[10] === 0x5e && b[11] === 0xfe;
}

/** The IPv4 an IPv6 carries inside, if it carries one, and the kind of the IPv6 by itself. */
function embedding(ip: IpAddress): { inner: IpAddress; own: AddressKind } | null {
  if (ip.version !== 6 || isUnspecifiedOrLoopback(ip)) return null;
  for (const [target, start, own] of EMBEDDING) {
    if (inRange(ip, target)) {
      return { inner: { version: 4, bytes: ip.bytes.slice(start, start + 4) }, own };
    }
  }
  if (isIsatap(ip)) return { inner: { version: 4, bytes: ip.bytes.slice(12) }, own: ownKind(ip) };
  return null;
}

/** The IPv4 an IPv6 carries inside, if it carries one. */
export function embeddedIpv4(ip: IpAddress): IpAddress | null {
  return embedding(ip)?.inner ?? null;
}

/** The address and, if it is an IPv6 that carries an IPv4 inside, that one too. */
export function addressForms(ip: IpAddress): IpAddress[] {
  const inner = embeddedIpv4(ip);
  return inner ? [ip, inner] : [ip];
}

/** Whether two addresses are the same, without looking at the zone of an IPv6. */
export function sameAddress(a: IpAddress, b: IpAddress): boolean {
  if (a.version !== b.version) return false;
  const size = a.version === 4 ? 4 : 16;
  for (let i = 0; i < size; i += 1) if (a.bytes[i] !== b.bytes[i]) return false;
  return true;
}

/** Whether two addresses lead to the same place, in any of their forms (`addressForms`). */
export function sameDestination(a: IpAddress, b: IpAddress): boolean {
  const others = addressForms(b);
  return addressForms(a).some((one) => others.some((other) => sameAddress(one, other)));
}

function ownKind(ip: IpAddress): AddressKind {
  if (METADATA.some((target) => inRange(ip, target))) return "metadata";
  if (ip.version === 4) {
    if (ip.bytes.every((b) => b === 255)) return "reserved";
    return IPV4_RANGES.find(([target]) => inRange(ip, target))?.[1] ?? "public";
  }
  if (ip.zone !== undefined) return "link_local";
  return IPV6_RANGES.find(([target]) => inRange(ip, target))?.[1] ?? "reserved";
}

/** The kind of an address. For an IPv6 with an IPv4 inside, the more restrictive. */
export function classifyIp(ip: IpAddress): AddressKind {
  const found = embedding(ip);
  if (!found) return ownKind(ip);
  const own = ip.zone !== undefined ? "link_local" : found.own;
  const innerKind = ownKind(found.inner);
  return SEVERITY[innerKind] >= SEVERITY[own] ? innerKind : own;
}
