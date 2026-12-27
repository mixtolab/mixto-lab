/**
 * Conector de archivos, la referencia de la familia que lee un contenido que sube una persona
 * (tarea 17 de F1, ADR 0040; JSON, ADR 0221). La app lo descubre sola: su `package.json` dice en `mixto.factory` que `createFilesConnector()` lo crea (ADR 0081).
 */
export { createFilesConnector } from "./connector";
export {
  DECIMAL_SEPARATORS,
  DELIMITERS,
  type DecimalSeparator,
  type Delimiter,
  ENCODINGS,
  type Encoding,
  FILE_EXTENSIONS,
  FILES_CONNECTOR_ID,
  FILES_MANIFEST,
  FILES_RESOURCE_FIELDS,
} from "./manifest";
