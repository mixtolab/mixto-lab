/**
 * Connector of the cloud warehouse with cost per read, the reference of that family (F1 task 15, ADR 0035).
 * The app discovers it on its own: its `package.json` says in `mixto.factory` that
 * `createBigQueryConnector()` creates it (ADR 0081).
 */
export { createBigQueryConnector } from "./connector";
export {
  BIGQUERY_CONNECTION_FIELDS,
  BIGQUERY_CONNECTOR_ID,
  BIGQUERY_MANIFEST,
} from "./manifest";
