/**
 * Conector de archivo remoto (tarea 22 de F1, ADR 0108): un archivo con filas y columnas que
 * entrega un enlace, una carpeta en la nube o un almacén de objetos, leído con la misma lectura que
 * un archivo subido. La app lo descubre sola: su `package.json` dice en `mixto.factory` que
 * `createRemoteFileConnector()` lo crea (ADR 0081).
 */
export { createRemoteFileConnector, type RemoteFileOptions } from "./connector";
export {
  FILE_FORMATS,
  REMOTE_FILE_CONNECTION_FIELDS,
  REMOTE_FILE_CONNECTOR_ID,
  REMOTE_FILE_MANIFEST,
  REMOTE_FILE_RESOURCE_FIELDS,
} from "./manifest";
export type { Download, FileProvider, FileTarget, ProviderSession } from "./provider";
