/**
 * Qué clase de dirección es una IP, para decidir si un conector puede llegar a ella. Se mira la
 * dirección ya resuelta, nunca el texto que escribió la persona: así `2130706433`, `0x7f.1` o un
 * nombre que apunta a una dirección interna terminan en la misma revisión.
 *
 * Una dirección IPv6 que lleva una IPv4 adentro (IPv4 escrita como IPv6, traducción NAT64, 6to4,
 * ISATAP) se juzga también por la IPv4 que lleva, y vale la más restrictiva de las dos.
 *
 * Quien revisa una dirección entrega después `formatIp` de lo que leyó, no el texto que recibió:
 * así lo que se conecta es, byte por byte, lo que se revisó.
 */

/**
 * - `metadata`: las direcciones donde una nube entrega credenciales y datos de la máquina.
 * - `link_local`: enlace local (`169.254.0.0/16`, `fe80::/10`). Ahí viven casi todas las de
 *   metadatos.
 * - `unspecified`: `0.0.0.0/8` y `::`.
 * - `multicast`.
 * - `reserved`: lo que no se enruta o no se debe usar: documentación, pruebas de rendimiento,
 *   difusión, `240.0.0.0/4`, Teredo, NAT64 local, las formas retiradas de llevar una IPv4
 *   (`::a.b.c.d`, `::ffff:0:a.b.c.d`), y todo IPv6 fuera de los bloques asignados.
 * - `loopback`: la propia máquina (`127.0.0.0/8`, `::1`).
 * - `private`: redes privadas (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`).
 * - `shared`: el espacio compartido de los proveedores de acceso (`100.64.0.0/10`).
 * - `public`: todo lo demás.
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

/** Clases que se bloquean siempre, diga lo que diga la instalación. */
export const ALWAYS_BLOCKED_KINDS: ReadonlySet<AddressKind> = new Set<AddressKind>([
  "metadata",
  "link_local",
  "unspecified",
  "multicast",
  "reserved",
]);

/** Clases que la instalación permite o no (`CONNECTOR_PRIVATE_NETWORKS`). */
export const PRIVATE_KINDS: ReadonlySet<AddressKind> = new Set<AddressKind>([
  "loopback",
  "private",
  "shared",
]);

/** Cuánto restringe cada clase: entre dos, vale la de número mayor. */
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
  /** La zona de una IPv6 (`fe80::1%eth0`). Solo tiene sentido en enlace local. */
  readonly zone?: string;
}

export interface IpRange {
  readonly version: 4 | 6;
  readonly bytes: Uint8Array;
  readonly prefix: number;
}

// ── Leer direcciones y rangos ──────────────────────────────────────────────────────────

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

function parseIpv4(text: string): Uint8Array | null {
  const match = IPV4.exec(text);
  if (!match) return null;
  const bytes = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    const part = match[i + 1] ?? "";
    // Un cero a la izquierda se lee como octal en algunos lugares: no se adivina.
    if (part.length > 1 && part.startsWith("0")) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes[i] = value;
  }
  return bytes;
}

/** Los grupos de una mitad de una IPv6. La IPv4 con puntos solo vale al final de la dirección. */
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

/** Lee una IP escrita en su forma de siempre. Acepta IPv6 entre corchetes. Null si no lo es. */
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
 * Escribe una dirección en su forma de siempre, a partir de sus bytes: IPv4 con puntos, IPv6 en
 * hexadecimal con la corrida más larga de ceros abreviada. Es lo que se entrega para conectar.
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

/** Lee un rango (`10.0.0.0/8`, `fd00::/8`) o una dirección sola, que es un rango de uno. */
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

/** Si la dirección cae en el rango. Una IPv4 no cae en un rango IPv6 ni al revés. */
export function inRange(ip: IpAddress, target: IpRange): boolean {
  if (ip.version !== target.version) return false;
  const full = Math.floor(target.prefix / 8);
  for (let i = 0; i < full; i += 1) if (ip.bytes[i] !== target.bytes[i]) return false;
  const rest = target.prefix % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return ((ip.bytes[full] ?? 0) & mask) === ((target.bytes[full] ?? 0) & mask);
}

// ── Clasificar ─────────────────────────────────────────────────────────────────────────

/**
 * Direcciones de metadatos conocidas. Las de enlace local ya se bloquean por serlo; las demás
 * caen en rangos que la instalación podría permitir (privados, compartidos o públicos), y por
 * eso se nombran una por una. `fd00:ec2::/32` va entero: en ese bloque una nube pone, además de
 * los metadatos, la dirección que entrega credenciales a cada contenedor.
 *
 * La lista no puede ser completa: hay nubes que entregan los metadatos en una dirección
 * cualquiera de su red privada. Para esas está `CONNECTOR_BLOCKED_NETWORKS`.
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

/** Rangos IPv4. No se pisan entre sí; las de metadatos se revisan antes. */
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

/** Rangos IPv6 que no llevan una IPv4 adentro. */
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
  // Las direcciones públicas de IPv6 están todas aquí; lo que queda fuera no está asignado.
  ["2000::/3", "public"],
]);

/**
 * Rangos IPv6 que llevan una IPv4 adentro: dónde empieza y qué clase tiene la IPv6 por sí misma.
 * Las dos últimas formas están retiradas y ningún sistema las usa para llegar a la IPv4: quedan
 * reservadas, y si la IPv4 de adentro es peor, vale esa.
 */
const EMBEDDING: readonly [IpRange, number, AddressKind][] = [
  [range("::ffff:0:0/96"), 12, "public"],
  [range("64:ff9b::/96"), 12, "public"],
  [range("2002::/16"), 2, "public"],
  [range("::ffff:0:0:0/96"), 12, "reserved"],
  [range("::/96"), 12, "reserved"],
];

/** `::` y `::1` caen en `::/96` pero no llevan una IPv4. */
function isUnspecifiedOrLoopback(ip: IpAddress): boolean {
  return ip.bytes.subarray(0, 15).every((b) => b === 0) && (ip.bytes[15] ?? 0) <= 1;
}

/** ISATAP: en cualquier red, los últimos 64 bits son `0000:5efe` o `0200:5efe` y la IPv4. */
function isIsatap(ip: IpAddress): boolean {
  const b = ip.bytes;
  return ((b[8] ?? 0) & 0xfd) === 0 && b[9] === 0 && b[10] === 0x5e && b[11] === 0xfe;
}

/** La IPv4 que lleva adentro una IPv6, si lleva una, y la clase de la IPv6 por sí misma. */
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

/** La IPv4 que lleva adentro una IPv6, si lleva una. */
export function embeddedIpv4(ip: IpAddress): IpAddress | null {
  return embedding(ip)?.inner ?? null;
}

/** La dirección y, si es una IPv6 que lleva una IPv4 adentro, también esa. */
export function addressForms(ip: IpAddress): IpAddress[] {
  const inner = embeddedIpv4(ip);
  return inner ? [ip, inner] : [ip];
}

/** Si dos direcciones son la misma, sin mirar la zona de una IPv6. */
export function sameAddress(a: IpAddress, b: IpAddress): boolean {
  if (a.version !== b.version) return false;
  const size = a.version === 4 ? 4 : 16;
  for (let i = 0; i < size; i += 1) if (a.bytes[i] !== b.bytes[i]) return false;
  return true;
}

/** Si dos direcciones llevan al mismo lugar, en cualquiera de sus formas (`addressForms`). */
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

/** La clase de una dirección. Para una IPv6 con una IPv4 adentro, la más restrictiva. */
export function classifyIp(ip: IpAddress): AddressKind {
  const found = embedding(ip);
  if (!found) return ownKind(ip);
  const own = ip.zone !== undefined ? "link_local" : found.own;
  const innerKind = ownKind(found.inner);
  return SEVERITY[innerKind] >= SEVERITY[own] ? innerKind : own;
}
