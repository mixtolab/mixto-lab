/**
 * The addresses the person writes, checked without touching the network: `https`, or `http` only if
 * the connection allows it, and without user or password. Where they really lead is checked
 * afterwards by the network gateway (task 4), on each request. No error here repeats the address:
 * it may be a secret. (The gateway, on rejecting a destination, names the server; never the path or
 * the parameters.)
 */
import { type FieldValues, type NetworkTarget, SourceError } from "@mixto/connectors";

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

export function textOf(config: FieldValues, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Whether the connection allows unencrypted addresses. */
export function plainHttpAllowed(config: FieldValues): boolean {
  return config.allowPlainHttp === true;
}

/** Checks the scheme and the user of an already read address. */
export function assertAddressAllowed(url: URL, what: string, allowPlainHttp: boolean): void {
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && allowPlainHttp)) {
    throw invalid(`The ${what} must use https, or allow addresses without encryption`);
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid(`The ${what} cannot carry a user or a password`);
  }
}

/** Reads a written address and checks it. `what` names it with fixed words of the connector. */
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

/** The server of an address, for the network gateway to check it. */
export function targetOfUrl(url: URL): NetworkTarget {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}
