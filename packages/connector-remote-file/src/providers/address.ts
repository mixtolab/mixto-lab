/**
 * Las direcciones que escribe la persona, revisadas sin tocar la red: `https`, o `http` solo si la
 * conexión lo permite, y sin usuario ni contraseña. A dónde llevan de verdad lo revisa después la
 * puerta a la red (tarea 4), en cada petición. Ningún error de aquí repite la dirección: puede ser
 * un secreto. (La puerta, al rechazar un destino, nombra el servidor; nunca la ruta ni los
 * parámetros.)
 */
import { type FieldValues, type NetworkTarget, SourceError } from "@mixto/connectors";

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

export function textOf(config: FieldValues, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Si la conexión permite direcciones sin cifrado. */
export function plainHttpAllowed(config: FieldValues): boolean {
  return config.allowPlainHttp === true;
}

/** Revisa el esquema y el usuario de una dirección ya leída. */
export function assertAddressAllowed(url: URL, what: string, allowPlainHttp: boolean): void {
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && allowPlainHttp)) {
    throw invalid(`The ${what} must use https, or allow addresses without encryption`);
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid(`The ${what} cannot carry a user or a password`);
  }
}

/** Lee una dirección escrita y la revisa. `what` la nombra con palabras fijas del conector. */
export function addressOf(text: string, what: string, allowPlainHttp: boolean): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(`The ${what} is not a valid address`);
  }
  assertAddressAllowed(url, what, allowPlainHttp);
  if (url.hash !== "") throw invalid(`The ${what} cannot carry a fragment (#)`);
  return url;
}

/** El servidor de una dirección, para que la puerta a la red lo revise. */
export function targetOfUrl(url: URL): NetworkTarget {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}
