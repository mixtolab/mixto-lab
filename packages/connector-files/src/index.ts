/**
 * Files connector, the reference of the family that reads content a person uploads (F1 task 17, ADR 0040;
 * JSON, ADR 0221). The app discovers it on its own: its `package.json` says in `mixto.factory` that
 * `createFilesConnector()` creates it (ADR 0081).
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
