/**
 * Conector de Postgres, la referencia de la familia SQL sobre servidor (tarea 5 de F1, ADR 0026).
 * La app lo descubre sola: su `package.json` dice en `mixto.factory` que `createPostgresConnector()` lo crea (ADR 0081).
 */
export { createPostgresConnector } from "./connector";
export {
  POSTGRES_CONNECTION_FIELDS,
  POSTGRES_CONNECTOR_ID,
  POSTGRES_MANIFEST,
  SSL_MODES,
  type SslMode,
} from "./manifest";
