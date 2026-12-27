/**
 * Plantilla de conector. La app lo descubre sola: su `package.json` dice en `mixto.factory` que `createPlantillaConnector()` lo crea (ADR 0081).
 * Todo el código del conector que la app carga vive en este `src/`: `exports` apunta aquí y nada de
 * aquí importa de fuera de `src/` (ADR 0094).
 */
export { createPlantillaConnector, type PlantillaOptions } from "./connector";
export { plantillaDriver } from "./driver";
export {
  PLANTILLA_CONNECTION_FIELDS,
  PLANTILLA_MANIFEST,
  PLANTILLA_RESOURCE_FIELDS,
} from "./manifest";
export type { Connection, Scan, SourceDriver, SourceLink } from "./source";
