/**
 * Lee los datos de la conexión y las opciones de un recurso, y arma las direcciones. Todo lo que
 * escribió una persona se revisa aquí, antes de pedir nada a la red:
 *
 * - Una ruta siempre cuelga de la dirección del servicio. Una ruta que cambia de servidor
 *   (`//otro.ejemplo`, `https://otro.ejemplo`) o que sube de carpeta (`/../`, también escrita
 *   codificada, como `/..%2F`) se rechaza: la credencial viaja en cada petición y solo debe llegar
 *   al servicio que la persona eligió.
 * - La credencial va en una cabecera, nunca en la dirección. Una cabecera propia no puede ser
 *   una de las que manejan la conexión. Viaja solo al origen del servicio: las redirecciones y
 *   los enlaces a otro origen no se siguen.
 * - Los errores nombran el campo, nunca el valor.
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

/** Cabeceras que maneja la conexión misma: una clave no puede viajar en ellas. */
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
  /** La dirección del servicio, como la lee `URL`. Para pedir una ruta se usa `serviceUrl`. */
  readonly base: URL;
  readonly port: number;
  /** La ruta que pide la prueba de conexión. */
  readonly testPath: string;
  /** La cabecera que lleva la credencial, si hay. */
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
    // El error de `Headers` puede repetir el valor: no se guarda.
    throw invalid("The token or key has characters a header cannot carry");
  }
  return { name, value };
}

/** Los datos de la conexión ya validados por el manifiesto, listos para pedir. */
export function settingsOf(config: ApiConfig): ApiSettings {
  const base = serviceAddress(config.baseUrl, config.allowPlainHttp === true);
  const settings: ApiSettings = {
    base,
    port: portOf(base),
    testPath: config.testPath ?? "/",
    credential: credentialOf(config.authType ?? "bearer", config.headerName, config.token),
  };
  // La ruta de prueba se revisa cada vez que se leen los datos de la conexión, antes de pedir
  // nada: al probarla y al abrirla. Guardar no llama al conector (ADR 0156).
  serviceUrl(settings.base, settings.testPath);
  return settings;
}

// ── Direcciones ────────────────────────────────────────────────────────────────────────

/**
 * La dirección de una ruta dentro del servicio. La ruta empieza con una barra, no trae
 * parámetros (van en su propio campo) ni sube de carpeta, tampoco con barras o puntos codificados,
 * y el resultado es siempre del origen de la dirección del servicio.
 *
 * Entre la dirección del servicio y la ruta queda una sola barra: la de la ruta. Las barras del
 * final de la dirección se quitan aquí, al unir, y no antes: una dirección sin ruta tiene ruta
 * `/` para `URL`, aunque se le asigne una vacía. Lo demás de las dos queda como se escribió,
 * también una `//` por dentro (ADR 0155).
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

/** Los parámetros fijos de un recurso, en el orden en que se escribieron. */
export function fixedParameters(text: string | undefined): [string, string][] {
  if (text === undefined || text === "") return [];
  if (text.length > MAX_QUERY_LENGTH) throw invalid("The fixed parameters are too long");
  const entries = [...new URLSearchParams(text.replace(/^\?/, "")).entries()];
  if (entries.some(([key]) => key === "")) throw invalid("A fixed parameter has no name");
  return entries;
}

/** Las claves de una ruta dentro de una respuesta (`datos.items`). */
export function keysOf(text: string | undefined): string[] {
  const clean = text?.trim() ?? "";
  if (clean === "") return [];
  const keys = clean.split(".");
  if (keys.some((key) => key === "")) throw invalid("A path inside the answer has an empty part");
  return keys;
}

// ── Opciones de un recurso ─────────────────────────────────────────────────────────────

export interface PaginationSettings {
  readonly style: PaginationStyle;
  readonly pageSize: number;
  readonly pageSizeParam: string;
  readonly pageParam: string;
  readonly firstPage: number;
  readonly offsetParam: string;
  readonly cursorParam: string;
  /** Dónde está, en la respuesta, el cursor o el enlace de la siguiente página. */
  readonly nextPath: readonly string[];
}

export interface ResourceSettings {
  readonly path: string;
  readonly fixed: readonly [string, string][];
  readonly recordsPath: readonly string[];
  readonly pagination: PaginationSettings;
  /** Cuántas peticiones puede hacer una lectura, como mucho. */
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
 * Las opciones de un recurso en la forma en que las usa el lector. Llegan ya validadas y
 * completas: lo hace el contrato antes de llamar a `read` (ADR 0066). Aquí se leen de nuevo para
 * tener cada valor con su tipo, y se revisa lo que una lista de campos no dice: lo que una
 * paginación exige de las demás opciones, y que la ruta no cambie de servidor.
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
  // Se revisa ahora para fallar antes de pedir; la dirección se arma con la del servicio.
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
