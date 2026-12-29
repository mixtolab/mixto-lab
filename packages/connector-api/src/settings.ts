/**
 * Reads the connection data and the options of a resource, and builds the addresses. Everything a
 * person wrote is checked here, before requesting anything from the network:
 *
 * - A path always hangs from the service address. A path that changes server (`//otro.ejemplo`,
 *   `https://otro.ejemplo`) or goes up a folder (`/../`, also written encoded, like `/..%2F`) is
 *   rejected: the credential travels in each request and must only reach the service the person
 *   chose.
 * - The credential goes in a header, never in the address. A custom header cannot be one of those
 *   that handle the connection. It travels only to the service's origin: redirects and links to
 *   another origin are not followed.
 * - Errors name the field, never the value.
 */
import {
  type ConfigOf,
  type FieldValues,
  parseFieldValues,
  type ResourceOptionsOf,
  SourceError,
} from "@mixto/connectors";
import { climbs } from "@mixto/source-kit/climbs";
import {
  type API_MANIFEST,
  API_RESOURCE_FIELDS,
  type AuthType,
  PAGINATION_STYLES,
  type PaginationStyle,
} from "./manifest";

export type ApiConfig = ConfigOf<typeof API_MANIFEST>;
export type ApiResourceOptions = ResourceOptionsOf<typeof API_MANIFEST>;

/** Headers the connection itself handles: a key cannot travel in them. */
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "accept",
  "accept-encoding",
  "user-agent",
  "range",
  "cookie",
  "origin",
  "referer",
]);

const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const MAX_QUERY_LENGTH = 2000;

export interface ApiSettings {
  /** The service address, as `URL` reads it. To request a path `serviceUrl` is used. */
  readonly base: URL;
  readonly port: number;
  /** The path the connection test requests. */
  readonly testPath: string;
  /** The header that carries the credential, if any. */
  readonly credential: { readonly name: string; readonly value: string } | null;
}

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

function portOf(url: URL): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

function serviceAddress(text: string, allowPlainHttp: boolean): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid("The service address is not valid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid("The service address must start with https:// or http://");
  }
  if (url.protocol === "http:" && !allowPlainHttp) {
    throw invalid("The service address must use https, or allow an address without encryption");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("The service address cannot carry a user or a password");
  }
  if (url.search !== "" || url.hash !== "") {
    throw invalid("The service address cannot carry parameters or a fragment");
  }
  if (url.hostname === "") throw invalid("The service address has no server");
  return url;
}

function credentialOf(
  authType: AuthType,
  headerName: string | undefined,
  token: string | undefined,
): ApiSettings["credential"] {
  if (authType === "none") return null;
  if (token === undefined || token === "") throw invalid("The connection needs a token or key");
  let name = "Authorization";
  let value = `Bearer ${token}`;
  if (authType === "header") {
    if (headerName === undefined || !HEADER_NAME.test(headerName)) {
      throw invalid("The header name is not valid");
    }
    const lower = headerName.toLowerCase();
    if (RESERVED_HEADERS.has(lower) || lower.startsWith("proxy-") || lower.startsWith("sec-")) {
      throw invalid("That header cannot carry a key");
    }
    name = headerName;
    value = token;
  }
  try {
    new Headers().set(name, value);
  } catch {
    // The error of `Headers` may repeat the value: it is not stored.
    throw invalid("The token or key has characters a header cannot carry");
  }
  return { name, value };
}

/** The connection data already validated by the manifest, ready to request. */
export function settingsOf(config: ApiConfig): ApiSettings {
  const base = serviceAddress(config.baseUrl, config.allowPlainHttp === true);
  const settings: ApiSettings = {
    base,
    port: portOf(base),
    testPath: config.testPath ?? "/",
    credential: credentialOf(config.authType ?? "bearer", config.headerName, config.token),
  };
  // The test path is checked every time the connection data is read, before requesting anything: on
  // testing it and on opening it. Saving does not call the connector (ADR 0156).
  serviceUrl(settings.base, settings.testPath);
  return settings;
}

// ── Addresses ──────────────────────────────────────────────────────────────────────────

/**
 * The address of a path inside the service. The path starts with a slash, carries no parameters
 * (they go in their own field) and does not go up a folder, not with encoded slashes or dots
 * either, and the result is always of the origin of the service address.
 *
 * Between the service address and the path a single slash is left: that of the path. The slashes at
 * the end of the address are removed here, on joining, and not before: an address without a path
 * has path `/` for `URL`, even if an empty one is assigned to it. The rest of both is left as
 * written, also a `//` inside (ADR 0155).
 */
export function serviceUrl(base: URL, path: string): URL {
  const bad = !path.startsWith("/") || path.startsWith("//") || /[?#\\\s]/.test(path);
  if (bad) throw invalid("The path must start with one slash and have no parameters or spaces");
  if (climbs(path)) {
    throw invalid("The path cannot go up a folder, not even with encoded slashes or dots");
  }
  const url = new URL(base.href);
  url.pathname = `${base.pathname.replace(/\/+$/, "")}${path}`;
  if (url.origin !== base.origin) throw invalid("The path leaves the service");
  return url;
}

/** The fixed parameters of a resource, in the order they were written. */
export function fixedParameters(text: string | undefined): [string, string][] {
  if (text === undefined || text === "") return [];
  if (text.length > MAX_QUERY_LENGTH) throw invalid("The fixed parameters are too long");
  const entries = [...new URLSearchParams(text.replace(/^\?/, "")).entries()];
  if (entries.some(([key]) => key === "")) throw invalid("A fixed parameter has no name");
  return entries;
}

/** The keys of a path inside a response (`data.items`). */
export function keysOf(text: string | undefined): string[] {
  const clean = text?.trim() ?? "";
  if (clean === "") return [];
  const keys = clean.split(".");
  if (keys.some((key) => key === "")) throw invalid("A path inside the answer has an empty part");
  return keys;
}

// ── Options of a resource ──────────────────────────────────────────────────────────────

export interface PaginationSettings {
  readonly style: PaginationStyle;
  readonly pageSize: number;
  readonly pageSizeParam: string;
  readonly pageParam: string;
  readonly firstPage: number;
  readonly offsetParam: string;
  readonly cursorParam: string;
  /** Where, in the response, the cursor or the link of the next page is. */
  readonly nextPath: readonly string[];
}

export interface ResourceSettings {
  readonly path: string;
  readonly fixed: readonly [string, string][];
  readonly recordsPath: readonly string[];
  readonly pagination: PaginationSettings;
  /** How many requests a read can make, at most. */
  readonly maxPages: number;
  readonly flattenDepth: number;
}

function textOf(values: FieldValues, key: string, fallback: string): string {
  const value = values[key];
  return typeof value === "string" ? value : fallback;
}

function numberOf(values: FieldValues, key: string, fallback: number): number {
  const value = values[key];
  return typeof value === "number" ? value : fallback;
}

/**
 * The options of a resource in the form the reader uses them. They arrive already validated and
 * complete: the contract does it before calling `read` (ADR 0066). Here they are read again to have
 * each value with its type, and what a list of fields does not say is checked: what a pagination
 * requires of the other options, and that the path does not change server.
 */
export function resourceSettingsOf(options: unknown): ResourceSettings {
  const parsed = parseFieldValues(API_RESOURCE_FIELDS, options);
  if (!parsed.ok) throw invalid("The resource options are not valid");
  const values = parsed.values;
  const style = values.pagination;
  const pagination = PAGINATION_STYLES.find((candidate) => candidate === style) ?? "none";
  const nextPath = keysOf(textOf(values, "nextPath", ""));
  if ((pagination === "cursor" || pagination === "next_url") && nextPath.length === 0) {
    throw invalid("Say where the next page is in the answer");
  }
  const path = textOf(values, "path", "");
  // It is checked now to fail before requesting; the address is built with the service one.
  serviceUrl(new URL("https://check.invalid"), path);
  return {
    path,
    fixed: fixedParameters(textOf(values, "query", "")),
    recordsPath: keysOf(textOf(values, "recordsPath", "")),
    pagination: {
      style: pagination,
      pageSize: numberOf(values, "pageSize", 100),
      pageSizeParam: textOf(values, "pageSizeParam", "limit"),
      pageParam: textOf(values, "pageParam", "page"),
      firstPage: numberOf(values, "firstPage", 1),
      offsetParam: textOf(values, "offsetParam", "offset"),
      cursorParam: textOf(values, "cursorParam", "cursor"),
      nextPath,
    },
    maxPages: numberOf(values, "maxPages", 100),
    flattenDepth: numberOf(values, "flattenDepth", 3),
  };
}
