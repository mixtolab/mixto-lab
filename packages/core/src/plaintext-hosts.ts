/**
 * Con quién acepta la instalación hablar sin cifrar (ADR 0120). Es la única respuesta a esa
 * pregunta: la usan la dirección del proveedor de identidad, la del almacén S3 y la de la base en
 * modo serverless, así que nada de esto se escribe dos veces.
 *
 * Se decide solo por el texto de la dirección. Nunca se resuelve un nombre: una resolución
 * dependería de un servidor de nombres y de cuándo se pregunta, y la respuesta de hoy no vale
 * mañana. Quien quiere hablar sin cifrar con otra máquina lo declara en `PLAINTEXT_NETWORKS`.
 *
 * No usa `node:net`: `core` también lo cargan componentes del navegador.
 */
import { z } from "zod";

const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

/** Lo que dice "esta misma máquina", sin ir a ninguna red. */
const OWN_MACHINE_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

/** Un servidor como se escribe en una dirección: sin mayúsculas y sin corchetes de IPv6. */
export function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/** Cierto si el servidor es esta misma máquina (`localhost`, `127.0.0.1` o `::1`). */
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
  // Una cola escrita como IPv4 (`::ffff:10.0.0.1`) son los dos últimos grupos.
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

/** Una IPv6 que es una IPv4 escrita como `::ffff:a.b.c.d` se toma como esa IPv4. */
function parseAddress(text: string): Address | undefined {
  const v4 = parseIpv4(text);
  if (v4 !== undefined) return v4;
  const v6 = parseIpv6(text);
  if (v6 !== undefined && v6.value >> 32n === 0xffffn) {
    return { bits: 32, value: v6.value & 0xffff_ffffn };
  }
  return v6;
}

/** Una IP o un rango (`10.0.0.0/8`): su base y cuántos bits fija. */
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

/** Cierto si el texto es una IP o un rango como `10.0.0.0/8`. */
export function isAddressOrRange(entry: string): boolean {
  return parseRange(entry) !== undefined;
}

/** Cierto si el texto es el nombre de un servidor, sin protocolo, puerto ni ruta. */
export function isServerName(entry: string): boolean {
  return entry.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(entry);
}

function inRange(address: Address, range: Address & { readonly prefix: number }): boolean {
  if (address.bits !== range.bits) return false;
  const shift = BigInt(address.bits - range.prefix);
  return address.value >> shift === range.value >> shift;
}

/**
 * Cierto si hablar sin cifrar con este servidor está permitido: es esta misma máquina, o lo cubre
 * una entrada de `declared` (`PLAINTEXT_NETWORKS`).
 *
 * - Un servidor escrito como IP calza solo con las entradas que son IP o rangos.
 * - Un servidor escrito como nombre calza solo con los nombres, y con la entrada exacta o con un
 *   subdominio suyo en el borde de una etiqueta: `bucket.minio.interno` calza con `minio.interno`
 *   y `malminio.interno` no. Los subdominios importan porque el almacén en estilo `virtual` conecta
 *   a `<contenedor>.<servidor>`.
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
