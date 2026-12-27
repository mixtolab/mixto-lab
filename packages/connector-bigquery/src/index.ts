/**
 * Conector de la bodega en la nube con costo por lectura, la referencia de esa familia (tarea 15
 * de F1, ADR 0035). La app lo descubre sola: su `package.json` dice en `mixto.factory` que `createBigQueryConnector()` lo crea (ADR 0081).
 */
export { createBigQueryConnector } from "./connector";
export {
  BIGQUERY_CONNECTION_FIELDS,
  BIGQUERY_CONNECTOR_ID,
  BIGQUERY_MANIFEST,
} from "./manifest";
