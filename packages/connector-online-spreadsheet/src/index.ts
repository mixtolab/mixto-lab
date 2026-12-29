/**
 * Online spreadsheet connector (F1 task 23, ADR 0095): a sheet of an online spreadsheet and its
 * range as a table. The app discovers it on its own: its `package.json` says in `mixto.factory`
 * that `createOnlineSpreadsheetConnector()` creates it (ADR 0081).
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
