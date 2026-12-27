/**
 * Conectores de MySQL (y compatibles) y de MariaDB, de la familia SQL sobre servidor (tarea 2 de
 * F1b, ADR 0233). La app los descubre sola: su `package.json` dice en `mixto.factory` que
 * `createMysqlConnectors()` los crea (ADR 0081).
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
