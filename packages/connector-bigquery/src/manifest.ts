/**
 * Lo que el conector de la bodega declara de sí mismo. Del manifiesto salen el formulario de la
 * conexión, la validación y qué campo se guarda cifrado: este conector no trae pantalla propia.
 *
 * Los destinos de red (la dirección de la API y la de la ficha de acceso) son campos legibles y
 * no van dentro del archivo de la credencial: así cambiarlos obliga a escribir de nuevo la
 * credencial (ADR 0024) y una llave guardada nunca se manda a un destino que otro eligió.
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";

export const BIGQUERY_CONNECTOR_ID = "bigquery";

/** Dirección pública de la API de la bodega. Se usa cuando el campo queda vacío. */
export const DEFAULT_API_URL = "https://bigquery.googleapis.com";
/** Dirección pública donde se pide la ficha de acceso. Se usa cuando el campo queda vacío. */
export const DEFAULT_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** El permiso que se pide con la ficha de acceso. */
export const ACCESS_SCOPE = "https://www.googleapis.com/auth/bigquery";

/** Tope del archivo de la credencial: una llave de servicio pesa unos 2.500 caracteres. */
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
    // La documentación léxica de la fuente: dentro de un nombre entre comillas invertidas, la
    // barra invertida escapa (`\\` y `` \` ``). No se repite la comilla.
    identifierEscape: "backslash",
    // La misma documentación: en un texto entre comillas la barra invertida también escapa
    // (`\\`, `\'`), y la comilla no se repite.
    stringEscape: "backslash",
    // Una segunda sentencia necesita su punto y coma: sin él es un error de sintaxis. Y un guion
    // de varias sentencias tampoco pasa: el ensayo lo llama `SCRIPT` y la sesión lo rechaza.
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    // Sin `parameterTypes`: cada parámetro viaja con su tipo por el protocolo (`parameterType`),
    // no hay que escribirlo en la marca.
    rowLimit: "limit",
  },
  // `read_only_session`: la fuente no abre sesiones de solo lectura, pero clasifica cada
  // sentencia antes de ejecutarla (el ensayo dice qué es) y la sesión rechaza, sin lanzarla, la
  // que no es un `SELECT` y la que la fuente no clasificó. Es la segunda forma que admite la
  // capacidad desde el ADR 0066: decide la fuente, no un filtro del conector que lee el texto.
  capabilities: ["catalog", "estimate", "cancel", "streaming", "read_only_session", "async_jobs"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
