/**
 * Connector template. The app discovers it on its own: its `package.json` says in `mixto.factory` that
 * `createPlantillaConnector()` creates it (ADR 0081). All the connector code the app loads lives in this
 * `src/`: `exports` points here and nothing in here imports from outside `src/` (ADR 0094).
 */
export { createPlantillaConnector, type PlantillaOptions } from "./connector";
export { plantillaDriver } from "./driver";
export {
  PLANTILLA_CONNECTION_FIELDS,
  PLANTILLA_MANIFEST,
  PLANTILLA_RESOURCE_FIELDS,
} from "./manifest";
export type { Connection, Scan, SourceDriver, SourceLink } from "./source";
