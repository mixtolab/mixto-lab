/**
 * What the files connector declares about itself. From the manifest come the form, the validation and the
 * upload screen: this connector brings no screen of its own.
 *
 * A files connection has no data to store: there is no server or credential. Each file a person uploads is a
 * resource, and how it is read is said by the resource options: the separator, whether the first row brings
 * the names, the encoding, how numbers are written, in an Excel workbook which sheet and in a JSON where the
 * rows are. It has no catalog: the tables that end up loaded are kept by the app, not the connector.
 *
 * Version 2 of what is stored (F1 task 22, ADR 0108): a resource's options add the sheet (`sheet`), optional.
 * What was stored with 1 holds as is (`upgrades` in `connector.ts`).
 *
 * Version 3 (F1b task 1, ADR 0221): JSON and JSON Lines files are read, and the options add where the rows
 * are (`recordsPath`) and the levels to flatten (`flattenDepth`). What was stored with 2 holds as is.
 *
 * Version 4 (ADR 0224): the decimal mark adds `auto` (the default value), and the options add the order of
 * dates (`dateOrder`).
 *
 * Version 5 (ADR 0238): adds `plain` and `iso`, which read as things were read before 4. What was stored with
 * 3 or less moves to them, except a chosen comma. What is from 4 holds as is.
 */
import type { ConnectorManifest } from "@mixto/connectors";
import {
  ENCODINGS,
  FILE_READ_FIELDS,
  JSON_FILE_EXTENSIONS,
  JSON_LINES_FILE_EXTENSIONS,
  TEXT_FILE_EXTENSIONS,
  WORKBOOK_FILE_EXTENSIONS,
} from "@mixto/source-kit/file-options";

export const FILES_CONNECTOR_ID = "files";

// How a file is read (the fields and their values) is shared by the connectors that read files: the
// same file, uploaded or read from outside, is read the same (`@mixto/source-kit/file-options`).
export {
  DECIMAL_SEPARATORS,
  DELIMITERS,
  type DecimalSeparator,
  type Delimiter,
  ENCODINGS,
  type Encoding,
} from "@mixto/source-kit/file-options";

/**
 * Extensions the upload accepts: the text ones, that of an Excel workbook and the JSON ones. Without a
 * dot.
 */
export const FILE_EXTENSIONS = [
  ...TEXT_FILE_EXTENSIONS,
  ...WORKBOOK_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
] as const;

/**
 * The text ones may come in any of the encodings the reader knows how to read (`ENCODINGS`, those
 * of the `encoding` field). The platform uses them to check that what is uploaded is text before
 * storing it (ADR 0079 and 0100). A workbook is not text (it is a zip): the reader checks it on
 * reading it.
 */
export const FILE_TEXT_UPLOADS = [
  ...TEXT_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
].map((extension) => ({ extension, encodings: ENCODINGS }));

export const FILES_RESOURCE_FIELDS = FILE_READ_FIELDS;

/** The drawing of the connector. The app shows it only as an image. */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8 13h8M8 17h8M11 10v10"/></svg>';

export const FILES_MANIFEST = {
  contract: 3,
  id: FILES_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "Files (CSV, Excel and JSON)", es: "Archivos (CSV, Excel y JSON)" },
  description: {
    en: "Upload a file with rows and columns and query it with SQL.",
    es: "Sube un archivo con filas y columnas y consúltalo con SQL.",
  },
  icon: ICON,
  family: "tabular",
  settingsVersion: 5,
  config: { fields: [] },
  resource: {
    fields: FILES_RESOURCE_FIELDS,
    upload: { extensions: FILE_EXTENSIONS, text: FILE_TEXT_UPLOADS },
  },
  capabilities: ["streaming", "cancel"],
  requirements: [],
} as const satisfies ConnectorManifest;
