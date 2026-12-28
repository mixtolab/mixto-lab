/**
 * Lo que la pantalla del acceso a datos de un dataset le pide a su ruta (ADR 0273). Va aparte del
 * cliente de datasets porque lo usa otra persona: quien administra el acceso, no quien edita la
 * consulta.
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
  /** La ficha: la clase de cada columna y lo que hace falta saber antes de cambiarla. */
  sheet(datasetId: string): Promise<ApiResult<DatasetAccessDto>>;
  /** Cambia las clases y devuelve la ficha como quedó. */
  setColumnClasses(
    datasetId: string,
    input: ColumnClassesInput,
  ): Promise<ApiResult<DatasetAccessDto>>;
  /** Una página más de los datasets de la conexión que siguen sin política. */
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
