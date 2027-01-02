/**
 * Asking a data model (F5a task 6, ADR 0246): what is published of it or, for whoever is editing it,
 * the document they have in front (ADR 0360). The engine (ADR 0237) builds the statements
 * with the permissions of whoever asks, and each one runs by the same path as any query
 * (`runQuery`): its limits, its turn in the connection and its history.
 *
 * A saved dataset is read from its copy (ADR 0272), and so a model can join tables of different
 * connections. The whole question comes from the same copies. A dataset that reads from others
 * enters through its copy, and a summary up to date with the copy of its detail can answer in its
 * place (ADR 0289).
 */
import {
  type AccessSubject,
  type Actor,
  AppError,
  assertCan,
  can,
  type DataAccessPolicy,
  type DatasetColumn,
  type DatasetDefinition,
  datasetDefinitionDocument,
  decideAccess,
  questionColumnsSchema,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAnswer,
  dataModelDatasetIds,
  dataModelDateKinds,
  withOwnColumns,
} from "@mixto/core/data-model";
import { calculatesWithToday } from "@mixto/core/formula";
import {
  connection,
  dataset,
  datasetCopy,
  datasetVersion,
  findActor,
  type QueryOrigin,
  workspace,
} from "@mixto/db";
import {
  compileQuery,
  type DatetimeKind,
  parseTemplate,
  type QueryContext,
  resolveParameters,
  usedContext,
  withCalculatedColumns,
} from "@mixto/query";
import {
  answerModelQuestion,
  type ModelDataset,
  type ModelEngineInput,
  type ModelPlace,
  type ModelStatement,
  type ModelSummary,
} from "@mixto/query/model";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { loadComparisonRules } from "./comparison-rules";
import { type DataReader, datasetAccessDecision, datasetAccessFacts } from "./data-access";
import { older, runAsOf } from "./data-as-of";
import {
  connectionsOf,
  type DataModelDeps,
  datasetsOf,
  draftedDataModel,
  type ModelDatasetRow,
  personTables,
  publishedDataModel,
} from "./data-models";
import { chainStamp, type KnownStamps, sourcesSight } from "./dataset-chain";
import { readRuleCalendar } from "./query-compare";
import { calculationIn } from "./query-context";
import {
  currentConnectionStamp,
  type ModelPlaceTarget,
  pagePublishesModel,
  type QueryRunDeps,
  queryContextOf,
  runQuery,
  SavedCopyGone,
} from "./query-run";
import { calculatedCopyRows, copyRows, isLate, type SavedCopy, savedStateOf } from "./saved-copy";
import { summarizedDetail } from "./summary-check";
import { type Shared, sharedAsks, type Turns, turnsOf } from "./turns";

export interface ModelQuestionRequest {
  modelId: string;
  /**
   * The published page that asks. If its published version declares the model and whoever asks can
   * see it, they do not need `query.edit` (as with its datasets, ADR 0183).
   */
  page?: { pageId: string };
  /**
   * The question without the model: `modelId` puts it. The engine checks it against the contract.
   */
  question: Readonly<Record<string, unknown>>;
  /**
   * A document to answer with instead of what is published: whoever edits the model sees the figures
   * of what they are building (ADR 0360).
   */
  document?: unknown;
  /**
   * Nobody asked for these figures: what would cost to read is answered only with what is kept
   * (ADR 0359).
   */
  unasked?: boolean | undefined;
  /** They give way to what the person is doing (`QueryRunRequest.beside`, ADR 0458). */
  beside?: boolean | undefined;
  origin: QueryOrigin;
  /**
   * The person already accepted that some statement reads more than the threshold of its
   * connection.
   */
  confirmRead?: { bytesRead: number | null };
  /**
   * The turns its statements take, shared with whatever else the same request asks for (ADR 0437).
   * Without them, as many as one person can have running.
   */
  turns?: Turns;
  /** What the same request is asking for right now: one statement answers all who ask for it (ADR 0481). */
  shared?: Shared;
  signal?: AbortSignal;
}

/**
 * In which dialect the query of a dataset is written: that of the connector if it runs it, and if
 * not (files, an API), that of the store where its rows end up, as on running it.
 */
const dialectsOf =
  (deps: Pick<QueryRunDeps, "registry" | "store">): DataModelDeps["dialectOf"] =>
  (connectorId) => {
    // One that reads from other datasets is written in the SQL of the store (ADR 0275).
    if (connectorId === null) return deps.store?.dialect ?? null;
    const manifest = deps.registry.get(connectorId)?.manifest;
    if (!manifest) return null;
    return manifest.family === "sql" ? manifest.dialect : (deps.store?.dialect ?? null);
  };

const notPublished = () =>
  new AppError("conflict", "The data model has no published version", {
    details: { reason: "model_not_published" },
  });

/** The place of all the saved copies of the workspace. No connection is named so. */
const COPIES = "saved_copies";

/**
 * The copy of a dataset of the model, or of a summary of it, and the connections its data comes from:
 * its own, or those of its origins if it reads from other datasets. Its limits and what agents
 * receive are decided with all of them.
 */
interface ModelCopy {
  readonly connectionIds: readonly string[];
  readonly copy: SavedCopy;
}

/** What there is to answer a question: always the same copies, from start to end. */
interface ModelSources {
  readonly datasets: ReadonlyMap<string, ModelDataset>;
  readonly subject: AccessSubject;
  /** The copies that hold today, by dataset. Also those of the offered summaries. */
  readonly copies: ReadonlyMap<string, ModelCopy>;
  /**
   * The summaries that are offered, by their dataset: their name and the dataset they summarize.
   */
  readonly summaries: ReadonlyMap<string, { readonly name: string; readonly of: string }>;
}

/** A summary the answer read in place of its detail (ADR 0289). */
export interface ModelSummaryUse {
  /** The summary's dataset; empty, with its name, if whoever asks cannot see it. */
  readonly id: string;
  readonly name: string;
  /** The tables of the model it answered for. */
  readonly tables: readonly string[];
}

/** What an answer read from saved copies and not from the source. */
export interface ModelSavedReading {
  /** How old the oldest one is. */
  readonly readAt: Date;
  /** Whether any went past the freshness expected of it. */
  readonly late: boolean;
}

export interface ModelQuestionResult {
  readonly answer: DataModelAnswer;
  /** The model it was answered with, and with the columns the question brings (ADR 0368). */
  readonly model: DataModel;
  /** `null`: no copy was read. */
  readonly saved: ModelSavedReading | null;
  /** The oldest moment any of what was read comes from (ADR 0296). */
  readonly asOf: Date | null;
  /** The summaries that were read in place of their detail, without repeating. */
  readonly summaries: readonly ModelSummaryUse[];
}

/**
 * Answers a question about a model, and returns the model it answered with. It
 * asks for `query.use` on each dataset of the model (or arriving through a page that declares it)
 * and applies to whoever asks the policy of each one.
 */
export async function askDataModel(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ModelQuestionRequest,
): Promise<ModelQuestionResult> {
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  const viaPage =
    request.page !== undefined &&
    current !== null &&
    can(current, "page.view", { type: "page", workspaceId, id: request.page.pageId }) &&
    (await pagePublishesModel(deps.db, workspaceId, request.page.pageId, request.modelId));
  // What is being written belongs to whoever writes: with what is published, using it is enough.
  const needed = request.document === undefined ? "query.use" : "query.edit";
  if (!viaPage) assertCan(current, needed, { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", `Not allowed: ${needed}`);
  const target = { workspaceId, modelId: request.modelId };
  const model =
    request.document === undefined
      ? (await publishedDataModel(deps.db, target))?.model
      : await draftedDataModel(deps, current, { ...target, document: request.document });
  if (model === undefined) throw notPublished();
  if (!viaPage) {
    for (const id of dataModelDatasetIds(model)) {
      assertCan(current, needed, { type: "query", workspaceId, id });
    }
  }
  const [settings] = await deps.db
    .select({
      currency: workspace.currency,
      locale: workspace.locale,
      formatLocale: workspace.formatLocale,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!settings) throw new AppError("not_found", "Workspace not found");

  // An agent receives the sensitive empty, even if the person sees it (ADR 0271).
  const who: Asker = { actor: current, reader: request.origin === "agent" ? "agent" : "person" };
  const context = await queryContextOf(deps, current, workspaceId);
  const asking: Asking = {
    request,
    input: {
      model,
      question: { ...request.question, model: request.modelId },
      workspace: {
        currency: settings.currency,
        locale: settings.formatLocale ?? settings.locale,
        timezone: context.workspace.timezone,
        weekStart: context.workspace.weekStart,
      },
      // The same instant for the dataset queries and for the engine's periods.
      now: context.now,
    },
  };
  /** The copies that were looked for in the store and were not there. */
  const gone = new Set<string>();
  /** Those of the statement that failed in the previous turn: some was not there. */
  let suspects: readonly string[] = [];
  for (;;) {
    let sources = await modelSources(deps, who, workspaceId, model, context, gone);
    const using = new Set([...sources.copies.values()].map(({ copy }) => copy.id));
    if (suspects.length > 0 && suspects.every((id) => using.has(id))) {
      // They are still the same: the missing one was not changed by a refresh. It is not known which
      // it is, so all are left: it is answered with the sources, or it is said that copies are
      // missing.
      for (const id of suspects) gone.add(id);
      sources = await modelSources(deps, who, workspaceId, model, context, gone);
    }
    try {
      const found = await askOnce(deps, who, workspaceId, asking, sources);
      // It was answered, so what the question brings holds.
      const columns = questionColumnsSchema.parse(request.question.columns ?? {});
      return { ...found, model: withOwnColumns(model, columns) };
    } catch (error) {
      // The whole question is repeated, with the copies of now: no answer joins two.
      if (!(error instanceof SavedCopyGone)) throw error;
      suspects = error.copyIds;
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: suspects });
    }
  }
}

/** Who asks and who is going to read the answer. */
interface Asker {
  readonly actor: Actor;
  readonly reader: DataReader;
}

interface Asking {
  readonly request: ModelQuestionRequest;
  readonly input: Pick<ModelEngineInput, "model" | "question" | "workspace" | "now">;
}

/** Answers with those sources and those copies. */
async function askOnce(
  deps: QueryRunDeps,
  { actor, reader }: Asker,
  workspaceId: string,
  { request, input }: Asking,
  { datasets, subject, copies, summaries }: ModelSources,
): Promise<Omit<ModelQuestionResult, "model">> {
  const { signal } = request;
  /** The copies the statements of the model read. */
  const read = new Map<string, ModelCopy>();
  /** Those read by a comparison calendar, which is queried like any dataset. */
  const calendars: ModelSavedReading[] = [];
  let asOf: Date | null = null;

  /** Where a statement runs, and if it is over copies, which ones it reads. */
  const placeOf = ({ location, datasets: ids }: ModelStatement): ModelPlaceTarget => {
    if (location !== COPIES) {
      // The engine left the copies because a table was not there and started again in the
      // connection.
      read.clear();
      return { kind: "connection", connectionId: location, datasets: ids };
    }
    // A copy counts once for each connection its data comes from: that way the limits and what
    // agents receive of all of them hold.
    const used = ids.flatMap((id) => {
      const found = copies.get(id);
      if (found === undefined) throw new AppError("internal", "A model statement has no copy");
      read.set(id, found);
      return found.connectionIds.map((connectionId) => ({ id: found.copy.id, connectionId }));
    });
    return { kind: "copies", copies: used };
  };

  const { maxPerPerson, maxConcurrent } = deps.concurrency;
  const turns = request.turns ?? turnsOf(maxPerPerson ?? maxConcurrent);
  const shared = request.shared ?? sharedAsks();
  const answer = await answerModelQuestion({
    ...input,
    datasets,
    subject,
    // The saved rule of the workspace, as in a dataset's comparison (ADR 0162): the own calendar is
    // read with the permissions of whoever asks.
    comparisonRule: async (name, range) => {
      const rules = await loadComparisonRules(deps.db, workspaceId, [name]);
      const alignment = rules.get(name)?.alignment;
      if (alignment === undefined) return null;
      if (alignment.kind === "shift") return alignment;
      const { datasetId } = alignment;
      const calendar = await readRuleCalendar(
        alignment,
        range,
        "/compare",
        async () => {
          const result = await runQuery(deps, actor, workspaceId, {
            target: { kind: "dataset", datasetId, source: "published" },
            params: {},
            origin: request.origin,
            ...(signal === undefined ? {} : { signal }),
          });
          if (result.saved !== null) calendars.push(result.saved);
          asOf = older(asOf, runAsOf(result, input.now));
          return { columns: result.columns, rows: result.rows, truncated: result.truncated };
        },
        () => {
          const target = { workspaceId, datasetId, columns: "published" } as const;
          return datasetAccessDecision(deps.db, actor, target, reader);
        },
      );
      return { kind: "calendar", alignment: calendar };
    },
    run: async (statement) => {
      const target = {
        kind: "model",
        modelId: request.modelId,
        place: placeOf(statement),
        statement: statement.query,
        access: statement.access,
        governed: statement.governed,
      } as const;
      const result = await shared(JSON.stringify(target), () =>
        turns(() =>
          runQuery(deps, actor, workspaceId, {
            target,
            params: {},
            origin: request.origin,
            ...(request.page === undefined ? {} : { page: request.page }),
            ...(request.unasked === undefined ? {} : { unasked: request.unasked }),
            ...(request.beside === undefined ? {} : { beside: request.beside }),
            ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
            ...(signal === undefined ? {} : { signal }),
          }),
        ),
      );
      asOf = older(asOf, runAsOf(result, input.now));
      return { rows: result.rows, truncated: result.truncated };
    },
  });

  const readings = [
    ...calendars,
    ...[...read.values()].map(({ copy }) => ({
      readAt: copy.readAt,
      late: isLate(copy, input.now),
    })),
  ];
  const saved = readings.reduce<ModelSavedReading | null>(
    (all, one) => ({
      readAt: all === null || one.readAt < all.readAt ? one.readAt : all.readAt,
      late: one.late || all?.late === true,
    }),
    null,
  );
  const tablesOf = (datasetId: string) =>
    Object.entries(input.model.tables)
      .filter(([, table]) => table.datasetId === datasetId)
      .map(([name]) => name)
      .sort();
  const used = [...read.keys()].flatMap((id): ModelSummaryUse[] => {
    const summary = summaries.get(id);
    if (summary === undefined) return [];
    const visible = can(actor, "query.use", { type: "query", workspaceId, id });
    return [
      { id: visible ? id : "", name: visible ? summary.name : "", tables: tablesOf(summary.of) },
    ];
  });
  // A statement over copies runs in the store, so its own age says nothing: the copies do. So does
  // the date a source states for its own table.
  for (const { readAt } of readings) asOf = older(asOf, readAt);
  for (const notice of answer.notices) {
    if (notice.code === "source_freshness") asOf = older(asOf, new Date(notice.at));
  }
  return { answer, saved, asOf, summaries: used };
}

/**
 * What the engine needs of each dataset of the model: what is published, its policy, what has been
 * granted to whoever asks and where its rows can be read, with the query of each place: its saved
 * copy, if it has one that holds, and its connection, unless its owner has asked not to go to the
 * source (ADR 0269). A dataset without a published version, or of a connection being removed, does not
 * get in: the engine denies what uses it and answers the rest.
 *
 * One that reads from other datasets (ADR 0275) is read only from its copy: live, its query would have
 * to run with its own credential, and a statement of the model joins several tables. Whoever does not
 * see whole all its origins receives no row. Next to each copy go the summaries that came out of it
 * (ADR 0289).
 */
async function modelSources(
  deps: QueryRunDeps,
  asker: Asker,
  workspaceId: string,
  model: DataModel,
  context: QueryContext,
  avoid: ReadonlySet<string>,
): Promise<ModelSources> {
  const { actor, reader } = asker;
  const ids = dataModelDatasetIds(model);
  const found = await datasetsOf(deps.db, workspaceId, ids);
  // Publishing already checks it (ADR 0239); it is looked at again because the dataset may have
  // changed afterwards.
  const dialectOf = dialectsOf(deps);
  const personal = personTables({ dialectOf }, model, found);
  if (personal.length > 0) {
    throw new AppError("validation_failed", "A dataset of the model filters by who asks", {
      details: { reason: "person_dataset", tables: personal },
    });
  }
  const datasets = new Map<string, ModelDataset>();
  const copies = new Map<string, ModelCopy>();
  const summaries = new Map<string, { name: string; of: string }>();
  const read: Reading = {
    deps,
    asker,
    workspaceId,
    context,
    avoid,
    stamps: new Map(),
    known: new Map(),
  };
  const subjects: AccessSubject[] = [];
  for (const row of found.values()) {
    const { published } = row;
    const dialect = dialectOf(row.connectorId);
    if (published === null || dialect === null) continue;
    const facts = await datasetAccessFacts(
      deps.db,
      actor,
      { workspaceId, datasetId: row.id },
      reader,
    );
    // The policy goes with the dataset: if it was deleted while it was being read, it would come
    // out empty. It is looked at after reading it (as on running a dataset).
    const connectionIds = await connectionsNow(deps, workspaceId, row);
    if (connectionIds === null) continue;
    subjects.push(facts.subject);
    const { connectionId } = row;
    const template = parseTemplate(published.query, dialect);
    const state = await stateOf(
      read,
      row.id,
      connectionId,
      published,
      usedContext(template, context),
    );
    const { columns } = published.definition;
    const calculation = calculationIn(context, columns);
    const places: ModelPlace[] = [];
    const { store } = deps;
    let offered: ModelSummary[] = [];
    if (state.kind === "copy" && store !== undefined) {
      const { copy } = state;
      copies.set(row.id, { connectionIds, copy });
      places.push({
        location: COPIES,
        saved: true,
        dialect: store.dialect,
        compile: (firstParameter, _table, names) =>
          calculatedCopyRows(copy, store.dialect, calculation, names, firstParameter),
      });
      const found = await summariesOf(read, row.id, copy, columns);
      for (const one of found) {
        copies.set(one.summary.datasetId, { connectionIds, copy: one.copy });
        summaries.set(one.summary.datasetId, { name: one.name, of: row.id });
      }
      offered = found.map((one) => one.summary);
    }
    if (connectionId !== null && (state.kind === "live" || !state.unavailable)) {
      const declarations = published.definition.parameters;
      const kinds = dataModelDateKinds(model);
      places.push({
        location: connectionId,
        saved: false,
        dialect,
        compile: (firstParameter, table, names) => {
          const query = compileQuery({
            template,
            declarations,
            values: resolveParameters(declarations, model.tables[table]?.params ?? {}, context),
            context,
            dialect,
            firstParameter,
          });
          if (calculation === null) return query;
          // What a date and time of the source is, only the model says: its rows are not read here.
          const datetimes = Object.fromEntries(
            columns.flatMap(({ name }): [string, DatetimeKind][] => {
              const kind = kinds(table, name);
              return kind === undefined ? [] : [[name, kind === "instant" ? "instant" : "wall"]];
            }),
          );
          return withCalculatedColumns(query, { ...calculation, datetimes }, names, dialect, {
            keepOrder: false,
            firstParameter,
          });
        },
      });
    }
    // Closed by default: it is seen only if all its origins, direct and indirect, are seen whole.
    const closed =
      connectionId === null &&
      (await sourcesSight(deps.db, actor, workspaceId, published.definition.references, reader))
        .sees !== "all";
    datasets.set(row.id, {
      definition: published.definition,
      policy: facts.policy,
      places,
      ...(closed ? { closed } : {}),
      ...(offered.length > 0 ? { summaries: offered } : {}),
    });
  }
  // What is granted belongs to the person: it is the same for all their datasets. Seeing sensitive
  // data is asked per dataset, and the engine decides with a single one: the most closed is taken.
  const subject: AccessSubject = {
    grants: new Map(subjects.flatMap((one) => [...one.grants])),
    seesSensitive: subjects.every((one) => one.seesSensitive),
  };
  return { datasets, subject, copies, summaries };
}

/** What is read once per question, for all its datasets and summaries. */
interface Reading {
  readonly deps: QueryRunDeps;
  readonly asker: Asker;
  readonly workspaceId: string;
  readonly context: QueryContext;
  readonly avoid: ReadonlySet<string>;
  /** The state of each connection, once: several datasets usually share it. */
  readonly stamps: Map<string, Promise<string | null>>;
  /** What was already found out about each dataset of a chain. */
  readonly known: KnownStamps;
}

/**
 * The connections the data of a dataset still in the workspace comes from today, or `null` if it is no
 * longer there, some of its origins neither, or some of those connections is being removed.
 */
async function connectionsNow(
  deps: QueryRunDeps,
  workspaceId: string,
  row: ModelDatasetRow,
): Promise<string[] | null> {
  const [still] = await deps.db
    .select({ id: dataset.id })
    .from(dataset)
    .where(and(eq(dataset.id, row.id), eq(dataset.workspaceId, workspaceId)));
  if (!still) return null;
  const connectionIds = await connectionsOf(deps.db, workspaceId, row);
  if (connectionIds === null || connectionIds.length === 0) return null;
  const leaving = await deps.db
    .select({ id: connection.id })
    .from(connection)
    .where(and(inArray(connection.id, connectionIds), isNotNull(connection.deletingAt)));
  return leaving.length > 0 ? null : connectionIds;
}

/** What is saved for what is published of a dataset: of a connection, or of other datasets. */
function stateOf(
  read: Reading,
  datasetId: string,
  connectionId: string | null,
  published: { versionId: string; definition: DatasetDefinition },
  context: ReturnType<typeof usedContext>,
) {
  const { deps, asker, workspaceId, avoid, stamps, known } = read;
  const stampOf = (id: string) => {
    const found =
      stamps.get(id) ?? currentConnectionStamp(deps.db, { workspaceId, connectionId: id });
    stamps.set(id, found);
    return found;
  };
  return savedStateOf(
    deps.db,
    {
      workspaceId,
      datasetId,
      connectionId,
      versionId: published.versionId,
      context,
      connectionStamp: () =>
        connectionId === null
          ? chainStamp(
              deps,
              deps.db,
              asker.actor,
              workspaceId,
              published.definition.references,
              new Set([datasetId]),
              known,
            )
          : stampOf(connectionId),
    },
    avoid,
  );
}

/** A summary that is offered, with its copy and its name. */
interface OfferedSummary {
  readonly summary: ModelSummary;
  readonly copy: SavedCopy;
  readonly name: string;
}

/**
 * The summaries that can answer for a dataset read from this copy (ADR 0289). Each one has to read
 * only from it, with a copy that holds today, that came out of this same copy and that was checked to
 * give the same as it (ADR 0307): that way it is up to date with what the question reads, without
 * terms, and what it declares is true. Whoever asks has to see whole the detail and the
 * summary, and the summary has to have fewer rows.
 */
async function summariesOf(
  read: Reading,
  detail: string,
  detailCopy: SavedCopy,
  detailColumns: readonly DatasetColumn[],
): Promise<OfferedSummary[]> {
  const { deps, asker, workspaceId } = read;
  const { store } = deps;
  if (store === undefined) return [];
  const rows = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      versionId: datasetVersion.id,
      query: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        isNull(dataset.connectionId),
        sql`lower(${datasetVersion.definition} -> 'summaryOf' ->> 'datasetId') = lower(${detail})`,
      ),
    );
  const offered: OfferedSummary[] = [];
  for (const row of rows) {
    const definition = datasetDefinitionDocument.parse(row.definition).value;
    const { summaryOf, references } = definition;
    const same = (id: string) => id.toLowerCase() === detail.toLowerCase();
    if (summaryOf === null || summarizedDetail(definition) !== detail.toLowerCase()) continue;
    // What the detail works out with today's date is another thing tomorrow, and the summary keeps that of its day.
    const sources = summaryOf.columns.flatMap((one) => (one.source === null ? [] : [one.source]));
    if (calculatesWithToday(detailColumns, new Set(sources))) continue;
    const template = parseTemplate(row.query, store.dialect);
    const state = await stateOf(
      read,
      row.id,
      null,
      { versionId: row.versionId, definition },
      usedContext(template, read.context),
    );
    if (state.kind !== "copy") continue;
    const { copy } = state;
    // One saved before it was checked waits for its next refresh.
    if (copy.inputs?.summaryChecked !== true) continue;
    const inputs = copy.inputs.sources;
    if (
      inputs.length !== 1 ||
      !inputs.every((one) => same(one.datasetId) && one.copyId === detailCopy.id)
    ) {
      continue;
    }
    const sight = await sourcesSight(deps.db, asker.actor, workspaceId, references, asker.reader);
    if (sight.sees !== "all") continue;
    const facts = await datasetAccessFacts(
      deps.db,
      asker.actor,
      { workspaceId, datasetId: row.id },
      asker.reader,
    );
    if (!wholeFor(facts.policy, facts.subject)) continue;
    const counts = await copyRowCounts(deps, [copy.id, detailCopy.id]);
    const rows = counts.get(copy.id);
    const detailRows = counts.get(detailCopy.id);
    if (rows === undefined || detailRows === undefined || rows >= detailRows) continue;
    offered.push({
      name: row.name,
      copy,
      summary: {
        datasetId: row.id,
        summaryOf,
        columns: definition.columns,
        policy: facts.policy,
        rows,
        place: {
          location: COPIES,
          saved: true,
          dialect: store.dialect,
          compile: () => copyRows(copy, store.dialect),
        },
      },
    });
  }
  return offered;
}

/** Whether a policy leaves whoever asks all the rows and columns. */
function wholeFor(policy: DataAccessPolicy, subject: AccessSubject): boolean {
  const decision = decideAccess(policy, subject);
  return (
    decision === null ||
    (decision.rows.kind === "all" &&
      decision.masked.length === 0 &&
      decision.hidden.length === 0 &&
      !decision.positional?.some(({ among }) => among === null))
  );
}

/** How many rows each of those copies has. */
async function copyRowCounts(
  deps: QueryRunDeps,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const rows = await deps.db
    .select({ id: datasetCopy.id, rows: datasetCopy.rowCount })
    .from(datasetCopy)
    .where(inArray(datasetCopy.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.rows]));
}
