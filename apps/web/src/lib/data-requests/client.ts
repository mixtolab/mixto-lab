/** How the browser asks for something about the data, and how it is answered (ADR 0393). */
import { z } from "zod";
import { type ApiResult, callJson } from "@/lib/dataset-client";
import {
  type DataRequestDecision,
  type DataRequestDto,
  dataRequestDto,
  type NewDataRequest,
} from "./api";

export interface DataRequestClient {
  list(): Promise<ApiResult<DataRequestDto[]>>;
  ask(request: NewDataRequest): Promise<ApiResult<DataRequestDto>>;
  decide(requestId: string, decision: DataRequestDecision): Promise<ApiResult<DataRequestDto>>;
  withdraw(requestId: string): Promise<ApiResult<void>>;
}

export function createDataRequestClient(
  slug: string,
  fetchImpl: typeof fetch = fetch,
): DataRequestClient {
  const base = `/api/w/${encodeURIComponent(slug)}/data-requests`;
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
  return {
    list: () => callJson(fetchImpl, base, z.array(dataRequestDto), { method: "GET" }),
    ask: (body) => callJson(fetchImpl, base, dataRequestDto, { method: "POST", body }),
    decide: (id, body) => callJson(fetchImpl, one(id), dataRequestDto, { method: "PATCH", body }),
    withdraw: (id) => callJson(fetchImpl, one(id), z.void(), { method: "DELETE" }),
  };
}
