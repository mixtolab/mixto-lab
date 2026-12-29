/**
 * The Redis address (`REDIS_URL`), read in a single place. The configuration uses it to decide
 * whether to start and the cache adapter to connect: that way what the configuration accepts is the
 * same as what the adapter knows how to open.
 *
 * The form is `redis://[user:password@]server[:port][/db]`, or `rediss://` if the connection is
 * encrypted. Neither parameters nor a fragment are accepted: a setting is asked for with its
 * variable, not hidden in the address. The password travels here and nowhere else; **nothing that
 * comes out of this file repeats the address** (neither an error nor a message).
 */

export const DEFAULT_REDIS_PORT = 6379;

export interface RedisTarget {
  readonly host: string;
  readonly port: number;
  /** Empty if the address brings no user (one gets in only with a password, or without it). */
  readonly username: string | undefined;
  readonly password: string | undefined;
  /** The database number, 0 if the address does not say which. */
  readonly db: number;
  /** `rediss://`: the connection is encrypted and the server's certificate is checked. */
  readonly tls: boolean;
}

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/**
 * Reads the address. Returns `undefined` if it does not have the form above, without saying which
 * part.
 */
export function readRedisUrl(text: string): RedisTarget | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;
  // An IPv6 comes in brackets in the address and without them to connect.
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
