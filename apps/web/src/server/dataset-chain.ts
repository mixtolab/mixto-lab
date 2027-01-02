/**
 * Datasets that read from other saved datasets (F4 task 4, ADR 0275): what they read, who can see
 * it, what a copy of theirs depends on to stay valid and how their query is written over the
 * copies.
 *
 * Rules that do not change:
 *
 * - Closed by default: whoever reads one has to see whole (all rows, no empty column) all its
 *   origins, direct and indirect. It is checked on each read, not on refreshing.
 * - The hidden column of an origin is not read: it does not enter the query or the permissions of
 *   the credential it runs with.
 * - The database enforces it: the query runs with a credential that reads only those columns of
 *   those copies.
 */
import { createHash } from "node:crypto";
import {
  type ColumnInfo,
  type ConnectorRegistry,
  type QueryParam,
  quoteIdentifier,
  type SqlDialect,
} from "@mixto/connectors";
import {
  type AccessDecision,
  type Actor,
  AGENT_EXTREMES,
  AGENT_OUTPUT_LEVELS,
  AGENT_SUMMARY_INITIAL,
  type AgentOutputLevel,
  type AgentOutputPolicy,
  type AgentSummaryRule,
  AppError,
  can,
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetDefinition,
  type DatasetReference,
  datasetDefinitionDocument,
  findCycle,
  isAppError,
  isUuid,
} from "@mixto/core";
import { type Calculation, calculateRows, withCalculatedFrom } from "@mixto/core/formula";
import {
  connection,
  type DatabaseExecutor,
  dataset,
  datasetSaved,
  datasetVersion,
} from "@mixto/db";
import type { MaterializationStore, SavedReadingOwner } from "@mixto/platform";
import {
  type CompiledQuery,
  openAccessGate,
  type ParsedTemplate,
  parseTemplate,
  usedContext,
} from "@mixto/query";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { type DataReader, datasetAccessDecision, datasetAccessFacts } from "./data-access";
import type { DatasetUsageProvider } from "./datasets";
import { calculationOf, currentConnectionStamp, queryContextOf } from "./query-context";
import {
  calculatedCopyRows,
  copyContext,
  copyFingerprint,
  copyTableOf,
  type SavedCopy,
  savedStateOf,
} from "./saved-copy";

export interface ChainDeps {
  readonly registry: ConnectorRegistry;
  readonly store?: MaterializationStore | undefined;
  /** The clock. For tests. */
  readonly now?: (() => Date) | undefined;
}

export interface ChainTarget {
  readonly workspaceId: string;
  readonly datasetId: string;
}

const notFound = () => new AppError("not_found", "Dataset not found");

// ── What is published ───────────────────────────────────────────────────────────────────────

/** The published version of a dataset, read to know what would run today. */
export interface PublishedQuery {
  /** `null` if the dataset reads from others. */
  readonly connectionId: string | null;
  readonly versionId: string | null;
  readonly number: number | null;
  /** `null` if there is no published version or its text cannot be read with today's connector. */
  readonly template: ParsedTemplate | null;
  readonly definition: DatasetDefinition | null;
}

/**
 * The dialect the query is written in: that of its connector or, if it copies rows, that of the store.
 */
export function dialectOf(deps: ChainDeps, connectorId: string | null): SqlDialect | null {
  if (connectorId === null) return deps.store?.dialect ?? null;
  const manifest = deps.registry.get(connectorId)?.manifest;
  if (manifest === undefined) return null;
  return manifest.family === "sql" ? manifest.dialect : (deps.store?.dialect ?? null);
}

export async function publishedQuery(
  deps: ChainDeps,
  db: DatabaseExecutor,
  target: ChainTarget,
): Promise<PublishedQuery> {
  const [row] = await db
    .select({
      connectionId: dataset.connectionId,
      connectorId: connection.connectorId,
      versionId: datasetVersion.id,
      number: datasetVersion.number,
      text: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) throw notFound();
  const { connectionId, versionId, number, text } = row;
  if (versionId === null || text === null) {
    return { connectionId, versionId: null, number: null, template: null, definition: null };
  }
  const definition = datasetDefinitionDocument.parse(row.definition).value;
  const dialect = dialectOf(deps, row.connectorId);
  let template: ParsedTemplate | null = null;
  try {
    if (dialect !== null) template = parseTemplate(text, dialect);
  } catch (error) {
    // The text cannot be read with today's connector: running it is going to say so with its own
    // error.
    if (!isAppError(error)) throw error;
  }
  return { connectionId, versionId, number, template, definition };
}

// ── The map ────────────────────────────────────────────────────────────────────────────

/** What the published version of each workspace dataset reads. */
export async function publishedDependencies(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ id: dataset.id, definition: datasetVersion.definition })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        // Only a dataset without a connection reads from others: the others are not opened.
        sql`${dataset.connectionId} is null`,
        isNotNull(dataset.publishedVersionId),
      ),
    );
  return new Map(
    rows.map((row) => [
      row.id,
      datasetDefinitionDocument.parse(row.definition).value.references.map((r) => r.datasetId),
    ]),
  );
}

/**
 * Rejects publishing what would close a cycle. The path goes with the names of the datasets, which
 * whoever edits already sees.
 */
export async function assertNoCycle(
  db: DatabaseExecutor,
  target: ChainTarget,
  references: readonly DatasetReference[],
): Promise<void> {
  const map = await publishedDependencies(db, target.workspaceId);
  map.set(
    target.datasetId,
    references.map((reference) => reference.datasetId),
  );
  const cycle = findCycle(map, target.datasetId);
  if (cycle === null) return;
  const named = await db
    .select({ id: dataset.id, name: dataset.name })
    .from(dataset)
    .where(and(eq(dataset.workspaceId, target.workspaceId), inArray(dataset.id, cycle)));
  const names = new Map(named.map((row) => [row.id, row.name]));
  throw new AppError("validation_failed", "A dataset cannot read from itself", {
    details: { reason: "dataset_cycle", path: cycle.map((id) => names.get(id) ?? "?") },
  });
}

/** The datasets that read from this one, in their published version or in the last saved one. */
export const chainDatasetUsages: DatasetUsageProvider = async (db, target) => {
  const latest = sql`${datasetVersion.number} = (select max(v.number) from dataset_version v where v.dataset_id = ${dataset.id})`;
  const wanted = JSON.stringify([{ datasetId: target.datasetId.toLowerCase() }]);
  const reads = sql`${datasetVersion.definition} -> 'references' @> ${wanted}::jsonb`;
  const rows = await db
    .selectDistinct({ id: dataset.id, name: dataset.name })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.datasetId, dataset.id))
    .where(
      and(
        eq(dataset.workspaceId, target.workspaceId),
        sql`${dataset.connectionId} is null`,
        or(eq(datasetVersion.id, dataset.publishedVersionId), latest),
        reads,
      ),
    )
    .orderBy(asc(dataset.name), asc(dataset.id));
  return rows.map((row) => {
    const resource = { type: "query", workspaceId: target.workspaceId, id: row.id } as const;
    const visible = can(target.actor, "query.edit", resource);
    return { kind: "dataset", id: visible ? row.id : "", name: visible ? row.name : "" };
  });
};

// ── Who can see it ──────────────────────────────────────────────────────────────────

/** What whoever asks sees of the origins of a dataset, direct and indirect. */
export interface SourcesSight {
  /**
   * `all`: whole. `restricted`: some not. `missing`: some is no longer there or is not published.
   */
  sees: "all" | "restricted" | "missing";
  /** Whether there is a policy involved in some of those checked. */
  governed: boolean;
}

export async function sourcesSight(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reader: DataReader = "person",
): Promise<SourcesSight> {
  const seen = new Set<string>();
  const pending = references.map((reference) => reference.datasetId);
  let governed = false;
  for (let datasetId = pending.pop(); datasetId !== undefined; datasetId = pending.pop()) {
    if (seen.has(datasetId)) continue;
    seen.add(datasetId);
    const [row] = isUuid(datasetId)
      ? await db
          .select({ definition: datasetVersion.definition })
          .from(dataset)
          .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)))
      : [];
    if (!row || row.definition === null) return { sees: "missing", governed };
    const definition = datasetDefinitionDocument.parse(row.definition).value;
    const access = await sourceAccess(db, actor, { workspaceId, datasetId }, definition, reader);
    if (!access.whole) return { sees: "restricted", governed: true };
    governed ||= access.governed;
    pending.push(...definition.references.map((reference) => reference.datasetId));
  }
  return { sees: "all", governed };
}

/**
 * Demands seeing whole all the origins, direct and indirect. It does not say which are the ones
 * not: whoever cannot see them is not told their name either.
 */
export async function assertSeesSources(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reader: DataReader = "person",
): Promise<{ governed: boolean }> {
  const { sees, governed } = await sourcesSight(db, actor, workspaceId, references, reader);
  if (sees === "restricted") throw restricted();
  if (sees === "missing") {
    throw new AppError("conflict", "A dataset this one reads from is not available", {
      details: { reason: "source_missing" },
    });
  }
  return { governed };
}

/**
 * Whether whoever asks receives whole what is published of a dataset, and whether there is a policy
 * involved.
 */
export async function sourceAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  definition: DatasetDefinition,
  reader: DataReader = "person",
): Promise<{ whole: boolean; governed: boolean }> {
  // The decision first: it is the one that says whether there is a policy, and with it, whether the
  // columns serve.
  const { columns } = definition;
  const access = await datasetAccessDecision(db, actor, { ...target, columns }, reader);
  if (access === null) return { whole: true, governed: false };
  if (access.rows.kind !== "all" || access.masked.length > 0) {
    return { whole: false, governed: true };
  }
  // Without measured columns there is nothing to compare against here: it is compared on reading
  // the copy.
  const fits =
    columns.length === 0
      ? !access.positional?.some(({ among }) => among === null)
      : policyFits(access, columns);
  return { whole: fits, governed: true };
}

/**
 * A policy that does not fit its result lets nothing through, not through here either: a hidden
 * column that changed name would be seen again. It is not said which: it would name columns of the
 * origin.
 */
function policyFits(
  access: AccessDecision,
  columns: readonly { name: string; type: DatasetColumnType }[],
): boolean {
  try {
    openAccessGate(access, columns as readonly ColumnInfo[]);
    return true;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return false;
  }
}

const restricted = () =>
  new AppError("forbidden", "Not allowed: a dataset this one reads from has data you cannot see", {
    details: { reason: "source_access_restricted" },
  });

/**
 * The columns the policy of an origin leaves out for everyone, also those calculated with one of them. `columns`:
 * all those it has.
 */
export async function hiddenColumns(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  columns: readonly DatasetColumn[],
): Promise<string[]> {
  const { policy } = await datasetAccessFacts(db, actor, target);
  const hidden = policy.columns.filter((rule) => rule.class === "hidden").map((one) => one.column);
  return [...withCalculatedFrom(hidden, columns)].sort();
}

// ── What a copy depends on ───────────────────────────────────────────────────────────

/** What an origin puts into the fingerprint of whoever reads it. */
interface SourceStamp {
  readonly datasetId: string;
  /** What its copy comes from (`copyFingerprint`). */
  readonly fingerprint: string;
  /** Its hidden columns, in order. */
  readonly hidden: readonly string[];
  /**
   * What its calculated columns are worked out with (ADR 0520), if it has any: another zone gives other values. The
   * day is not here: a copy that asked for today's date keeps the one it was made on, like one that asked its
   * source.
   */
  readonly settings?: readonly [string, number];
}

const settingsStamp = (calculation: Calculation | null): Pick<SourceStamp, "settings"> =>
  calculation === null
    ? {}
    : { settings: [calculation.settings.timezone, calculation.settings.weekStart] };

/**
 * What was already found out about each dataset in one same walk; `null` if it has no fingerprint.
 * Two paths that reach the same dataset find it out once: without this, a layered chain costs
 * double for each layer. It holds for a single answer and is not saved: what decides whether a copy
 * is put is read again with its locks (`putCopy`).
 */
export type KnownStamps = Map<string, SourceStamp | null>;

/**
 * The fingerprint of some sources, once each and without it mattering in what order they were
 * named.
 */
function stampOf(sources: readonly SourceStamp[]): string {
  const each = new Map(sources.map((source) => [source.datasetId, source]));
  const ordered = [...each.keys()].sort().flatMap((id) => each.get(id) ?? []);
  return createHash("sha256")
    .update(
      JSON.stringify([
        "chain/v1",
        ordered.map(({ datasetId, fingerprint, hidden, settings }) => [
          datasetId,
          fingerprint,
          hidden,
          ...(settings === undefined ? [] : [settings]),
        ]),
      ]),
      "utf8",
    )
    .digest("hex");
}

/**
 * The fingerprint a copy of what is published would have today, or `null` if there is nothing to
 * save or something it reads is no longer there. It is what that of a copy is compared with to know
 * whether it holds.
 */
export async function fingerprintToday(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  query: PublishedQuery,
  reading: ReadonlySet<string> = new Set(),
  known: KnownStamps = new Map(),
): Promise<string | null> {
  if (query.versionId === null || query.definition === null) return null;
  const { connectionId, versionId, template, definition } = query;
  const stamp =
    connectionId === null
      ? await chainStamp(deps, db, actor, workspaceId, definition.references, reading, known)
      : await currentConnectionStamp(db, { workspaceId, connectionId });
  if (stamp === null) return null;
  const context =
    template === null
      ? {}
      : usedContext(
          template,
          await queryContextOf({ db, ...(deps.now ? { now: deps.now } : {}) }, actor, workspaceId),
        );
  return copyFingerprint({
    connectionId,
    connectionStamp: stamp,
    versionId,
    context: copyContext(context),
  });
}

/**
 * What changes the copy of a dataset that reads from others: what was published in each source,
 * where it reads from and which of its columns were left hidden. Which copy was read does not
 * enter: a refreshed source leaves whoever uses it behind, it does not invalidate it.
 *
 * It is today's, to compare. The one noted in a new copy does not come from here but from what that
 * copy read (`chainReading`): finding it out apart would note a change the read did not see.
 */
export async function chainStamp(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reading: ReadonlySet<string> = new Set(),
  known: KnownStamps = new Map(),
): Promise<string | null> {
  const sources: SourceStamp[] = [];
  for (const { datasetId } of references) {
    // A cycle should not exist; if it does, there is no fingerprint and no copy holds. Everyone who
    // reaches a cycle is left without a fingerprint, by any path: that too can be remembered.
    if (reading.has(datasetId)) return null;
    let source = known.get(datasetId);
    if (source === undefined) {
      source = await sourceStamp(deps, db, actor, { workspaceId, datasetId }, reading, known);
      known.set(datasetId, source);
    }
    if (source === null) return null;
    sources.push(source);
  }
  return stampOf(sources);
}

/**
 * What an origin puts today into the fingerprint of whoever reads it, or `null` if there is no
 * fingerprint to give it.
 */
async function sourceStamp(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  reading: ReadonlySet<string>,
  known: KnownStamps,
): Promise<SourceStamp | null> {
  const { workspaceId, datasetId } = target;
  const [found] = await db
    .select({ id: dataset.id })
    .from(dataset)
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)));
  if (!found) return null;
  const query = await publishedQuery(deps, db, target);
  const path = new Set([...reading, datasetId]);
  const fingerprint = await fingerprintToday(deps, db, actor, workspaceId, query, path, known);
  if (fingerprint === null) return null;
  const columns = query.definition?.columns ?? [];
  const calculation = await calculationOf({ db, now: deps.now }, workspaceId, columns);
  const hidden = await hiddenColumns(db, actor, target, columns);
  return { datasetId, fingerprint, hidden, ...settingsStamp(calculation) };
}

// ── Publish, move and delete ───────────────────────────────────────────────────────────

/** Whether whoever asks receives all the rows and no empty column of the dataset itself. */
export async function assertSeesWhole(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
): Promise<void> {
  const access = await datasetAccessDecision(db, actor, { ...target, columns: "published" });
  if (access !== null && (access.rows.kind !== "all" || access.masked.length > 0)) {
    throw new AppError("forbidden", "Not allowed: this dataset has data you cannot see in full", {
      details: { reason: "data_access_restricted" },
    });
  }
}

/**
 * What a dataset that reads from others has to meet to be published: it names at least one origin,
 * each exists, is published and in saved mode, none closes a cycle and whoever publishes sees them
 * whole.
 */
export async function assertPublishableChain(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  definition: DatasetDefinition,
): Promise<void> {
  const { workspaceId } = target;
  const { references } = definition;
  if (references.length === 0) {
    throw new AppError("validation_failed", "This dataset does not read from any other", {
      details: { reason: "no_sources" },
    });
  }
  await assertNoCycle(db, target, references);
  await assertSeesSources(db, actor, workspaceId, references);
  await assertSeesWhole(db, actor, target);
  const rows = await db
    .select({ id: dataset.id, enabled: datasetSaved.enabled })
    .from(dataset)
    .leftJoin(datasetSaved, eq(datasetSaved.datasetId, dataset.id))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        inArray(
          dataset.id,
          references.map((reference) => reference.datasetId),
        ),
      ),
    );
  const saved = new Set(rows.filter((row) => row.enabled === true).map((row) => row.id));
  const notSaved = references.filter((reference) => !saved.has(reference.datasetId));
  if (notSaved.length > 0) {
    throw new AppError("validation_failed", "A dataset this one reads from is not saved", {
      details: { reason: "source_not_saved", tables: notSaved.map((reference) => reference.name) },
    });
  }
}

const NUMERIC: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DATES: readonly DatasetColumnType[] = ["date", "datetime"];
const ORDERED: readonly DatasetColumnType[] = [...NUMERIC, ...DATES, "time"];

/**
 * What a summary says of the detail fits the published columns of that detail. What can be checked
 * without reading data: that each column exists and its type admits what was declared.
 */
export async function assertSummaryMatches(
  db: DatabaseExecutor,
  target: ChainTarget,
  definition: DatasetDefinition,
): Promise<void> {
  const summary = definition.summaryOf;
  if (summary === null) return;
  const [detail] =
    summary.datasetId === target.datasetId
      ? []
      : await db
          .select({ definition: datasetVersion.definition })
          .from(dataset)
          .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(
            and(eq(dataset.id, summary.datasetId), eq(dataset.workspaceId, target.workspaceId)),
          );
  if (!detail) {
    throw new AppError("validation_failed", "The dataset it summarizes is not available", {
      details: { reason: "summary_detail_missing" },
    });
  }
  const columns = datasetDefinitionDocument.parse(detail.definition).value.columns;
  const problems: { column: string; problem: string }[] = [];
  for (const rule of summary.columns) {
    if (rule.source === null) continue;
    const bad = (problem: string) => problems.push({ column: rule.column, problem });
    const [from, again] = columns.filter((column) => column.name === rule.source);
    const own = definition.columns.find((column) => column.name === rule.column);
    if (from === undefined || again !== undefined || own === undefined) {
      bad("source_column_missing");
    } else if (rule.kind === "sum" && !NUMERIC.includes(from.type)) {
      bad("source_not_a_number");
    } else if (rule.kind === "min" || rule.kind === "max") {
      const sameKind = NUMERIC.includes(from.type)
        ? NUMERIC.includes(own.type)
        : from.type === own.type;
      if (!ORDERED.includes(from.type) || !sameKind) bad("source_type");
    } else if (rule.kind === "group") {
      if (rule.cut === null) {
        if (from.type !== own.type) bad("source_type");
      } else if (!DATES.includes(from.type)) {
        bad("source_not_a_date");
      } else if (from.type === "date" && rule.cut.zone !== null) {
        bad("zone_on_a_date");
      }
    }
  }
  if (problems.length > 0) {
    throw new AppError(
      "validation_failed",
      "The summary does not match the dataset it summarizes",
      {
        details: { reason: "summary_mismatch", problems },
      },
    );
  }
}

// ── What an agent receives ───────────────────────────────────────────────────────────────

/**
 * What an agent can receive of a dataset that reads from others (ADR 0271 and 0275): the strictest
 * among all the connections its data comes from, direct and indirect, as they are today. The level
 * is the most closed; with «Solo cifras resumidas», the minimum of rows is the highest and the
 * lowest and the highest, the least any gives. If some origin cannot be determined, nothing.
 */
export async function chainAgentPolicy(
  db: DatabaseExecutor,
  workspaceId: string,
  references: readonly DatasetReference[],
  installation: AgentOutputLevel,
): Promise<AgentOutputPolicy> {
  const unknown: AgentOutputPolicy = { level: "structure", ...AGENT_SUMMARY_INITIAL };
  if (references.length === 0) return unknown;
  let level: AgentOutputLevel = "rows";
  // The rules of those that ask for summarized figures: those of one that gives rows are not in
  // use.
  const rules: AgentSummaryRule[] = [];
  const seen = new Set<string>();
  const pending = references.map((reference) => reference.datasetId);
  for (let datasetId = pending.pop(); datasetId !== undefined; datasetId = pending.pop()) {
    if (seen.has(datasetId)) continue;
    seen.add(datasetId);
    const [row] = isUuid(datasetId)
      ? await db
          .select({
            connectionId: dataset.connectionId,
            definition: datasetVersion.definition,
            agentOutput: connection.agentOutput,
            agentMinRows: connection.agentMinRows,
            agentExtremes: connection.agentExtremes,
            deletingAt: connection.deletingAt,
          })
          .from(dataset)
          .leftJoin(connection, eq(connection.id, dataset.connectionId))
          .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)))
      : [];
    if (!row || row.definition === null) return unknown;
    if (row.connectionId === null) {
      const { references: deeper } = datasetDefinitionDocument.parse(row.definition).value;
      if (deeper.length === 0) return unknown;
      pending.push(...deeper.map((reference) => reference.datasetId));
      continue;
    }
    const { agentMinRows: minRows, agentExtremes: extremes } = row;
    if (row.deletingAt !== null || minRows === null || extremes === null) return unknown;
    const own = row.agentOutput ?? installation;
    if (AGENT_OUTPUT_LEVELS.indexOf(own) < AGENT_OUTPUT_LEVELS.indexOf(level)) level = own;
    if (own === "aggregates") rules.push({ minRows, extremes });
  }
  if (level !== "aggregates") return { level, ...AGENT_SUMMARY_INITIAL };
  return {
    level,
    minRows: Math.max(...rules.map((rule) => rule.minRows)),
    extremes:
      AGENT_EXTREMES[Math.min(...rules.map((rule) => AGENT_EXTREMES.indexOf(rule.extremes)))] ??
      "none",
  };
}

// ── Reading the copies ────────────────────────────────────────────────────────────────────

/** A source ready to be read: its copy of today and the columns it is let see. */
export interface ChainSource {
  readonly name: string;
  readonly datasetId: string;
  readonly copy: SavedCopy;
  /** The columns of the copy the credential lets read. */
  readonly columns: readonly string[];
  /** What delivers its rows, with its calculated columns. Its first value goes in that place. */
  readonly rows: (dialect: SqlDialect, firstParameter: number) => CompiledQuery;
}

export interface ChainReading {
  readonly owner: SavedReadingOwner;
  readonly sources: readonly ChainSource[];
  /**
   * The fingerprint of what is read: of each origin, that of the chosen copy and the hidden columns
   * that were left out. It is the one noted in a copy that comes out of here. If something changed
   * after choosing, it does not match today's (`chainStamp`) and that copy is not put.
   */
  readonly stamp: string;
}

/**
 * Today's copies of what a dataset reads. Each origin has to be in saved mode with a copy that
 * holds: what is saved is read, not the source. The caller already checked access.
 */
export async function chainReading(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  references: readonly DatasetReference[],
  avoid: ReadonlySet<string>,
  reader: DataReader,
): Promise<ChainReading> {
  const { workspaceId } = target;
  if (references.length === 0) {
    throw new AppError("validation_failed", "This dataset does not read from any other", {
      details: { reason: "no_sources" },
    });
  }
  // Each origin is chosen once, even if the query names it with two names: what is read and what is
  // noted as read have to be the same.
  const chosen = new Map<string, Omit<ChainSource, "name"> & { stamp: SourceStamp }>();
  const known: KnownStamps = new Map();
  for (const { name, datasetId } of references) {
    if (chosen.has(datasetId)) continue;
    const query = await publishedQuery(deps, db, { workspaceId, datasetId });
    const { versionId, definition, connectionId, template } = query;
    if (versionId === null || definition === null) {
      throw new AppError("conflict", "A dataset this one reads from is not available", {
        details: { reason: "source_missing", table: name },
      });
    }
    const context =
      template === null
        ? {}
        : usedContext(
            template,
            await queryContextOf(
              { db, ...(deps.now ? { now: deps.now } : {}) },
              actor,
              workspaceId,
            ),
          );
    const state = await savedStateOf(
      db,
      {
        workspaceId,
        datasetId,
        connectionId,
        versionId,
        context,
        connectionStamp: () =>
          connectionId === null
            ? chainStamp(
                deps,
                db,
                actor,
                workspaceId,
                definition.references,
                new Set([datasetId]),
                known,
              )
            : currentConnectionStamp(db, { workspaceId, connectionId }),
      },
      avoid,
    );
    if (state.kind !== "copy") {
      throw new AppError(
        "conflict",
        "A dataset this one reads from has no saved copy that is up to date",
        {
          details: {
            reason: state.kind === "live" ? "source_not_saved" : "source_copy_missing",
            table: name,
          },
        },
      );
    }
    const { copy } = state;
    const declared = definition.columns;
    const origin = { workspaceId, datasetId };
    const access = await datasetAccessDecision(db, actor, { ...origin, columns: declared }, reader);
    const calculation = await calculationOf({ db, now: deps.now }, workspaceId, declared);
    // One that no longer fits what the copy brings is not there: whoever names it finds out.
    const brought =
      (calculation === null ? null : calculateRows(copy.described, calculation)?.columns) ??
      copy.described;
    if (access !== null && !policyFits(access, brought)) throw restricted();
    const hidden = new Set(await hiddenColumns(db, actor, origin, declared));
    const visible = new Set(brought.map(({ name }) => name).filter((name) => !hidden.has(name)));
    const columns = copy.columns.filter((column) => !hidden.has(column));
    if (columns.length === 0) throw restricted();
    const stamp = {
      datasetId,
      fingerprint: copy.fingerprint,
      hidden: [...hidden],
      ...settingsStamp(calculation),
    };
    // Only what the credential reaches: a hidden column is not even named.
    const reached = {
      id: copy.id,
      described: copy.described.filter(({ name }) => !hidden.has(name)),
    };
    chosen.set(datasetId, {
      datasetId,
      copy,
      columns,
      rows: (dialect, first) => calculatedCopyRows(reached, dialect, calculation, visible, first),
      stamp,
    });
  }
  const read = [...chosen.values()];
  return {
    owner: {
      workspaceId,
      readingOf: target.datasetId,
      sources: read.map(({ datasetId, copy, columns }) => ({
        datasetId,
        table: copyTableOf(copy.id),
        columns,
      })),
    },
    sources: references.flatMap(({ name, datasetId }) => {
      const source = chosen.get(datasetId);
      if (source === undefined) return [];
      const { copy, columns, rows } = source;
      return [{ name, datasetId, copy, columns, rows }];
    }),
    stamp: stampOf(read.map((source) => source.stamp)),
  };
}

/**
 * The query over the copies: each origin is a table with its name, with only the columns let see,
 * and the dataset text goes whole inside parentheses, with its own `with` and its order.
 */
export function chainStatement(
  { sql, params: own }: Pick<CompiledQuery, "sql" | "params">,
  sources: readonly Pick<ChainSource, "name" | "rows">[],
  dialect: SqlDialect,
): CompiledQuery {
  const before: QueryParam[] = [];
  const tables = sources.map(({ name, rows }) => {
    const { sql: table, params } = rows(dialect, own.length + before.length + 1);
    before.push(...params);
    return `${quoteIdentifier(dialect, name)} as (${table})`;
  });
  return {
    sql: `with ${tables.join(", ")} (\n${sql}\n)`,
    // With `?` placeholders, the order of the list is that of the text.
    params: dialect.parameters.style === "positional" ? [...before, ...own] : [...own, ...before],
  };
}
