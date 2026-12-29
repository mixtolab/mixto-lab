/**
 * The MongoDB connector. The app discovers it on its own: its `package.json` says in
 * `mixto.factory` that `createMongodbConnector()` creates it (ADR 0081).
 */
export { createMongodbConnector } from "./connector";
export {
  MONGODB_CONNECTION_FIELDS,
  MONGODB_CONNECTOR_ID,
  MONGODB_MANIFEST,
  MONGODB_RESOURCE_FIELDS,
} from "./manifest";
