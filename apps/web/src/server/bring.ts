/**
 * Bringing a table to work with it (ADR 0391): seeing its rows before anything is saved, and leaving
 * it as a published dataset that reads it as it is, joined with another one if the person said so.
 * It goes through the same services as doing it by hand, so the permissions, the checks and the
 * audit are theirs. It is all or nothing: if the join fails, the table does not stay either.
 */
import {
  type Actor,
  AppError,
  DATASET_NAME_MAX_LENGTH,
  emptyDatasetDefinition,
  isAppError,
  type Logger,
  normalizeResultColumns,
  toPublicError,
} from "@mixto/core";
import { workspace } from "@mixto/db";
import { findsRows } from "@mixto/query";
import { eq } from "drizzle-orm";
import {
  type Brought,
  type Joinable,
  type JoinInput,
  SEEN_ROWS,
  type SeenTable,
  tableTitle,
} from "@/lib/bring/api";
import type { ModelStart, TwoTables } from "@/lib/model-map/changes";
import { createJoinedDataModel, getDataModel, joinInDataModel } from "./data-models";
import {
  createDataset,
  type DatasetDeps,
  deleteDataset,
  getDataset,
  saveVersion,
} from "./datasets";
import { type JoinDeps, tablesWithoutCopy } from "./joins";
import { countLooked } from "./looks";
import { listModelDatasets } from "./model-datasets";
import { type QueryRunRequest, type QueryRunResponse, runQuery } from "./query-run";
import { findSourceTable, type SourceTableFound } from "./source-tables";

export interface BringDeps extends JoinDeps {
  readonly datasets: DatasetDeps;
  readonly logger: Logger;
}

interface Address {
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly path: readonly string[];
}

/** How many names are tried when the one of the table is taken. */
const NAME_ATTEMPTS = 50;

const notJoinable = () =>
  new AppError("not_found", "The table cannot be joined", {
    details: { reason: "not_joinable" },
  });

const isUnread = (error: unknown): boolean =>
  isAppError(error) && error.details.reason === "nothing_kept";

interface Reading {
  readonly asked: boolean;
  readonly confirmRead?: QueryRunRequest["confirmRead"];
  readonly looks?: QueryRunRequest["looks"];
  readonly signal?: AbortSignal | undefined;
}

/** Its first rows, or `null` from a source that charges for reading when nobody asked for them. */
async function firstRows(
  { runs }: Pick<BringDeps, "runs">,
  actor: Actor,
  workspaceId: string,
  target: QueryRunRequest["target"],
  { asked, confirmRead, looks, signal }: Reading,
): Promise<
  (QueryRunResponse & { readonly findable: boolean; readonly count: number | null }) | null
> {
  let findable = false;
  try {
    const request: QueryRunRequest = {
      target,
      params: {},
      origin: "editor",
      limits: { maxRows: Math.min(SEEN_ROWS, runs.limits.maxRows) },
      unasked: !asked,
      onDialect: (dialect) => {
        findable = findsRows(dialect);
      },
      ...(looks === undefined ? {} : { looks }),
      ...(confirmRead === undefined ? {} : { confirmRead }),
      ...(signal === undefined ? {} : { signal }),
    };
    const answer = await runQuery(runs, actor, workspaceId, request);
    const count =
      looks !== undefined
        ? await countLooked(runs, actor, workspaceId, request, answer)
        : answer.truncated
          ? null
          : answer.rows.length;
    return { ...answer, findable, count };
  } catch (error) {
    if (isUnread(error)) return null;
    throw error;
  }
}

const readingOf = (connectionId: string, { text }: SourceTableFound) =>
  ({ kind: "ad_hoc", connectionId, text, parameters: [] }) as const;

/** What is known of a table before reading it, and how it is read. */
async function tableToSee(
  deps: BringDeps,
  actor: Actor,
  workspaceId: string,
  table: Joinable,
): Promise<{
  readonly name: string;
  readonly datasetId: string | null;
  readonly columns: SeenTable["columns"];
  readonly rows: number | null;
  readonly target: QueryRunRequest["target"];
}> {
  if ("datasetId" in table) {
    const found = (await listModelDatasets(deps.models, actor, workspaceId)).find(
      (one) => one.id === table.datasetId.toLowerCase(),
    );
    if (found === undefined) throw notJoinable();
    const { id, name, columns } = found;
    return {
      name,
      datasetId: id,
      columns,
      rows: null,
      target: { kind: "dataset", datasetId: id, source: "published" },
    };
  }
  const found = await findSourceTable(deps.sources, actor, { workspaceId, ...table });
  const { columns, rows, datasetId } = found;
  const target = readingOf(table.connectionId, found);
  return { name: tableTitle(found.name), datasetId, columns: [...columns], rows, target };
}

/** The rows of a table before bringing it, or before joining it. Nothing is saved. */
export async function seeTable(
  deps: BringDeps,
  actor: Actor,
  {
    workspaceId,
    table,
    ...reading
  }: Reading & { readonly workspaceId: string; readonly table: Joinable },
): Promise<SeenTable> {
  const { name, datasetId, columns, rows, target } = await tableToSee(
    deps,
    actor,
    workspaceId,
    table,
  );
  const seen = await firstRows(deps, actor, workspaceId, target, reading);
  return {
    name,
    datasetId,
    columns: (seen?.columns ?? columns).map((column) => ({ name: column.name, type: column.type })),
    rows: seen === null ? null : seen.rows.map((row) => [...row]),
    more: seen?.truncated ?? true,
    findable: seen?.findable ?? false,
    // What the source says it has is of all of it, not of the rows that were looked for.
    count: seen?.count ?? (reading.looks === undefined ? rows : null),
  };
}

/** Its name or, if the person did not write one, that of the table with the first free number. */
async function withName<T>(
  written: string | undefined,
  offered: string,
  create: (name: string) => Promise<T>,
): Promise<T> {
  if (written !== undefined) return create(written);
  for (let attempt = 1; ; attempt += 1) {
    const end = attempt === 1 ? "" : ` (${attempt})`;
    try {
      return await create(`${offered.slice(0, DATASET_NAME_MAX_LENGTH - end.length)}${end}`);
    } catch (error) {
      const taken = isAppError(error) && error.details.reason === "name_taken";
      if (!taken || attempt === NAME_ATTEMPTS) throw error;
    }
  }
}

async function bringDataset(
  deps: BringDeps,
  actor: Actor,
  address: Address,
  name: string | undefined,
  reading: {
    readonly confirmRead?: QueryRunRequest["confirmRead"];
    readonly signal?: AbortSignal | undefined;
  },
): Promise<string> {
  const { workspaceId, connectionId } = address;
  const table = await findSourceTable(deps.sources, actor, address);
  // What was loaded says what it has. Of a source, the columns are the ones it answers with today,
  // and not the ones it had when its catalog was read; if reading costs, those of the catalog.
  const seen = table.loaded
    ? null
    : await firstRows(deps, actor, workspaceId, readingOf(connectionId, table), {
        asked: false,
        ...reading,
      });
  const columns = seen?.columns ?? table.columns;
  const normalized = normalizeResultColumns(columns.map(({ name, type }) => ({ name, type })));
  if (normalized === null || normalized.columns.length === 0) {
    throw new AppError("validation_failed", "The table has too many columns, or none", {
      details: { reason: normalized === null ? "too_many_columns" : "no_columns" },
    });
  }
  const created = await withName(name, tableTitle(table.name), (free) =>
    createDataset(deps.datasets, actor, {
      workspaceId,
      connectionId,
      name: free,
      query: table.text,
      definition: { ...emptyDatasetDefinition(), columns: normalized.columns },
    }),
  );
  try {
    await saveVersion(deps.datasets, actor, {
      workspaceId,
      datasetId: created.id,
      publish: true,
    });
  } catch (error) {
    await takeBack(deps, actor, workspaceId, created.id);
    throw error;
  }
  return created.id;
}

/** What could not be undone stays in sight in its list, where it can be deleted by hand. */
async function takeBack(
  deps: BringDeps,
  actor: Actor,
  workspaceId: string,
  datasetId: string,
): Promise<void> {
  await deleteDataset(deps.datasets, actor, { workspaceId, datasetId, confirm: true }).catch(
    (failure: unknown) => {
      deps.logger.warn("bring.undo_failed", { code: toPublicError(failure).code });
    },
  );
}

async function joinDataset(
  deps: BringDeps,
  actor: Actor,
  workspaceId: string,
  datasetId: string,
  join: JoinInput,
): Promise<NonNullable<Brought["model"]>> {
  const usable = await listModelDatasets(deps.models, actor, workspaceId);
  const sideOf = (id: string, column: string) => {
    const found = usable.find((one) => one.id === id.toLowerCase());
    if (found?.columns.some((one) => one.name === column) !== true) {
      throw notJoinable();
    }
    return { dataset: found, column };
  };
  const tables: TwoTables = {
    own: sideOf(datasetId, join.own),
    other: sideOf(join.datasetId, join.other),
    one: join.one,
  };
  const into = "id" in join.into ? join.into : null;
  // Two sources are only read together in their copies: without them, the model would answer nothing.
  const missing = await tablesWithoutCopy(deps, workspaceId, {
    datasetIds: [tables.own.dataset.id, tables.other.dataset.id],
    modelId: into?.id ?? null,
  });
  if (missing.length > 0) {
    throw new AppError("conflict", "The tables come from different sources", {
      details: { reason: "needs_saved_copy", datasets: missing },
    });
  }
  const [space] = await deps.models.db
    .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (space === undefined) throw new AppError("not_found", "Workspace not found");
  const start = (dateLabel: string): ModelStart => ({ ...space, dateLabel });
  if (into !== null) {
    const target = { workspaceId, modelId: into.id };
    await joinInDataModel(deps.models, actor, { ...target, tables, start: start(join.dateLabel) });
    const { id, name } = await getDataModel(deps.models, actor, target);
    return { id, name, made: false };
  }
  const offered = "name" in join.into ? join.into.name : "";
  const { id, name } = await withName(undefined, offered, (free) =>
    createJoinedDataModel(deps.models, actor, {
      workspaceId,
      name: free,
      tables,
      start: start(join.dateLabel),
    }),
  );
  return { id, name, made: true };
}

export interface BringRequest {
  readonly workspaceId: string;
  readonly table: Joinable;
  readonly name?: string | undefined;
  readonly join?: JoinInput | undefined;
  readonly confirmRead?: QueryRunRequest["confirmRead"];
  readonly signal?: AbortSignal | undefined;
}

/** Brings a table, joins one that was already here, or both at once. */
export async function bringTable(
  deps: BringDeps,
  actor: Actor,
  { workspaceId, table, name, join, confirmRead, signal }: BringRequest,
): Promise<Brought> {
  const here = "datasetId" in table ? table.datasetId.toLowerCase() : null;
  const datasetId =
    here ??
    ("connectionId" in table
      ? await bringDataset(deps, actor, { workspaceId, ...table }, name, { confirmRead, signal })
      : "");
  try {
    const model =
      join === undefined ? null : await joinDataset(deps, actor, workspaceId, datasetId, join);
    const brought = await getDataset(deps.datasets, actor, { workspaceId, datasetId });
    return { datasetId, name: brought.name, model };
  } catch (error) {
    if (here === null) await takeBack(deps, actor, workspaceId, datasetId);
    throw error;
  }
}
