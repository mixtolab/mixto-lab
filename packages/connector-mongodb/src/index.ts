/**
 * El conector de MongoDB. La app lo descubre sola: su `package.json` dice en `mixto.factory` que
 * `createMongodbConnector()` lo crea (ADR 0081).
 */
export { createMongodbConnector } from "./connector";
export {
  MONGODB_CONNECTION_FIELDS,
  MONGODB_CONNECTOR_ID,
  MONGODB_MANIFEST,
  MONGODB_RESOURCE_FIELDS,
} from "./manifest";
