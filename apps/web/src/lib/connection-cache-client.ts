/**
 * The default cache policy of a connection, seen from the browser (ADR 0041, F1 task 31): read it
 * and choose it through the `connections/[id]/cache` routes, the same any other client uses. Every
 * failure comes back as a value (stable code and reason), never as an exception.
 */
import { type CachePolicyDto, type CacheSettingsDto, cacheSettingsDto } from "./cache-api";
import { type ApiResult, callJson } from "./dataset-client";

export interface ConnectionCacheClient {
  /** The default policy of the connection and which rules today. */
  settings(): Promise<ApiResult<CacheSettingsDto>>;
  /** Chooses it. `null` removes it: the connection goes back to using that of the installation. */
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
