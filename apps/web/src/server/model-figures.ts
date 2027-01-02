/**
 * What is published of a model, answered once per reading of its tables and kept (ADR 0371): the
 * figures a screen shows beside the measures of a model do not go to the source each time it opens.
 *
 * What is kept is of the person who asked: the engine also decides with their grants what a table
 * that says nothing of who sees it gives. And it is of its day: a measure may look back from today.
 */
import { type Actor, AppError, assertCan } from "@mixto/core";
import { dataModelQuestionSchema } from "@mixto/core/data-model";
import { findActor, workspace } from "@mixto/db";
import { calendarDateIn } from "@mixto/query";
import { eq } from "drizzle-orm";
import { type DataModelPreviewDto, dataModelPreviewDto } from "@/lib/data-model-api";
import { dataModelPreviewDtoOf } from "./data-model-api";
import { publishedDataModel } from "./data-models";
import { keptAnswer } from "./kept-answers";
import { askDataModel, type ModelQuestionRequest } from "./model-query";
import type { QueryRunDeps } from "./query-run";

/**
 * How long a figure read live holds. It is seen beside the charts of the page, which read it again:
 * the two cannot say something different of the same thing for long.
 */
export const LIVE_FIGURES_MS = 10 * 60_000;

export type ModelFiguresRequest = Pick<
  ModelQuestionRequest,
  "modelId" | "question" | "unasked" | "confirmRead" | "signal"
>;

export async function modelFigures(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ModelFiguresRequest,
): Promise<DataModelPreviewDto> {
  const { modelId, question } = request;
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  assertCan(current, "query.use", { type: "query", workspaceId });
  const published = await publishedDataModel(deps.db, { workspaceId, modelId });
  if (published === null) {
    throw new AppError("conflict", "The data model has no published version", {
      details: { reason: "model_not_published" },
    });
  }
  const [settings] = await deps.db
    .select({
      timezone: workspace.timezone,
      weekStart: workspace.weekStart,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (settings === undefined) throw new AppError("not_found", "Workspace not found");
  const { value } = await keptAnswer(deps, actor, workspaceId, {
    datasets: Object.values(published.model.tables).map((table) => ({
      datasetId: table.datasetId,
      params: "params" in table ? (table.params ?? {}) : {},
    })),
    question: [
      "model/v1",
      published.versionId,
      actor.userId,
      calendarDateIn(settings.timezone, deps.now?.() ?? new Date()),
      settings,
      JSON.stringify(dataModelQuestionSchema.parse({ ...question, model: modelId })),
    ],
    calculate: async () =>
      dataModelPreviewDto.parse(
        dataModelPreviewDtoOf(
          await askDataModel(deps, actor, workspaceId, {
            ...request,
            // All of history, for a figure beside a name: the chart being built goes first.
            beside: request.unasked === true,
            origin: "editor",
          }),
        ),
      ),
    read: (kept) => dataModelPreviewDto.safeParse(kept).data ?? null,
    liveMs: LIVE_FIGURES_MS,
    signal: request.signal,
  });
  return value;
}
