/**
 * What the model editor uses to talk to its routes from the browser. Every response goes through
 * the `data-model-api` schema, and every failure comes back as a value, never as an exception.
 */
import type { QuestionFormulas } from "@mixto/core";
import { type DataModel, serializeDataModel } from "@mixto/core/data-model";
import { z } from "zod";
import {
  type DataModelPreviewDto,
  dataModelDraftDto,
  dataModelDto,
  dataModelMeasuresDto,
  dataModelPagesDto,
  dataModelPreviewDto,
  dataModelProblemDto,
  dataModelVersionDetailDto,
  dataModelVersionDto,
  dataModelVersionResultDto,
  type measureVerificationInput,
  newDataModelMeasuresDto,
} from "./data-model-api";
import { type ApiFailure, type ApiResult, callJson } from "./dataset-client";
import type { PreviewRequest } from "./model-map/readings";
import { type PublishImpactDto, publishImpactDto } from "./publish-impact";

export type ModelDto = z.output<typeof dataModelDto>;
export type ModelDraftDto = z.output<typeof dataModelDraftDto>;
export type ModelVersionDto = z.output<typeof dataModelVersionDto>;
export type ModelProblem = z.output<typeof dataModelProblemDto>;

export type PublishedMeasures = z.output<typeof dataModelMeasuresDto>;
type SeenMeasure = z.output<typeof measureVerificationInput>;

/** What can reject the model also says what is wrong and where. */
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
  /** What is published of a model; `null` if nothing is. */
  published(modelId: string): Promise<ApiResult<DataModel | null>>;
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
  /** What the model answers as it is on screen, without saving it (ADR 0360). */
  preview(
    modelId: string,
    request: PreviewRequest,
    signal?: AbortSignal,
  ): Promise<ModelResult<DataModelPreviewDto>>;
  /** What is published answers, once per reading of its tables (ADR 0371). */
  figures(
    modelId: string,
    request: Omit<PreviewRequest, "document">,
    signal?: AbortSignal,
  ): Promise<ModelResult<DataModelPreviewDto>>;
  /** The pages that draw something of it (ADR 0371). */
  pages(modelId: string): Promise<ApiResult<z.output<typeof dataModelPagesDto>>>;
  /** The measures of what is published, with who vouches for each one. */
  measures(modelId: string): Promise<ApiResult<PublishedMeasures>>;
  /** Leaves measures of a page in it, for every page (ADR 0390). */
  addMeasures(
    modelId: string,
    added: { measures: QuestionFormulas; note: string | null },
  ): Promise<ModelResult<z.output<typeof newDataModelMeasuresDto>>>;
  /** Vouches for a measure as it was seen: with another version published, it is rejected. */
  verify(modelId: string, measure: string, seen: SeenMeasure): Promise<ApiResult<void>>;
  unverify(modelId: string, measure: string): Promise<ApiResult<void>>;
  /** What publishing a version, or the draft without one, would stop working (ADR 0358). */
  impact(modelId: string, versionId?: string): Promise<ApiResult<PublishImpactDto>>;
}

export function createModelClient(slug: string, fetchImpl: typeof fetch = fetch): ModelClient {
  const base = `/api/w/${encodeURIComponent(slug)}/models`;
  const model = (id: string) => `${base}/${encodeURIComponent(id)}`;
  const version = (id: string, versionId: string) =>
    `${model(id)}/versions/${encodeURIComponent(versionId)}`;
  const verification = (id: string, measure: string) =>
    `${model(id)}/measures/${encodeURIComponent(measure)}/verification`;
  return {
    create: (input) => callJson(fetchImpl, base, dataModelDto, { method: "POST", body: input }),
    load: (id) => callJson(fetchImpl, model(id), dataModelDto, { method: "GET" }),
    published: async (id) => {
      const found = await callJson(fetchImpl, model(id), dataModelDto, { method: "GET" });
      if (!found.ok) return found;
      const { published } = found.value;
      if (published === null) return { ok: true, value: null };
      const detail = await callJson(
        fetchImpl,
        version(id, published.versionId),
        dataModelVersionDetailDto,
        { method: "GET" },
      );
      return detail.ok ? { ok: true, value: detail.value.document } : detail;
    },
    // The server reads a whole document, with the version of its schema.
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
    preview: (id, { document, question, unasked, confirmRead }, signal) =>
      withProblems(
        callJson(fetchImpl, `${model(id)}/preview`, dataModelPreviewDto, {
          method: "POST",
          body: {
            ...question,
            document: serializeDataModel(document),
            unasked,
            ...(confirmRead ? { confirmRead } : {}),
          },
          signal,
          details: true,
        }),
      ),
    figures: (id, { question, unasked, confirmRead }, signal) =>
      callJson(fetchImpl, `${model(id)}/figures`, dataModelPreviewDto, {
        method: "POST",
        body: { ...question, unasked, ...(confirmRead ? { confirmRead } : {}) },
        signal,
        details: true,
      }),
    pages: (id) => callJson(fetchImpl, `${model(id)}/pages`, dataModelPagesDto, { method: "GET" }),
    measures: (id) =>
      callJson(fetchImpl, `${model(id)}/measures`, dataModelMeasuresDto, { method: "GET" }),
    addMeasures: (id, body) =>
      withProblems(
        callJson(fetchImpl, `${model(id)}/measures`, newDataModelMeasuresDto, {
          method: "POST",
          body,
          details: true,
        }),
      ),
    verify: (id, measure, seen) =>
      callJson(fetchImpl, verification(id, measure), z.void(), { method: "PUT", body: seen }),
    unverify: (id, measure) =>
      callJson(fetchImpl, verification(id, measure), z.void(), { method: "DELETE" }),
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
    impact: (id, versionId) =>
      callJson(
        fetchImpl,
        `${model(id)}/impact${versionId === undefined ? "" : `?version=${encodeURIComponent(versionId)}`}`,
        publishImpactDto,
        { method: "GET" },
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
