/**
 * What the API connector declares about itself. From the manifest come the connection form, that of
 * each resource's options, the validation and which field is stored encrypted: this connector
 * brings no screen of its own.
 *
 * A connection is a service (base address and credential). What is read from it is said by the
 * resource options: the path, where the records are inside the response and how it is paginated. It
 * has no catalog: a generic HTTP service does not say which paths it has.
 */
import type { ConnectorField, ConnectorManifest, ResourceField } from "@mixto/connectors";

export const API_CONNECTOR_ID = "http-json";

export const AUTH_TYPES = ["bearer", "header", "none"] as const;
export type AuthType = (typeof AUTH_TYPES)[number];

export const PAGINATION_STYLES = ["none", "page", "offset", "cursor", "next_url"] as const;
export type PaginationStyle = (typeof PAGINATION_STYLES)[number];

export const API_CONNECTION_FIELDS = [
  {
    key: "baseUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Service address", es: "Dirección del servicio" },
    help: {
      en: "The address every path is added to, for example https://api.example.test/v2. It cannot carry a user, a password or parameters.",
      es: "La dirección a la que se suma cada ruta, por ejemplo https://api.ejemplo.test/v2. No puede llevar usuario, contraseña ni parámetros.",
    },
    required: true,
    example: "https://api.ejemplo.test/v2",
  },
  {
    key: "authType",
    kind: "select",
    label: { en: "How to sign in", es: "Cómo identificarse" },
    required: false,
    default: "bearer",
    options: [
      {
        value: "bearer",
        label: { en: "Access token (Authorization: Bearer)", es: "Ficha de acceso (Bearer)" },
      },
      {
        value: "header",
        label: { en: "Key in a header of your choice", es: "Clave en una cabecera a elección" },
      },
      { value: "none", label: { en: "No credential", es: "Sin credencial" } },
    ],
  },
  {
    key: "headerName",
    kind: "text",
    label: { en: "Header name", es: "Nombre de la cabecera" },
    help: {
      en: "The header that carries the key, for example X-Api-Key.",
      es: "La cabecera que lleva la clave, por ejemplo X-Api-Key.",
    },
    required: true,
    example: "X-Api-Key",
    visibleWhen: { field: "authType", equals: "header" },
  },
  {
    key: "token",
    kind: "secret",
    label: { en: "Token or key", es: "Ficha o clave" },
    help: {
      en: "Use a credential that can only read. The product never writes, and this credential is the only real guarantee of it.",
      es: "Usa una credencial que solo pueda leer. El producto nunca escribe, y esa credencial es la única garantía real de ello.",
    },
    required: true,
    visibleWhen: { field: "authType", equals: ["bearer", "header"] },
  },
  {
    key: "testPath",
    kind: "text",
    label: { en: "Path to test the connection", es: "Ruta para probar la conexión" },
    help: {
      en: "A path that needs the credential and answers quickly. The test asks for it.",
      es: "Una ruta que pida la credencial y responda rápido. La prueba de conexión la pide.",
    },
    required: false,
    default: "/",
  },
  {
    key: "allowPlainHttp",
    kind: "boolean",
    label: { en: "Allow an address without encryption", es: "Permitir una dirección sin cifrado" },
    help: {
      en: "With http the traffic, credential included, travels in the clear. Use it only on a network you trust.",
      es: "Con http el tráfico, credencial incluida, viaja sin cifrar. Úsalo solo en una red de confianza.",
    },
    required: false,
    default: false,
    advanced: true,
  },
] as const satisfies readonly ConnectorField[];

const PAGED: readonly string[] = ["page", "offset", "cursor"];

export const API_RESOURCE_FIELDS = [
  {
    key: "path",
    kind: "text",
    label: { en: "Path", es: "Ruta" },
    help: {
      en: "What to read, added to the service address. It starts with a slash.",
      es: "Qué leer, se suma a la dirección del servicio. Empieza con una barra.",
    },
    required: true,
    example: "/pedidos",
  },
  {
    key: "query",
    kind: "text",
    label: { en: "Fixed parameters", es: "Parámetros fijos" },
    help: {
      en: "Parameters added to every request, like estado=abierto&orden=id. Never put a key here.",
      es: "Parámetros que se suman a cada petición, como estado=abierto&orden=id. Nunca pongas una clave aquí.",
    },
    required: false,
    example: "estado=abierto",
  },
  {
    key: "recordsPath",
    kind: "text",
    label: { en: "Where the records are", es: "Dónde están los registros" },
    help: {
      en: "The keys that lead to the list inside the answer, separated by dots, like datos.items. Leave it empty when the answer is the list itself.",
      es: "Las claves que llevan a la lista dentro de la respuesta, separadas por puntos, como datos.items. Déjalo vacío si la respuesta es la lista misma.",
    },
    required: false,
    example: "datos",
  },
  {
    key: "pagination",
    kind: "select",
    label: { en: "Pagination", es: "Paginación" },
    required: false,
    default: "none",
    options: [
      { value: "none", label: { en: "One page", es: "Una sola página" } },
      { value: "page", label: { en: "By page number", es: "Por número de página" } },
      { value: "offset", label: { en: "By offset", es: "Por desplazamiento" } },
      { value: "cursor", label: { en: "By cursor", es: "Por cursor" } },
      { value: "next_url", label: { en: "By next-page link", es: "Por enlace a la siguiente" } },
    ],
  },
  {
    key: "pageSize",
    kind: "integer",
    label: { en: "Records per page", es: "Registros por página" },
    required: false,
    default: 100,
    min: 1,
    max: 10_000,
    visibleWhen: { field: "pagination", equals: PAGED },
  },
  {
    key: "pageSizeParam",
    kind: "text",
    label: { en: "Page size parameter", es: "Parámetro del tamaño de página" },
    required: false,
    default: "limit",
    advanced: true,
    visibleWhen: { field: "pagination", equals: PAGED },
  },
  {
    key: "pageParam",
    kind: "text",
    label: { en: "Page number parameter", es: "Parámetro del número de página" },
    required: false,
    default: "page",
    advanced: true,
    visibleWhen: { field: "pagination", equals: "page" },
  },
  {
    key: "firstPage",
    kind: "integer",
    label: { en: "Number of the first page", es: "Número de la primera página" },
    required: false,
    default: 1,
    min: 0,
    max: 1_000_000,
    advanced: true,
    visibleWhen: { field: "pagination", equals: "page" },
  },
  {
    key: "offsetParam",
    kind: "text",
    label: { en: "Offset parameter", es: "Parámetro del desplazamiento" },
    required: false,
    default: "offset",
    advanced: true,
    visibleWhen: { field: "pagination", equals: "offset" },
  },
  {
    key: "cursorParam",
    kind: "text",
    label: { en: "Cursor parameter", es: "Parámetro del cursor" },
    required: false,
    default: "cursor",
    advanced: true,
    visibleWhen: { field: "pagination", equals: "cursor" },
  },
  {
    key: "nextPath",
    kind: "text",
    label: { en: "Where the next one is", es: "Dónde está la siguiente" },
    help: {
      en: "The keys that lead, inside the answer, to the cursor or to the link of the next page. When it is empty or missing, there are no more pages.",
      es: "Las claves que llevan, dentro de la respuesta, al cursor o al enlace de la siguiente página. Si está vacío o falta, no hay más páginas.",
    },
    required: true,
    example: "siguiente",
    visibleWhen: { field: "pagination", equals: ["cursor", "next_url"] },
  },
  {
    key: "maxPages",
    kind: "integer",
    label: { en: "Most requests per read", es: "Máximo de peticiones por lectura" },
    help: {
      en: "A read that needs more requests than this stops with an error instead of asking forever.",
      es: "Una lectura que necesita más peticiones que esto se detiene con un error en vez de pedir sin fin.",
    },
    required: false,
    default: 100,
    min: 1,
    max: 100_000,
    advanced: true,
  },
  {
    key: "flattenDepth",
    kind: "integer",
    label: { en: "Levels to flatten", es: "Niveles a aplanar" },
    help: {
      en: "A nested object becomes columns named cliente.nombre, down to this many levels. Deeper, and lists, stay as one JSON column. 0 leaves every nested value as JSON.",
      es: "Un objeto anidado se vuelve columnas con nombre cliente.nombre, hasta esta cantidad de niveles. Más abajo, y las listas, quedan en una sola columna JSON. Con 0 todo lo anidado queda como JSON.",
    },
    required: false,
    default: 3,
    min: 0,
    max: 10,
    advanced: true,
  },
] as const satisfies readonly ResourceField[];

export const API_MANIFEST = {
  contract: 3,
  id: API_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "JSON web service", es: "Servicio web con JSON" },
  description: {
    en: "Reads records from a web service that answers JSON, with a key in a header and paginated lists.",
    es: "Lee registros de un servicio web que responde JSON, con una clave en una cabecera y listas paginadas.",
  },
  family: "api",
  settingsVersion: 1,
  config: { fields: API_CONNECTION_FIELDS },
  resource: { fields: API_RESOURCE_FIELDS },
  // Without `catalog`: a generic HTTP service does not say which paths it has. Cancelling cuts the
  // request in progress and asks for no more pages. It reads page by page, without holding
  // everything in memory.
  capabilities: ["cancel", "streaming"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
