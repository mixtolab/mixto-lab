/**
 * Remote file connector (F1 task 22, ADR 0108): a file with rows and columns delivered by a link, a
 * cloud folder or an object store, read with the same reading as an uploaded file. The app
 * discovers it on its own: its `package.json` says in `mixto.factory` that
 * `createRemoteFileConnector()` creates it (ADR 0081).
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
