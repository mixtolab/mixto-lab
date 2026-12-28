/**
 * @mixto/connector-sqlserver: el conector de SQL Server y compatibles (ADR 0253). Corre solo en el
 * servidor.
 */
export { createSqlServerConnector } from "./connector";
export {
  SQLSERVER_CONNECTION_FIELDS,
  SQLSERVER_CONNECTOR_ID,
  SQLSERVER_MANIFEST,
  SSL_MODES,
  type SslMode,
} from "./manifest";
