/** What the routes of the requests about the data need besides the service. */
import { getDataModelDeps } from "./data-model-api";
import type { StoredDataRequest } from "./data-requests";
import { getDb } from "./db";

export const getDataRequestDeps = () => ({ db: getDb(), models: getDataModelDeps() });

export const dataRequestDtoOf = (request: StoredDataRequest) => ({
  ...request,
  at: request.at.toISOString(),
  decidedAt: request.decidedAt?.toISOString() ?? null,
});
