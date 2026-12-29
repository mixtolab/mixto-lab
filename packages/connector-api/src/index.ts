/**
 * API connector, the reference of the family that reads from an HTTP service with JSON (F1 task 18, ADR
 * 0036). The app discovers it on its own: its `package.json` says in `mixto.factory` that
 * `createApiConnector()` creates it (ADR 0081).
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
