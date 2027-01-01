/**
 * What the warehouse connector declares about itself. From the manifest come the connection form,
 * the validation and which field is stored encrypted: this connector brings no screen of its own.
 *
 * The network destinations (the API address and that of the access token) are readable fields and
 * do not go inside the credential file: that way changing them forces writing the credential again
 * (ADR 0024) and a stored key is never sent to a destination someone else chose.
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";

export const BIGQUERY_CONNECTOR_ID = "bigquery";

/** Public address of the warehouse API. Used when the field is left empty. */
export const DEFAULT_API_URL = "https://bigquery.googleapis.com";
/** Public address where the access token is requested. Used when the field is left empty. */
export const DEFAULT_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** The permission requested with the access token. */
export const ACCESS_SCOPE = "https://www.googleapis.com/auth/bigquery";

/** Cap of the credential file: a service key weighs about 2,500 characters. */
export const CREDENTIALS_MAX_LENGTH = 20_000;

export const BIGQUERY_CONNECTION_FIELDS = [
  {
    key: "credentials",
    kind: "secret",
    label: { en: "Service account key file", es: "Archivo de llave de la cuenta de servicio" },
    help: {
      en: "Paste the whole JSON file of a service account. Give it only the roles to run queries and read data: the product never writes, and this account is the only real guarantee of it.",
      es: "Pega el archivo JSON completo de una cuenta de servicio. Dale solo los roles para ejecutar consultas y leer datos: el producto nunca escribe, y esa cuenta es la única garantía real de ello.",
    },
    required: true,
    multiline: true,
    maxLength: CREDENTIALS_MAX_LENGTH,
  },
  {
    key: "projectId",
    kind: "text",
    label: { en: "Project", es: "Proyecto" },
    help: {
      en: "The project that runs and pays for the queries, and whose datasets are listed. If left empty, the project of the key file is used.",
      es: "El proyecto que ejecuta y paga las consultas, y cuyos conjuntos de datos se listan. Si se deja vacío, se usa el del archivo de la llave.",
    },
    required: false,
    example: "mi-proyecto-de-datos",
  },
  {
    key: "location",
    kind: "text",
    label: { en: "Data location", es: "Ubicación de los datos" },
    help: {
      en: "Where the data is stored. Leave empty to let the source decide.",
      es: "Dónde están guardados los datos. Déjalo vacío para que lo decida la fuente.",
    },
    required: false,
    advanced: true,
    example: "EU",
  },
  {
    key: "apiUrl",
    kind: "text",
    format: "web_address",
    label: { en: "API address", es: "Dirección de la API" },
    help: {
      en: "Leave empty to use the public address of the service.",
      es: "Déjala vacía para usar la dirección pública del servicio.",
    },
    required: false,
    advanced: true,
    example: "https://api.ejemplo.test",
  },
  {
    key: "tokenUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Access token address", es: "Dirección de la ficha de acceso" },
    help: {
      en: "Where the key is exchanged for a short-lived access token. Leave empty to use the public address.",
      es: "Donde la llave se cambia por una ficha de acceso de corta vida. Déjala vacía para usar la dirección pública.",
    },
    required: false,
    advanced: true,
    example: "https://acceso.ejemplo.test/token",
  },
] as const satisfies readonly ConnectorField[];

export const BIGQUERY_MANIFEST = {
  contract: 3,
  id: BIGQUERY_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "Cloud data warehouse (BigQuery)", es: "Bodega de datos en la nube (BigQuery)" },
  description: {
    en: "Reads tables and views from a cloud warehouse that charges by bytes read, with a cost estimate before each query.",
    es: "Lee tablas y vistas de una bodega en la nube que cobra por bytes leídos, con una estimación del costo antes de cada consulta.",
  },
  family: "sql",
  settingsVersion: 1,
  config: { fields: BIGQUERY_CONNECTION_FIELDS },
  dialect: {
    name: "googlesql",
    identifierQuote: "backtick",
    // The lexical documentation of the source: inside a name between backticks, the backslash
    // escapes (`\\` and `` \` ``). The quote is not repeated.
    identifierEscape: "backslash",
    // The same documentation: in a text between quotes the backslash also escapes (`\\`, `\'`), and
    // the quote is not repeated.
    stringEscape: "backslash",
    // A second statement needs its semicolon: without it it is a syntax error. And a script of
    // several statements does not get through either: the dry run calls it `SCRIPT` and the session
    // rejects it.
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    // Without `parameterTypes`: each parameter travels with its type through the protocol
    // (`parameterType`), there is no need to write it in the placeholder.
    rowLimit: "limit",
    // Without a collation of its own, a column compares its texts by their bytes.
    writtenText: { exact: true },
  },
  // `read_only_session`: the source does not open read-only sessions, but it classifies each
  // statement before running it (the dry run says what it is) and the session rejects, without
  // launching it, one that is not a `SELECT` and one the source did not classify. It is the second
  // form the capability admits since ADR 0066: the source decides, not a connector filter that
  // reads the text.
  capabilities: ["catalog", "estimate", "cancel", "streaming", "read_only_session", "async_jobs"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
