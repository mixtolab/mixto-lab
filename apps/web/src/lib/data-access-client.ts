/**
 * What the data access screen of a dataset asks its route (ADR 0273). It goes apart from the
 * dataset client because another person uses it: whoever administers access, not whoever edits the
 * query.
 */
import {
  type ColumnClassesInput,
  type DatasetAccessDto,
  datasetAccessDto,
  type OpenDatasetsDto,
  openDatasetsDto,
} from "./data-access-api";
import { type ApiResult, callJson } from "./dataset-client";

export interface DataAccessClient {
  /** The sheet: the class of each column and what has to be known before changing it. */
  sheet(datasetId: string): Promise<ApiResult<DatasetAccessDto>>;
  /** Changes the classes and returns the sheet as it was left. */
  setColumnClasses(
    datasetId: string,
    input: ColumnClassesInput,
  ): Promise<ApiResult<DatasetAccessDto>>;
  /** One more page of the datasets of the connection that are still without a policy. */
  moreOpenDatasets(datasetId: string, after: string): Promise<ApiResult<OpenDatasetsDto>>;
}

export function createDataAccessClient(
  slug: string,
  fetchImpl: typeof fetch = fetch,
): DataAccessClient {
  const access = (datasetId: string) =>
    `/api/w/${encodeURIComponent(slug)}/datasets/${encodeURIComponent(datasetId)}/access`;
  return {
    sheet: (datasetId) =>
      callJson(fetchImpl, access(datasetId), datasetAccessDto, { method: "GET" }),
    setColumnClasses: (datasetId, input) =>
      callJson(fetchImpl, access(datasetId), datasetAccessDto, { method: "PATCH", body: input }),
    moreOpenDatasets: (datasetId, after) =>
      callJson(
        fetchImpl,
        `${access(datasetId)}/open?after=${encodeURIComponent(after)}`,
        openDatasetsDto,
        { method: "GET" },
      ),
  };
}
