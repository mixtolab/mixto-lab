/**
 * MySQL (and compatibles) and MariaDB connectors, of the SQL-over-server family (F1b task 2, ADR
 * 0233). The app discovers them on its own: its `package.json` says in `mixto.factory` that
 * `createMysqlConnectors()` creates them (ADR 0081).
 */
export {
  createMariadbConnector,
  createMysqlConnector,
  createMysqlConnectors,
} from "./connector";
export {
  MARIADB_CONNECTOR_ID,
  MARIADB_MANIFEST,
  MYSQL_CONNECTION_FIELDS,
  MYSQL_CONNECTOR_ID,
  MYSQL_MANIFEST,
  SSL_MODES,
  type SslMode,
} from "./manifest";
