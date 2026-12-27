/**
 * La dirección de Redis (`REDIS_URL`), leída en una sola parte. La configuración la usa para
 * decidir si arranca y el adaptador de la caché para conectarse: así lo que la configuración da
 * por bueno es lo mismo que el adaptador sabe abrir.
 *
 * La forma es `redis://[usuario:clave@]servidor[:puerto][/base]`, o `rediss://` si la conexión va
 * cifrada. No se aceptan parámetros ni fragmento: un ajuste se pide con su variable, no escondido
 * en la dirección. La clave viaja aquí y en ningún otro lugar; **nada de lo que sale de este
 * archivo repite la dirección** (ni un error ni un mensaje).
 */

export const DEFAULT_REDIS_PORT = 6379;

export interface RedisTarget {
  readonly host: string;
  readonly port: number;
  /** Vacío si la dirección no trae usuario (se entra solo con clave, o sin ella). */
  readonly username: string | undefined;
  readonly password: string | undefined;
  /** El número de base, 0 si la dirección no dice cuál. */
  readonly db: number;
  /** `rediss://`: la conexión va cifrada y se comprueba el certificado del servidor. */
  readonly tls: boolean;
}

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/** Lee la dirección. Devuelve `undefined` si no tiene la forma de arriba, sin decir qué parte. */
export function readRedisUrl(text: string): RedisTarget | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;
  // Un IPv6 viene entre corchetes en la dirección y sin ellos para conectarse.
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host === "") return undefined;
  const port = url.port === "" ? DEFAULT_REDIS_PORT : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  const database = /^\/?(\d{1,5})?$/.exec(url.pathname);
  if (database === null) return undefined;
  const username = decode(url.username);
  const password = decode(url.password);
  if (username === undefined || password === undefined) return undefined;
  return {
    host,
    port,
    username: username === "" ? undefined : username,
    password: password === "" ? undefined : password,
    db: database[1] === undefined ? 0 : Number(database[1]),
    tls: url.protocol === "rediss:",
  };
}
