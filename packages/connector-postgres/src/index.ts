/**
 * Postgres connector, the reference of the SQL-over-server family (F1 task 5, ADR 0026). The app discovers it
 * on its own: its `package.json` says in `mixto.factory` that `createPostgresConnector()` creates it (ADR
 * 0081).
 */
export { createPostgresConnector } from "./connector";
export {
  POSTGRES_CONNECTION_FIELDS,
  POSTGRES_CONNECTOR_ID,
  POSTGRES_MANIFEST,
  SSL_MODES,
  type SslMode,
} from "./manifest";
