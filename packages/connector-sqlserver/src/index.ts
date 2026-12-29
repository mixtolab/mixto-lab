/**
 * @mixto/connector-sqlserver: the SQL Server and compatibles connector (ADR 0253). It runs only on
 *   the server.
 */
export { createSqlServerConnector } from "./connector";
export {
  SQLSERVER_CONNECTION_FIELDS,
  SQLSERVER_CONNECTOR_ID,
  SQLSERVER_MANIFEST,
  SSL_MODES,
  type SslMode,
} from "./manifest";
