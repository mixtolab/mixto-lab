/**
 * Lo que usa el editor de modelos para hablar con sus rutas desde el navegador. Toda respuesta pasa
 * por el esquema de `data-model-api`, y todo fallo vuelve como un valor, nunca como una excepción.
 */
import { type DataModel, serializeDataModel } from "@mixto/core/data-model";
import { z } from "zod";
import {
  dataModelDraftDto,
  dataModelDto,
  dataModelProblemDto,
  dataModelVersionDto,
  dataModelVersionResultDto,
} from "./data-model-api";
import { type ApiFailure, type ApiResult, callJson } from "./dataset-client";

export type ModelDto = z.output<typeof dataModelDto>;
export type ModelDraftDto = z.output<typeof dataModelDraftDto>;
export type ModelVersionDto = z.output<typeof dataModelVersionDto>;
export type ModelProblem = z.output<typeof dataModelProblemDto>;

/** Lo que puede rechazar el modelo dice además qué está mal y dónde. */
export type ModelResult<T> =
  | { ok: true; value: T }
  | (ApiFailure & { problems?: ModelProblem[] | undefined });

const rejection = z.object({ problems: z.array(dataModelProblemDto) });

async function withProblems<T>(call: Promise<ApiResult<T>>): Promise<ModelResult<T>> {
  const result = await call;
  if (result.ok || result.reason !== "invalid_model") return result;
  const parsed = rejection.safeParse(result.details);
  return parsed.success ? { ...result, problems: parsed.data.problems } : result;
}

export interface ModelClient {
  create(input: { name: string; description: string | null }): Promise<ApiResult<ModelDto>>;
  load(modelId: string): Promise<ApiResult<ModelDto>>;
  saveDraft(
    modelId: string,
    draft: { document: DataModel; expectedRevision: number },
  ): Promise<ModelResult<ModelDraftDto>>;
  saveVersion(
    modelId: string,
    version: { note: string | null; publish: boolean; expectedRevision: number },
  ): Promise<ModelResult<z.output<typeof dataModelVersionResultDto>>>;
  versions(modelId: string): Promise<ApiResult<ModelVersionDto[]>>;
  publish(modelId: string, versionId: string): Promise<ModelResult<ModelVersionDto>>;
  restore(modelId: string, versionId: string, force: boolean): Promise<ModelResult<ModelDraftDto>>;
}

export function createModelClient(slug: string, fetchImpl: typeof fetch = fetch): ModelClient {
  const base = `/api/w/${encodeURIComponent(slug)}/models`;
  const model = (id: string) => `${base}/${encodeURIComponent(id)}`;
  const version = (id: string, versionId: string) =>
    `${model(id)}/versions/${encodeURIComponent(versionId)}`;
  return {
    create: (input) => callJson(fetchImpl, base, dataModelDto, { method: "POST", body: input }),
    load: (id) => callJson(fetchImpl, model(id), dataModelDto, { method: "GET" }),
    // El servidor lee un documento completo, con la versión de su esquema.
    saveDraft: (id, { document, expectedRevision }) =>
      withProblems(
        callJson(fetchImpl, `${model(id)}/draft`, dataModelDraftDto, {
          method: "PUT",
          body: { document: serializeDataModel(document), expectedRevision },
          details: true,
        }),
      ),
    saveVersion: (id, body) =>
      withProblems(
        callJson(fetchImpl, `${model(id)}/versions`, dataModelVersionResultDto, {
          method: "POST",
          body,
          details: true,
        }),
      ),
    versions: (id) =>
      callJson(fetchImpl, `${model(id)}/versions`, z.array(dataModelVersionDto), {
        method: "GET",
      }),
    publish: (id, versionId) =>
      withProblems(
        callJson(fetchImpl, `${version(id, versionId)}/publish`, dataModelVersionDto, {
          method: "POST",
          details: true,
        }),
      ),
    restore: (id, versionId, force) =>
      withProblems(
        callJson(fetchImpl, `${version(id, versionId)}/restore`, dataModelDraftDto, {
          method: "POST",
          body: { force },
          details: true,
        }),
      ),
  };
}
