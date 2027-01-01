/**
 * What is asked for about the data by whoever uses it and does not change it (ADR 0393).
 *
 * - Asking needs `query.use`, and is done about what is published. Whoever asks sees theirs.
 * - Deciding needs `query.edit`, and whoever has it sees them all. Nothing here opens or grants: who sees
 *   a column is still decided in its table.
 * - A measure that is proposed goes in its model by the same way as always (`addDataModelMeasures`), and the
 *   request is closed in that same transaction: one is not left half done.
 */
import {
  type Actor,
  AppError,
  assertCan,
  can,
  DATA_REQUESTS_OPEN_MAX,
  isUuid,
  type QuestionFormulas,
  questionFormulasSchema,
} from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  dataRequest,
  findActor,
  page,
  recordAudit,
  user,
} from "@mixto/db";
import { and, count, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { dataRequestDecisionInput, newDataRequestInput } from "@/lib/data-requests/api";
import { wordsOf } from "@/lib/page-editor/model-words";
import { withTableColumns } from "@/lib/page-editor/own-columns";
import { measureField } from "@/lib/page-editor/page-measures";
import {
  addDataModelMeasures,
  type DataModelDeps,
  getDataModel,
  publishedDataModel,
} from "./data-models";
import { getDataset, publishedDefinition } from "./datasets";
import { editorDatasets, editorModels } from "./page-editor";

export interface DataRequestDeps {
  readonly db: Database;
  readonly models: DataModelDeps;
}

export interface StoredDataRequest {
  id: string;
  kind: (typeof dataRequest.$inferSelect)["kind"];
  state: (typeof dataRequest.$inferSelect)["state"];
  note: string;
  askedBy: string | null;
  own: boolean;
  at: Date;
  about: { kind: "dataset" | "model"; id: string } | null;
  subject: string | null;
  part: string | null;
  partLabel: string | null;
  page: { id: string; name: string } | null;
  measures: QuestionFormulas | null;
  /** The formula of the measure, with the names it was read by when it was asked for. */
  formula: string | null;
  answer: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
}

/** Those that are open are all seen; of those that were decided, the last ones. */
const DECIDED_SHOWN = 50;
const OPEN_SHOWN = 500;

const notFound = () => new AppError("not_found", "Data request not found");
const closed = () =>
  new AppError("conflict", "The request was already answered", {
    details: { reason: "request_closed" },
  });
const unknownTarget = () =>
  new AppError("validation_failed", "What the request is about is not there", {
    details: { reason: "unknown_target" },
  });

/** Whoever asks, just read from the database, and whether they are of those who decide. */
async function assertUses(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<{ current: Actor; decides: boolean }> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.use", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.use");
  return { current, decides: can(current, "query.edit", { type: "query", workspaceId }) };
}

const asker = alias(user, "asker");
const decider = alias(user, "decider");

async function read(
  db: DatabaseExecutor,
  current: Actor,
  workspaceId: string,
  where: SQL | undefined,
  limit: number,
): Promise<StoredDataRequest[]> {
  const rows = await db
    .select({
      request: dataRequest,
      askedBy: asker.name,
      decidedBy: decider.name,
      page: { id: page.id, name: page.name, published: page.publishedVersionId },
    })
    .from(dataRequest)
    .leftJoin(asker, eq(asker.id, dataRequest.askedBy))
    .leftJoin(decider, eq(decider.id, dataRequest.decidedBy))
    .leftJoin(
      page,
      and(
        eq(page.id, dataRequest.pageId),
        eq(page.workspaceId, dataRequest.workspaceId),
        isNull(page.deletedAt),
      ),
    )
    .where(and(eq(dataRequest.workspaceId, workspaceId), where))
    .orderBy(desc(dataRequest.createdAt), desc(dataRequest.id))
    .limit(limit);
  return rows.map(({ request, askedBy, decidedBy, page: from }) => {
    const seen =
      from !== null &&
      (can(current, "page.edit", { type: "page", workspaceId, id: from.id }) ||
        (from.published !== null &&
          can(current, "page.view", { type: "page", workspaceId, id: from.id })));
    return {
      id: request.id,
      kind: request.kind,
      state: request.state,
      note: request.note,
      askedBy,
      own: request.askedBy === current.userId,
      at: request.createdAt,
      about:
        request.datasetId !== null
          ? { kind: "dataset", id: request.datasetId }
          : request.modelId !== null
            ? { kind: "model", id: request.modelId }
            : null,
      subject: request.subject,
      part: request.part,
      partLabel: request.partLabel,
      page: seen ? { id: from.id, name: from.name } : null,
      measures: request.proposal === null ? null : questionFormulasSchema.parse(request.proposal),
      formula: request.proposalText,
      answer: request.answer,
      decidedBy,
      decidedAt: request.decidedAt,
    };
  });
}

/** What whoever asks can see: theirs or, if they decide, everybody's. The open ones go first. */
export async function listDataRequests(
  deps: Pick<DataRequestDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<StoredDataRequest[]> {
  const { current, decides } = await assertUses(deps.db, actor, workspaceId);
  const whose = decides ? undefined : eq(dataRequest.askedBy, current.userId);
  const [open, decided] = await Promise.all([
    read(deps.db, current, workspaceId, and(eq(dataRequest.state, "open"), whose), OPEN_SHOWN),
    read(
      deps.db,
      current,
      workspaceId,
      and(inArray(dataRequest.state, ["done", "declined"]), whose),
      DECIDED_SHOWN,
    ),
  ]);
  return [...open, ...decided];
}

/**
 * The formula as whoever asks reads it in their page: what is stored names everything by its internal
 * name. It is written here, and not taken from who asks, so it says what the proposal is.
 */
async function formulaRead(
  deps: DataRequestDeps,
  actor: Actor,
  workspaceId: string,
  modelId: string,
  measures: QuestionFormulas,
  { formula }: QuestionFormulas[string],
): Promise<string> {
  const [models, datasets] = await Promise.all([
    editorModels({ db: deps.db }, actor, workspaceId),
    editorDatasets({ db: deps.db }, actor, workspaceId),
  ]);
  const [model] = withTableColumns(
    models.filter((one) => one.id === modelId),
    datasets,
  );
  if (model === undefined) throw unknownTarget();
  const own = Object.entries(measures).map(([name, one]) => measureField(model, name, one));
  return wordsOf({ ...model, fields: [...model.fields, ...own] }).write(formula);
}

/** What it is about, with the name it has today. It is looked for as whoever asks sees it. */
async function targetOf(
  deps: DataRequestDeps,
  actor: Actor,
  workspaceId: string,
  input: z.output<typeof newDataRequestInput>,
): Promise<
  Pick<
    typeof dataRequest.$inferInsert,
    "datasetId" | "modelId" | "subject" | "part" | "partLabel" | "proposalText"
  >
> {
  if (input.kind === "data") return {};
  if (input.kind === "measure") {
    const model = await getDataModel(deps.models, actor, { workspaceId, modelId: input.modelId });
    const own = input.measures[input.name];
    if (model.published === null || own === undefined) throw unknownTarget();
    return {
      modelId: model.id,
      subject: model.name,
      part: input.name,
      partLabel: own.label,
      proposalText: await formulaRead(deps, actor, workspaceId, model.id, input.measures, own),
    };
  }
  const { about } = input;
  if (about.kind === "dataset") {
    const target = { workspaceId, datasetId: about.id };
    const dataset = await getDataset({ db: deps.db }, actor, target);
    if (dataset.published === null) throw unknownTarget();
    if (about.part === undefined) return { datasetId: dataset.id, subject: dataset.name };
    const { columns } = await publishedDefinition({ db: deps.db }, actor, target);
    const column = columns.find((one) => one.name === about.part);
    if (column === undefined) throw unknownTarget();
    return {
      datasetId: dataset.id,
      subject: dataset.name,
      part: column.name,
      partLabel: column.label ?? column.name,
    };
  }
  const target = { workspaceId, modelId: about.id };
  const model = await getDataModel(deps.models, actor, target);
  const published = await publishedDataModel(deps.db, target);
  if (published === null) throw unknownTarget();
  if (about.part === undefined) return { modelId: model.id, subject: model.name };
  const { measures } = published.model;
  const measure = Object.hasOwn(measures, about.part) ? measures[about.part] : undefined;
  if (measure === undefined) throw unknownTarget();
  return {
    modelId: model.id,
    subject: model.name,
    part: about.part,
    partLabel: measure.label ?? about.part,
  };
}

export async function createDataRequest(
  deps: DataRequestDeps,
  actor: Actor,
  workspaceId: string,
  input: z.output<typeof newDataRequestInput>,
): Promise<StoredDataRequest> {
  const { current } = await assertUses(deps.db, actor, workspaceId);
  const target = await targetOf(deps, actor, workspaceId, input);
  if (input.pageId !== undefined) {
    const [from] = await deps.db
      .select({ id: page.id })
      .from(page)
      .where(
        and(eq(page.id, input.pageId), eq(page.workspaceId, workspaceId), isNull(page.deletedAt)),
      );
    if (
      from === undefined ||
      !can(current, "page.edit", { type: "page", workspaceId, id: from.id })
    ) {
      throw unknownTarget();
    }
  }
  const id = await deps.db.transaction(async (tx) => {
    const [waiting] = await tx
      .select({ count: count() })
      .from(dataRequest)
      .where(
        and(
          eq(dataRequest.workspaceId, workspaceId),
          eq(dataRequest.askedBy, current.userId),
          eq(dataRequest.state, "open"),
        ),
      );
    if ((waiting?.count ?? 0) >= DATA_REQUESTS_OPEN_MAX) {
      throw new AppError("conflict", "Too many requests are waiting for an answer", {
        details: { reason: "too_many_requests", max: DATA_REQUESTS_OPEN_MAX },
      });
    }
    const [row] = await tx
      .insert(dataRequest)
      .values({
        workspaceId,
        askedBy: current.userId,
        kind: input.kind,
        note: input.note,
        pageId: input.pageId ?? null,
        proposal: input.kind === "measure" ? input.measures : null,
        ...target,
      })
      .returning({ id: dataRequest.id });
    if (row === undefined) throw new AppError("internal", "The request was not saved");
    await recordAudit(tx, {
      workspaceId,
      actorId: current.userId,
      action: "data_request.created",
      entityType: "data_request",
      entityId: row.id,
      after: { kind: input.kind, subject: target.subject ?? null, part: target.partLabel ?? null },
    });
    return row.id;
  });
  const [made] = await read(deps.db, current, workspaceId, eq(dataRequest.id, id), 1);
  if (made === undefined) throw notFound();
  return made;
}

const isOf = (workspaceId: string, requestId: string) =>
  and(eq(dataRequest.id, requestId), eq(dataRequest.workspaceId, workspaceId));

export async function decideDataRequest(
  deps: DataRequestDeps,
  actor: Actor,
  target: { workspaceId: string; requestId: string },
  decision: z.output<typeof dataRequestDecisionInput>,
): Promise<StoredDataRequest> {
  const { workspaceId, requestId } = target;
  const current = await findActor(deps.db, {
    userId: actor.userId,
    workspaceId: actor.workspaceId,
  });
  assertCan(current, "query.edit", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  if (!isUuid(requestId)) throw notFound();

  const settle = async (tx: DatabaseExecutor): Promise<void> => {
    // Two who answer at once: the second one finds it closed.
    const [row] = await tx
      .select({ state: dataRequest.state })
      .from(dataRequest)
      .where(isOf(workspaceId, requestId))
      .for("update");
    if (row === undefined) throw notFound();
    if (row.state !== "open") throw closed();
    await tx
      .update(dataRequest)
      .set({
        state: decision.state,
        answer: decision.answer || null,
        decidedBy: current.userId,
        decidedAt: new Date(),
      })
      .where(eq(dataRequest.id, requestId));
    await recordAudit(tx, {
      workspaceId,
      actorId: current.userId,
      action: "data_request.answered",
      entityType: "data_request",
      entityId: requestId,
      after: { state: decision.state, added: decision.add === true },
    });
  };

  if (decision.add !== true) {
    await deps.db.transaction(settle);
  } else {
    const [asked] = await read(deps.db, current, workspaceId, eq(dataRequest.id, requestId), 1);
    if (asked === undefined) throw notFound();
    if (asked.state !== "open") throw closed();
    if (decision.state !== "done" || asked.measures === null || asked.about?.kind !== "model") {
      throw unknownTarget();
    }
    await addDataModelMeasures(deps.models, actor, {
      workspaceId,
      modelId: asked.about.id,
      measures: asked.measures,
      settle,
    });
  }
  const [done] = await read(deps.db, current, workspaceId, eq(dataRequest.id, requestId), 1);
  if (done === undefined) throw notFound();
  return done;
}

/** Takes back one that is open. Only whoever asked for it. */
export async function withdrawDataRequest(
  deps: Pick<DataRequestDeps, "db">,
  actor: Actor,
  target: { workspaceId: string; requestId: string },
): Promise<void> {
  const { workspaceId, requestId } = target;
  const { current } = await assertUses(deps.db, actor, workspaceId);
  if (!isUuid(requestId)) throw notFound();
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ state: dataRequest.state })
      .from(dataRequest)
      .where(and(isOf(workspaceId, requestId), eq(dataRequest.askedBy, current.userId)))
      .for("update");
    if (row === undefined) throw notFound();
    if (row.state !== "open") throw closed();
    await tx.delete(dataRequest).where(eq(dataRequest.id, requestId));
    await recordAudit(tx, {
      workspaceId,
      actorId: current.userId,
      action: "data_request.withdrawn",
      entityType: "data_request",
      entityId: requestId,
    });
  });
}
