/** What the data model routes need besides the service. */
import type { SqlDialect } from "@mixto/connectors";
import { getConnectorRegistry } from "./connectors";
import type {
  DataModelDeps,
  DataModelDraftState,
  DataModelSummary,
  DataModelVersionSummary,
} from "./data-models";
import { getDb } from "./db";
import type { ModelQuestionResult } from "./model-query";
import { modelColumn } from "./page-data";
import { getMaterializationStore } from "./platform";

/**
 * In which dialect the query of a dataset is written: that of the connector if it runs it, and if
 * not (files, an API, other datasets), that of the store where its rows end up (the same as the
 * query engine).
 */
function dialectOf(connectorId: string | null): SqlDialect | null {
  // A dataset that reads from others is written in the SQL of the store (ADR 0275).
  if (connectorId === null) return getMaterializationStore().dialect;
  const manifest = getConnectorRegistry().get(connectorId)?.manifest;
  if (!manifest) return null;
  return manifest.family === "sql" ? manifest.dialect : getMaterializationStore().dialect;
}

export const getDataModelDeps = (): DataModelDeps => ({ db: getDb(), dialectOf });

const iso = (date: Date): string => date.toISOString();

export const dataModelDtoOf = (model: DataModelSummary) => ({
  ...model,
  published: model.published ? { ...model.published, at: iso(model.published.at) } : null,
  createdAt: iso(model.createdAt),
  updatedAt: iso(model.updatedAt),
});

export const dataModelDraftDtoOf = (draft: DataModelDraftState) => ({
  ...draft,
  problems: [...draft.problems],
  updatedAt: iso(draft.updatedAt),
});

export const dataModelVersionDtoOf = <T extends DataModelVersionSummary>(version: T) => ({
  ...version,
  createdAt: iso(version.createdAt),
});

const savedDtoOf = (saved: ModelQuestionResult["saved"]) =>
  saved === null ? null : { readAt: iso(saved.readAt), late: saved.late };

/** The answer of the engine as its route gives it. */
export const dataModelAnswerDtoOf = ({ answer, saved, summaries }: ModelQuestionResult) => ({
  columns: answer.columns.map((column) => ({ ...column })),
  rows: answer.rows.map((row) => [...row]),
  restRow: answer.restRow,
  notices: answer.notices.map((notice) => ({ ...notice })),
  saved: savedDtoOf(saved),
  summaries: summaries.map((one) => ({ ...one, tables: [...one.tables] })),
});

/**
 * That of a document being edited, with its columns as a widget receives them: what is seen while
 * building the model is what the page will show.
 */
export const dataModelPreviewDtoOf = ({ answer, saved, model }: ModelQuestionResult) => ({
  columns: answer.columns.map((column) => modelColumn(model, column)),
  rows: answer.rows.map((row) => [...row]),
  restRow: answer.restRow,
  rowsBeforeLimit: answer.rowsBeforeLimit,
  notices: answer.notices.map((notice) => ({ ...notice })),
  saved: savedDtoOf(saved),
});
