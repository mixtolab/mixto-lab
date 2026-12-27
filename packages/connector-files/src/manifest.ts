/**
 * Lo que el conector de archivos declara de sí mismo. Del manifiesto salen el formulario, la
 * validación y la pantalla de carga: este conector no trae pantalla propia.
 *
 * Una conexión de archivos no tiene datos que guardar: no hay servidor ni credencial. Cada archivo
 * que sube una persona es un recurso, y cómo se lee lo dicen las opciones del recurso: el
 * separador, si la primera fila trae los nombres, la codificación, cómo se escriben los números,
 * en un libro de Excel qué hoja y en un JSON dónde están las filas. No tiene catálogo: las tablas que quedan cargadas las lleva la
 * app, no el conector.
 *
 * Versión 2 de lo guardado (tarea 22 de F1, ADR 0108): las opciones de un recurso suman la hoja
 * (`sheet`), opcional. Lo guardado con la 1 vale tal cual (`upgrades` en `connector.ts`).
 *
 * Versión 3 (F1b tarea 1, ADR 0221): se leen archivos JSON y JSON Lines, y las opciones suman
 * dónde están las filas (`recordsPath`) y los niveles a aplanar (`flattenDepth`). Lo guardado con
 * la 2 vale tal cual.
 *
 * Versión 4 (ADR 0224): la marca decimal suma `auto` (el valor por defecto), y las opciones suman el
 * orden de las fechas (`dateOrder`).
 *
 * Versión 5 (ADR 0238): suman `plain` y `iso`, que leen como se leía antes de la 4. Lo guardado con
 * la 3 o menos pasa a ellos, salvo una coma elegida. Lo de la 4 vale tal cual.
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

// Cómo se lee un archivo (los campos y sus valores) lo comparten los conectores que leen archivos:
// el mismo archivo, subido o leído de afuera, se lee igual (`@mixto/source-kit/file-options`).
export {
  DECIMAL_SEPARATORS,
  DELIMITERS,
  type DecimalSeparator,
  type Delimiter,
  ENCODINGS,
  type Encoding,
} from "@mixto/source-kit/file-options";

/** Extensiones que acepta la carga: las de texto, la de un libro de Excel y las de JSON. Sin punto. */
export const FILE_EXTENSIONS = [
  ...TEXT_FILE_EXTENSIONS,
  ...WORKBOOK_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
] as const;

/**
 * Las de texto pueden venir en cualquiera de las codificaciones que el lector sabe leer
 * (`ENCODINGS`, las del campo `encoding`). La plataforma revisa con ellas que lo subido sea texto
 * antes de guardarlo (ADR 0079 y 0100). Un libro no es texto (es un zip): lo revisa el lector al
 * leerlo.
 */
export const FILE_TEXT_UPLOADS = [
  ...TEXT_FILE_EXTENSIONS,
  ...JSON_FILE_EXTENSIONS,
  ...JSON_LINES_FILE_EXTENSIONS,
].map((extension) => ({ extension, encodings: ENCODINGS }));

export const FILES_RESOURCE_FIELDS = FILE_READ_FIELDS;

/** El dibujo del conector. La app lo muestra solo como imagen. */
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
