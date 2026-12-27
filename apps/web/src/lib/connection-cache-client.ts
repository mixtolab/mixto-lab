/**
 * La política de caché por defecto de una conexión, vista desde el navegador (ADR 0041, tarea 31
 * de F1): leerla y elegirla por las rutas de `connections/[id]/cache`, las mismas que usa cualquier
 * otro cliente. Todo fallo vuelve como un valor (código estable y motivo), nunca como excepción.
 */
import { type CachePolicyDto, type CacheSettingsDto, cacheSettingsDto } from "./cache-api";
import { type ApiResult, callJson } from "./dataset-client";

export interface ConnectionCacheClient {
  /** La política por defecto de la conexión y cuál rige hoy. */
  settings(): Promise<ApiResult<CacheSettingsDto>>;
  /** La elige. `null` la quita: la conexión vuelve a usar la de la instalación. */
  setPolicy(policy: CachePolicyDto | null): Promise<ApiResult<CacheSettingsDto>>;
}

export function createConnectionCacheClient(
  slug: string,
  connectionId: string,
  fetchImpl: typeof fetch = fetch,
): ConnectionCacheClient {
  const url = `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/cache`;
  return {
    settings: () => callJson(fetchImpl, url, cacheSettingsDto, { method: "GET" }),
    setPolicy: (policy) =>
      callJson(fetchImpl, url, cacheSettingsDto, { method: "PUT", body: { policy } }),
  };
}
