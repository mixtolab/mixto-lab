/**
 * The forms an address field can declare (ADR 0295). A form says what the field accepts, so there is
 * nothing to guess about the rest: whatever is not one of these is not taken, and a person learns it
 * when typing the value and not when the connection fails.
 *
 * - `server`: the name of one server, or its IP. The port has its own field.
 * - `servers`: one or more servers separated by commas, each with its port if it needs one. Or, on
 *   its own, `…+srv://` and a name: the servers behind it are listed in the DNS (ADR 0293). Nothing
 *   else goes in it: no user, port, path or parameters.
 * - `web_address`: `https://` or `http://`, a server, its port and a path. No user, password,
 *   parameters or fragment. An `@` in the path is written `%40`.
 */
import { parseIp } from "./network/addresses";

export const ADDRESS_FORMATS = ["server", "servers", "web_address"] as const;
export type AddressFormat = (typeof ADDRESS_FORMATS)[number];

/** Letters of any language, digits, `-` and `_`, in parts separated by dots. */
const SERVER_NAME = /^[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)*\.?$/u;
const ZONE = /^[\w.-]+$/;
const WITH_PORT = /^(\[[^[\]]*\]|[^:]*):(\d{1,5})$/;
/** `<source>+srv://` and a name, with the `/` that is often left at the end. */
const NAME_WITH_SERVERS = /^[a-z][a-z0-9.-]*\+srv:\/\/([^/]+)\/?$/i;
/** Without spaces, backslashes, `@`, `?` or `#`: what is left is a server and a path. */
const WEB_ADDRESS = /^https?:\/\/[^\s\\@?#]+$/i;

function isServer(text: string): boolean {
  if (SERVER_NAME.test(text)) return true;
  const ip = parseIp(text);
  return ip !== null && (ip.zone === undefined || ZONE.test(ip.zone));
}

function isServerWithPort(text: string): boolean {
  const [, server, port] = WITH_PORT.exec(text) ?? [];
  if (server === undefined) return isServer(text);
  return isServer(server) && Number(port) >= 1 && Number(port) <= 65_535;
}

function isNameWithServers(text: string): boolean {
  const [, name] = NAME_WITH_SERVERS.exec(text) ?? [];
  // An IP is already a server: the DNS lists nothing behind it.
  return name !== undefined && SERVER_NAME.test(name) && parseIp(name) === null;
}

function isWebAddress(text: string): boolean {
  if (!WEB_ADDRESS.test(text)) return false;
  try {
    return isServer(new URL(text).hostname);
  } catch {
    return false;
  }
}

export function fitsAddressFormat(format: AddressFormat, value: string): boolean {
  const text = value.trim();
  switch (format) {
    case "server":
      return isServer(text);
    case "servers": {
      if (isNameWithServers(text)) return true;
      // A comma left at the end is not another server.
      const servers = text.split(",").filter((one) => one.trim() !== "");
      return servers.length > 0 && servers.every((one) => isServerWithPort(one.trim()));
    }
    case "web_address":
      return isWebAddress(text);
  }
}
