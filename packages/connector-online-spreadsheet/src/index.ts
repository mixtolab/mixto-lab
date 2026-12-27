/**
 * Conector de planilla en línea (tarea 23 de F1, ADR 0095): una hoja de una planilla en línea y
 * su rango como tabla. La app lo descubre sola: su `package.json` dice en `mixto.factory` que
 * `createOnlineSpreadsheetConnector()` lo crea (ADR 0081).
 */
export { createOnlineSpreadsheetConnector } from "./connector";
export {
  ONLINE_SPREADSHEET_CONNECTION_FIELDS,
  ONLINE_SPREADSHEET_CONNECTOR_ID,
  ONLINE_SPREADSHEET_MANIFEST,
  ONLINE_SPREADSHEET_RESOURCE_FIELDS,
  WRITE_CHECK_MAX_FILES,
  WRITE_CHECK_MAX_SECONDS,
} from "./manifest";
export type { Cell, Grid, GridTarget, ProviderSession, SheetsProvider } from "./provider";
