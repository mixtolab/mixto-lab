/**
 * Los servicios de la propia instalación, que las conexiones no alcanzan (ADR 0121): cómo
 * se escribe cada uno en `CONNECTOR_INSTALLATION_SERVICES` y qué servicios puede abrir
 * `CONNECTOR_INSTALLATION_ALLOW`. Se lee aquí una sola vez: la configuración lo usa para decidir
 * si arranca y la puerta a la red de los conectores para armar su lista, así que las dos entienden
 * lo mismo.
 *
 * No usa `node:net`: `core` también lo cargan componentes del navegador.
 */
import { z } from "zod";
import { isServerName } from "./plaintext-hosts";

/**
 * Los servicios que salen de la configuración y que `CONNECTOR_INSTALLATION_ALLOW` puede abrir:
 * la base de la app (`DATABASE_URL`), el almacén de objetos (`S3_ENDPOINT`), la caché
 * (`REDIS_URL`) y la dirección de la app (`APP_URL`). El puerto en que escucha la app y lo que la
 * instalación declara no se abren nunca.
 */
export const INSTALLATION_ALLOWABLE = ["database", "files", "cache", "app"] as const;
export type InstallationAllowable = (typeof INSTALLATION_ALLOWABLE)[number];

/** Un servicio declarado: el servidor y, si lo lleva, el puerto. */
export interface InstallationServiceEntry {
  /** Un nombre en minúsculas, o una IP sin corchetes. */
  readonly host: string;
  /** El puerto, o `null`: el servidor entero, en todos sus puertos. */
  readonly port: number | null;
}

const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

/** Un puerto escrito: de 1 a 65535, sin ceros a la izquierda. */
function portOf(text: string | undefined): number | null | undefined {
  if (text === undefined) return null;
  if (!/^[1-9]\d{0,4}$/.test(text)) return undefined;
  const port = Number(text);
  return port <= 65_535 ? port : undefined;
}

/**
 * Lee una entrada de `CONNECTOR_INSTALLATION_SERVICES`: `nombre`, `nombre:puerto`, una IPv4 con o
 * sin puerto, o una IPv6, sola o entre corchetes y con puerto (`[fd00::5]:8080`). Sin puerto es el
 * servidor entero. `undefined` si no se puede leer.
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
  // Una IPv6 sin corchetes no puede llevar puerto: los dos puntos ya son de la dirección.
  if (ipv6.safeParse(entry).success) return { host: entry, port: null };
  const [host = "", portText, extra] = entry.split(":");
  if (extra !== undefined) return undefined;
  const port = portOf(portText);
  if (port === undefined) return undefined;
  if (ipv4.safeParse(host).success) return { host, port };
  // Solo números y puntos que no son una IPv4 (`300.1.2.3`) no son un nombre: es una IP mal escrita.
  if (/^[\d.]+$/.test(host) || !isServerName(host)) return undefined;
  return { host, port };
}
