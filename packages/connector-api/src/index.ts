/**
 * Conector de API, la referencia de la familia que lee de un servicio HTTP con JSON (tarea 18 de
 * F1, ADR 0036). La app lo descubre sola: su `package.json` dice en `mixto.factory` que `createApiConnector()` lo crea (ADR 0081).
 */
export { createApiConnector } from "./connector";
export {
  API_CONNECTION_FIELDS,
  API_CONNECTOR_ID,
  API_MANIFEST,
  API_RESOURCE_FIELDS,
  AUTH_TYPES,
  type AuthType,
  PAGINATION_STYLES,
  type PaginationStyle,
} from "./manifest";
