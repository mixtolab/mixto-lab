/**
 * What the online spreadsheet connector declares about itself. From the manifest come the
 * connection form, that of each sheet's options, the validation and which field is stored
 * encrypted: this connector brings no screen of its own.
 *
 * A connection is an account with a provider. What is read from it is said by the resource options:
 * the spreadsheet, the sheet, the range and whether the first row brings the headers. It has no
 * catalog on purpose: listing the spreadsheets of an account asks for a wider permission than
 * reading the one the person chose (ADR 0095), and with the options the resources screen of task 28
 * works as is (ADR 0091).
 */
import type { ConnectorField, ConnectorManifest, ResourceField } from "@mixto/connectors";
import { GOOGLE_SHEETS_FIELDS, GOOGLE_SHEETS_ID } from "./providers/google-sheets";

export const ONLINE_SPREADSHEET_CONNECTOR_ID = "online-spreadsheet";

/**
 * How long, at most, the permission check of the connection test lasts (by default; the connection's
 * `writeCheckMaxSeconds` field changes it). It is a deadline apart from that of the test: an account
 * with many spreadsheets or a slow provider leave the check at `unknown`, not a test that fails.
 */
export const WRITE_CHECK_MAX_SECONDS = 10;
/**
 * The most that field accepts. The check goes at the end of the connection test, and whoever asks
 * for it has their own deadline for the whole test: with a value longer than that deadline, a files
 * API that does not answer would make the whole test fail instead of leaving the check at
 * `unknown`. The connector does not know that deadline (it does not go in the contract context), so
 * the cap is written here, and an app test ties it to its own: it has to fit with a third of margin
 * for the steps before (`resource-load-spreadsheet.test.ts`).
 */
export const WRITE_CHECK_SECONDS_CEILING = 20;
/**
 * How many spreadsheets, at most, the permission check looks at (by default; the connection's
 * `writeCheckMaxFiles` field changes it). With more, `unknown`.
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
  // Without `catalog`. Cancelling cuts the request in progress. It does not declare `streaming`:
  // the provider delivers the whole range in a single response and the connector holds it in
  // memory.
  capabilities: ["cancel"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
