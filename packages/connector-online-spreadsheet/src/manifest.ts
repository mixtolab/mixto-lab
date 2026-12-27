/**
 * Lo que el conector de planilla en línea declara de sí mismo. Del manifiesto salen el formulario
 * de la conexión, el de las opciones de cada hoja, la validación y qué campo se guarda cifrado:
 * este conector no trae pantalla propia.
 *
 * Una conexión es una cuenta ante un proveedor. Qué se lee de ella lo dicen las opciones del
 * recurso: la planilla, la hoja, el rango y si la primera fila trae los encabezados. No tiene
 * catálogo a propósito: listar las planillas de una cuenta pide un permiso más ancho que leer la
 * que la persona eligió (ADR 0095), y con las opciones la pantalla de recursos de la tarea 28
 * sirve tal cual (ADR 0091).
 */
import type { ConnectorField, ConnectorManifest, ResourceField } from "@mixto/connectors";
import { GOOGLE_SHEETS_FIELDS, GOOGLE_SHEETS_ID } from "./providers/google-sheets";

export const ONLINE_SPREADSHEET_CONNECTOR_ID = "online-spreadsheet";

/**
 * Cuánto dura, como mucho, la revisión de permisos de la prueba de conexión (por defecto; el campo
 * `writeCheckMaxSeconds` de la conexión lo cambia). Es un plazo aparte del de la prueba: una cuenta
 * con muchas planillas o un proveedor lento dejan la revisión en `unknown`, no una prueba que falla.
 */
export const WRITE_CHECK_MAX_SECONDS = 10;
/**
 * Lo más que acepta ese campo. La revisión va al final de la prueba de conexión, y quien la pide
 * tiene su propio plazo para la prueba entera: con un valor más largo que ese plazo, una API de
 * archivos que no responde haría fallar la prueba entera en vez de dejar la revisión en `unknown`.
 * El conector no conoce ese plazo (no va en el contexto del contrato), así que el tope está escrito
 * aquí, y una prueba de la app lo ata al suyo: tiene que caber con un tercio de margen para los
 * pasos de antes (`resource-load-spreadsheet.test.ts`).
 */
export const WRITE_CHECK_SECONDS_CEILING = 20;
/**
 * Cuántas planillas, como mucho, mira la revisión de permisos (por defecto; el campo
 * `writeCheckMaxFiles` de la conexión lo cambia). Con más, `unknown`.
 */
export const WRITE_CHECK_MAX_FILES = 500;

export const ONLINE_SPREADSHEET_CONNECTION_FIELDS = [
  {
    key: "provider",
    kind: "select",
    label: { en: "Provider", es: "Proveedor" },
    required: false,
    default: GOOGLE_SHEETS_ID,
    options: [{ value: GOOGLE_SHEETS_ID, label: { en: "Google Sheets", es: "Google Sheets" } }],
  },
  ...GOOGLE_SHEETS_FIELDS,
  {
    key: "testSpreadsheet",
    kind: "text",
    label: { en: "Spreadsheet to test with", es: "Planilla con que probar" },
    help: {
      en: "The identifier or address of a spreadsheet shared with the account. The connection test reads it to check the account can. Leave empty to skip that step. The test also asks the service, with a second read-only permission (the data of the files shared with the account, not their content), whether the account can edit any spreadsheet: share them as a reader only.",
      es: "El identificador o la dirección de una planilla compartida con la cuenta. La prueba de conexión la lee para comprobar que la cuenta puede. Déjalo vacío para saltar ese paso. La prueba también le pregunta al servicio, con un segundo permiso de solo lectura (los datos de los archivos compartidos con la cuenta, no su contenido), si la cuenta puede editar alguna planilla: compártelas solo como lectora.",
    },
    required: false,
  },
  {
    key: "writeCheckMaxFiles",
    kind: "integer",
    label: {
      en: "Spreadsheets looked at to see whether the account can edit",
      es: "Planillas que se miran para ver si la cuenta puede editar",
    },
    help: {
      en: "The connection test looks at the spreadsheets shared with the account, up to this number. With more, and none of them editable, it says it could not find out.",
      es: "La prueba de conexión mira las planillas compartidas con la cuenta, hasta este número. Con más, y ninguna editable, dice que no pudo comprobarlo.",
    },
    required: false,
    advanced: true,
    default: WRITE_CHECK_MAX_FILES,
    min: 1,
    max: 5000,
  },
  {
    key: "writeCheckMaxSeconds",
    kind: "integer",
    label: {
      en: "Seconds that check can take",
      es: "Segundos que puede durar esa revisión",
    },
    help: {
      en: "Past this time the connection test goes on and says it could not find out whether the account can edit.",
      es: "Pasado este plazo, la prueba de conexión sigue y dice que no pudo comprobar si la cuenta puede editar.",
    },
    required: false,
    advanced: true,
    default: WRITE_CHECK_MAX_SECONDS,
    min: 1,
    max: WRITE_CHECK_SECONDS_CEILING,
  },
] as const satisfies readonly ConnectorField[];

export const ONLINE_SPREADSHEET_RESOURCE_FIELDS = [
  {
    key: "spreadsheet",
    kind: "text",
    label: { en: "Spreadsheet", es: "Planilla" },
    help: {
      en: "Its identifier or its address. It has to be shared with the connection's account.",
      es: "Su identificador o su dirección. Tiene que estar compartida con la cuenta de la conexión.",
    },
    required: true,
    example: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
  },
  {
    key: "sheet",
    kind: "text",
    label: { en: "Sheet", es: "Hoja" },
    help: {
      en: "The name of the sheet (the tab) to read, as it is written in the spreadsheet.",
      es: "El nombre de la hoja (la pestaña) que se lee, tal como está escrito en la planilla.",
    },
    required: true,
    example: "Ventas",
  },
  {
    key: "range",
    kind: "text",
    label: { en: "Range", es: "Rango" },
    help: {
      en: "The cells to read, like A1:F500, A:F or 3:200. Leave it empty to read the whole sheet.",
      es: "Las celdas que se leen, como A1:F500, A:F o 3:200. Déjalo vacío para leer toda la hoja.",
    },
    required: false,
    example: "A1:F500",
  },
  {
    key: "header",
    kind: "boolean",
    label: { en: "The first row has the headers", es: "La primera fila trae los encabezados" },
    help: {
      en: "With it, the first row of the range names the columns. Without it, the columns are called column_1, column_2 and so on.",
      es: "Con esto, la primera fila del rango da el nombre de las columnas. Sin esto, las columnas se llaman column_1, column_2 y así.",
    },
    required: false,
    default: true,
  },
] as const satisfies readonly ResourceField[];

export const ONLINE_SPREADSHEET_MANIFEST = {
  contract: 3,
  id: ONLINE_SPREADSHEET_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "Online spreadsheet", es: "Planilla en línea" },
  description: {
    en: "Reads a sheet of an online spreadsheet as a table: you choose the spreadsheet, the sheet and the range, and the types are inferred.",
    es: "Lee una hoja de una planilla en línea como tabla: eliges la planilla, la hoja y el rango, y los tipos se infieren.",
  },
  family: "tabular",
  settingsVersion: 2,
  config: { fields: ONLINE_SPREADSHEET_CONNECTION_FIELDS },
  resource: { fields: ONLINE_SPREADSHEET_RESOURCE_FIELDS },
  // Sin `catalog`. Cancelar corta la petición en curso. No declara `streaming`: el proveedor
  // entrega el rango entero en una sola respuesta y el conector lo tiene en memoria.
  capabilities: ["cancel"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
