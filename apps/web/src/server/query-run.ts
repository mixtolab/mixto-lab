/**
 * Running a query: the nine steps of the engine (ADR 0031), on the app side.
 *
 * 1. Resolve: which text and which parameters run, over which connection. A loose query brings them
 *    in the request; a dataset, its published version or the draft of whoever asks.
 * 2. Validate parameters: types, default values and validations (`@mixto/query`). Also, the
 *    read-only filter over the already built query, without values.
 * 3. Authorize: `can` before everything else. Today every run asks for `query.edit`; pages (F2) add
 *    their own. Then, data access (ADR 0032): the published version of a dataset runs with the
 *    access decision of whoever asks; a loose query or a draft are free SQL, and only run for
 *    whoever sees the whole connection.
 * 4. Key: the fingerprint of the values, of the context variables the query uses and of the access
 *    of whoever asks, signed with a server key. It goes to the history; the cache (task 10) reuses
 *    it.
 * 5. Cache (task 10, ADR 0041): only the published version of a dataset, or a statement of a model
 *    over several (ADR 0476), with the ruling policy. A current result is delivered without touching the source; if there is none, a single instance
 *    calculates it and the rest wait (`query-run-cache.ts`). Everything else runs as before. 6-8.
 *    Estimate, run with limits and normalize (`executeQuery` of `@mixto/query`), over a session the
 *    vault opens (`openConnectionSession`) with the wrapped connector.
 * 9. Save and record: a row in `query_run` for each authorized run, whether it went well or not,
 *    and a line in the log. Neither carries values or rows; the source failure goes whole
 *    (`toSourceErrorData`), except with a policy involved.
 *
 * The original message of the source comes out in the response only to whoever can edit the query
 * and, if the dataset has a policy, also sees the whole connection: that message may repeat a value
 * of a row the person does not receive. For the same reason, when there is a policy involved (that
 * of the dataset that runs or, in free SQL, some of its connection) that message is not saved in
 * the history or in the log: there the error class and the fixed message of the connector stay, and
 * whoever sees the whole connection reads it in the response on running again.
 *
 * This is the only path that runs a query against a source. Every new surface (pages, exploration,
 * agent, export, sends, prewarming) calls `runQuery` with the person's actor, and thus inherits
 * data access without writing it again.
 *
 * The long query queue (task 11, `query-jobs.ts`) too: it saves what was resolved on asking
 * (`checkRunRequest`, which already decides access), and on running it decides again with whoever
 * asked. A source that launches jobs hands the engine the session from which it collects
 * (`QueryDriver`), not the rows. And the saved result carries the fingerprint of the decision
 * (`AccessStamp`): whoever delivers it later asks `sameAccessToday` and, if the rule changed, does
 * not deliver it.
 */
import { createHash, createHmac } from "node:crypto";
import {
  type AnyConnector,
  type Capability,
  type CommonType,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type JobTicket,
  type JsonValue,
  type Row,
  type SqlDialect,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import {
  type AccessDecision,
  type Actor,
  AGENT_SUMMARY_INITIAL,
  type AgentAnswer,
  type AgentExtremes,
  type AgentOutputLevel,
  type AgentOutputPolicy,
  AppError,
  accessKey,
  agentOutputCovers,
  assertCan,
  can,
  checkQueryParameters,
  type DatasetColumn,
  type DatasetReference,
  isAppError,
  isUuid,
  type Logger,
  type QueryParameter,
  queryParameterOf,
  type ResourceFor,
  type SavedCopyInputs,
  type SecretBox,
  uuidv7,
} from "@mixto/core";
import {
  type Calculation,
  calculateRows,
  calculatesWithToday,
  dividingColumns,
  hasCalculated,
  queriedColumns,
} from "@mixto/core/formula";
import {
  connection,
  type Database,
  dataset,
  datasetCopy,
  findActor,
  page,
  pageVersion,
  type QueryOrigin,
  type QueryRunOrigin,
  queryRun,
  recordAudit,
} from "@mixto/db";
import { isStoreMissingTable, type MaterializationStore, type SessionOwner } from "@mixto/platform";
import {
  assertConfirmedColumns,
  assertReadOnly,
  type CalculatedSource,
  CLOSE_GRACE_MS,
  type CompiledQuery,
  calculatedAmong,
  closeWithin,
  compileShapeQuery,
  type DatetimeKind,
  executeQuery,
  kindsOverCalculated,
  type LowerLimits,
  lookedRows,
  narrowLimits,
  openAccessGate,
  type PreparedQuery,
  type PushdownQuery,
  parseTemplate,
  passReadConfirmation,
  prepareQuery,
  type QueryLimits,
  type QueryResult,
  type ReadConfirmation,
  type ReadConfirmationPassed,
  type ResultStream,
  type RowLook,
  rowPrefilter,
  rowsHeldBack,
  type StreamStats,
  sourceRowLimit,
  streamQuery,
  type TruncatedBy,
  type TypedParameter,
  typedParameters,
  withCalculatedColumns,
  withinTime,
  withoutSeparator,
} from "@mixto/query";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { DateSuggestion } from "@/lib/dataset-api";
import { calendarRuleNames, versionNamesRule } from "./comparison-rules";
import { openConnectionSession, sealedSecretsStamp } from "./connection-vault";
import {
  assertFullConnectionAccess,
  type DataReader,
  datasetAccessDecision,
  hasFullConnectionAccess,
} from "./data-access";
import {
  assertSeesSources,
  type ChainSource,
  chainAgentPolicy,
  chainReading,
  chainStamp,
  chainStatement,
} from "./dataset-chain";
import { runWithDateReview } from "./dataset-dates";
import { observeResultSchema } from "./dataset-schema";
import { resolveDataset } from "./datasets";
import { versionDeclaresModel } from "./page-models";
import { type CachedReading, type QueryCacheDeps, readEpochs, storeStamp } from "./query-cache";
import { calculationIn, currentConnectionStamp, queryContextOf } from "./query-context";
import { QueryRefreshSkipped } from "./query-refresh-skipped";
import {
  type CachePlan,
  peekCache,
  planCache,
  type RefreshQueue,
  type RefreshState,
  refreshInCache,
  serveFromCache,
  storeInCache,
} from "./query-run-cache";
import { acquireSlot, type Slot, type SlotPolicy, slotPolicyFor } from "./query-slots";
import {
  calculatedInCopy,
  copyBlockers,
  copyContext,
  copyDatetimes,
  copyFingerprint,
  copyStatement,
  copyTableOf,
  isLate,
  readsFromCopy,
  type SavedCopy,
  savedBlockedError,
  savedPlaceOf,
  savedStateOf,
} from "./saved-copy";

export interface QueryRunDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /**
   * The materialization store. With it the connections of sources that do not run SQL (files) are
   * queried: their rows live there. Without it, those connections cannot be queried.
   */
  store?: MaterializationStore;
  /** The installation ceiling (`QUERY_*`). */
  limits: QueryLimits;
  /** The key of the value fingerprint (`fingerprintKey`). */
  fingerprintKey: Uint8Array;
  /**
   * The result cache (task 10, ADR 0041). Without it, everything comes from the source, as before.
   */
  queryCache?: QueryCacheDeps;
  /** How many queries run at once per connection: the installation ceiling (task 11). */
  concurrency: SlotPolicy;
  /**
   * It is called on releasing a query's slot, with its connection. In server mode it wakes the long
   * query runner: the active one of the signal may be holding that slot (ADR 0118, "Second
   * round").
   */
  afterSlotRelease?: ((connectionId: string) => void) | undefined;
  /** The clock. For tests. */
  now?: () => Date;
  /**
   * Who refreshes what expired (task 31, ADR 0111). Without it, no dataset delivers the expired,
   * even with the option on.
   */
  refresh?: RefreshQueue;
  /**
   * The output level towards agents of a connection that did not choose its own
   * (`AGENT_DATA_OUTPUT_DEFAULT`, ADR 0271). Without it, the most closed.
   */
  agentOutput?: AgentOutputLevel;
}

export { currentConnectionStamp, QueryRefreshSkipped, queryContextOf };

/**
 * Where a model statement runs: on a connection, or in the store over the saved copies of the
 * datasets it reads (ADR 0272), which may be of different connections.
 */
export type ModelPlaceTarget =
  /** `datasets`: those the statement reads, which say how long its answer is kept (ADR 0476). */
  | { kind: "connection"; connectionId: string; datasets: readonly string[] }
  | { kind: "copies"; copies: readonly { id: string; connectionId: string }[] };

/** What is run: a dataset, or a loose query over a connection. */
export type QueryRunTarget =
  | { kind: "dataset"; datasetId: string; source: "draft" | "published" }
  | {
      kind: "ad_hoc";
      connectionId: string;
      text: string;
      parameters: readonly QueryParameter[];
    }
  /**
   * What was already resolved and checked on asking for a long query: it is what the queue runs.
   */
  | { kind: "stored"; stored: StoredTarget }
  /**
   * A statement the model engine already built over published datasets (ADR 0237 and 0246), from a
   * connection or from its saved copies. The access decision of whoever asks is written inside
   * (`access`). Only the server builds it: no route takes it from a request.
   */
  | {
      kind: "model";
      modelId: string;
      place: ModelPlaceTarget;
      statement: CompiledQuery;
      access: AccessDecision | null;
      governed: boolean;
    };

/**
 * What runs, already resolved. It is also what a long query saves on being asked for, so that the
 * queue runs what was checked and with the same access decision as the direct path.
 */
export interface StoredTarget {
  /** `null` in a dataset that reads from others: it is read from the copies (ADR 0275). */
  connectionId: string | null;
  text: string;
  parameters: readonly QueryParameter[];
  /**
   * All its columns, if some are calculated with a formula (ADR 0520): the query does not bring those, and
   * whoever runs it adds them.
   */
  columns?: readonly DatasetColumn[] | undefined;
  dataset: {
    id: string;
    version: number | null;
    /**
     * Where the text came from (ADR 0032): the published version runs with the dataset policy; the
     * draft is free SQL, and asks to see the whole connection.
     */
    source: "draft" | "published";
    /** Only with the published version: what that version saved, to warn if the source changed. */
    published: { versionId: string; columns: readonly DatasetColumn[] } | null;
    /** The datasets it reads from. Without them, it reads from its connection. */
    references?: readonly DatasetReference[];
  } | null;
}

/**
 * What the engine passes to whoever drives a source that launches jobs and collects them later
 * (task 11), instead of running itself.
 */
export interface DriverInput {
  session: ConnectorSession;
  capabilities: readonly Capability[];
  query: PreparedQuery;
  limits: QueryLimits;
  signal: AbortSignal | undefined;
  /** What was already spent of the time on opening the session. */
  elapsedMs: number;
  /**
   * The row cap asked of the source on launching the job: the same `executeQuery` would ask with
   * the access decision of whoever asks (without a cap if there is a row filter).
   */
  sourceMaxRows: number;
  /**
   * The warning threshold of the connection (ADR 0090). The driver calls it with what the source
   * estimated (or `null` if it did not report bytes), before launching the job: it throws
   * `read_confirmation_required` if what was estimated reaches the threshold and whoever asks did
   * not accept it.
   */
  confirmRead: (estimatedBytesRead: number | null) => void;
}

/**
 * What the source driver returns: the session from which the engine reads the result, not the
 * result. That way what a source with jobs delivers passes through `executeQuery` and through the
 * access decision of whoever asks, in the same place as everything else (ADR 0032, "A single
 * door").
 */
export interface DrivenSession {
  session: ConnectorSession;
  capabilities: readonly Capability[];
  limits: QueryLimits;
}
export type QueryDriver = (input: DriverInput) => Promise<DrivenSession>;

/**
 * With what decision a query ran, for whoever saves its result and delivers it later (ADR 0032,
 * "For the tasks that follow", task 11: the result belongs to that access key, and whoever
 * collects it goes through the same decision). If the rule changes, nobody receives a saved result
 * the new rule would not give them. It carries no values: the decision goes as a signed
 * fingerprint.
 *
 * - `dataset`: the published version, with the fingerprint of the decision (`null` if it had no
 *   policy).
 * - `connection`: free SQL, which asked to see the whole connection.
 */
export type AccessStamp =
  | { kind: "dataset"; datasetId: string; key: string | null }
  | { kind: "connection"; connectionId: string };

/**
 * Prewarming (`cache: "fill"`) had nothing to do: what is saved is still current (`fresh`), or the
 * ruling policy saves nothing (`no_cache`). It is not a failure or a run: it leaves no row in the
 * history (ADR 0043).
 */
export class QueryPrewarmSkipped extends Error {
  constructor(readonly reason: "fresh" | "no_cache") {
    super(`Nothing to prewarm: ${reason}`);
    this.name = "QueryPrewarmSkipped";
  }
}

/** A reading nobody asked for would have cost, and there was nothing kept to deliver (ADR 0359). */
const NOTHING_KEPT = "nothing_kept";
const nothingKept = () =>
  new AppError("conflict", "There is nothing kept to show without reading the source", {
    details: { reason: NOTHING_KEPT },
  });
const isNothingKept = (error: unknown): boolean =>
  isAppError(error) && error.details?.reason === NOTHING_KEPT;

/**
 * The run did not finish in this call and goes on in another: the engine releases the session,
 * notes nothing in the history and does not release the connection slot. Only a `QueryDriver`
 * throws it.
 */
export class QuerySuspended extends Error {
  constructor() {
    super("The query continues in another call");
    this.name = "QuerySuspended";
  }
}

export interface QueryRunRequest {
  /** Only direct draft previews and agent row requests opt in (ADR 0335). */
  reviewDates?: boolean;
  target: QueryRunTarget;
  /** The values, unchecked. */
  params: unknown;
  /** What whoever asks wants to lower of the limits. It never raises them. */
  limits?: LowerLimits | undefined;
  origin: QueryOrigin;
  /**
   * Only with `origin: "agent"` (ADR 0271): what the agent caller is going to deliver to it. If the
   * connection level does not cover it, it neither runs nor reads the cache. Without saying it, it
   * is taken as by rows. It is a promise of the caller, inside the server: with `aggregates` it
   * delivers only figures that meet the rule it names (`agent-data.ts`), and the connection cannot
   * ask for a stricter one.
   */
  agentAnswer?: AgentAnswer | undefined;
  /**
   * The published page it is looked at from (ADR 0183). With it, for whoever does not have
   * `query.edit`, `page.view` on that page is enough, as long as the target is the published
   * version of a dataset the published version of the page declares: the engine checks it here, it
   * does not believe the caller. The row and column access of the person holds the same.
   */
  page?: { pageId: string } | undefined;
  /**
   * What whoever asks accepted to read, if the connection has a warning threshold (ADR 0090): the
   * bytes the `read_confirmation_required` rejection showed them, or `null` if they accepted
   * without a number. Without this, a query whose estimate reaches the threshold does not run.
   * Prewarming does not bring it: there is nobody to confirm, it runs anyway and is noted in the
   * history and in the audit.
   */
  confirmRead?: { bytesRead: number | null } | undefined;
  /** It is activated if whoever asks stops waiting. */
  signal?: AbortSignal | undefined;
  /** The number of the run, if it already has it (a long query uses that of its job). */
  runId?: string | undefined;
  /**
   * A connection slot the caller already took. Without it, the engine takes one and releases it.
   * With it, the caller releases it: it may stay occupied between one call and another.
   */
  slot?: Slot | undefined;
  /**
   * It runs through the queue, not inside a request: the time ceiling of long queries holds, and
   * the connection's own time (which is that of those waiting for an answer) is not applied. Its
   * answer, also, is saved in the row of the long query: with a policy involved, the error that
   * comes out does not carry the source message (ADR 0032).
   */
  background?: boolean | undefined;
  /** What this run already took in earlier calls, for the history. */
  priorMs?: number | undefined;
  /** Who drives a source that launches jobs. Without it, the engine runs over the session. */
  driver?: QueryDriver | undefined;
  /** Receives the decision it runs with, for whoever saves the result (`AccessStamp`). */
  onAccess?: ((stamp: AccessStamp) => void) | undefined;
  /**
   * Receives the label and the shape and decimals setting (ADR 0038, 0193) of each result column that has one
   * in the published version of the dataset that ran (ADR 0183): the shapes input asks for it for the widget
   * format. Only columns that are in the result (a hidden one is not named), and only on running the
   * published version. It does not go in `QueryRunResponse`: that response is returned as is by
   * `/queries/run` and the saved result of the queue, with its strict schema.
   */
  onColumnSettings?: ((settings: readonly ColumnSettings[]) => void) | undefined;
  /**
   * `"off"`: this run does not go through the result cache, neither to read nor to save. The queue
   * asks for it for the one that already launched its job in the source in another call: what it
   * collects cannot be tied to the invalidation generation of now (ADR 0041, "Integration with tasks
   * 11 and 17").
   *
   * `"fill"`: prewarming asks for it (ADR 0043). It only calculates if there is nothing current
   * under this key, and then goes by the usual path (the shared wait included). If there is already
   * a current result, or the policy does not save, it throws `QueryPrewarmSkipped` and notes
   * nothing.
   */
  cache?: "off" | "fill" | "refresh" | undefined;
  /**
   * Nobody asked for this reading: a screen opens with it (ADR 0359). It delivers what is already
   * kept and, if there is nothing, it reads the source as any other run, large reads included: they
   * ask to be confirmed. Not from a source that launches a job per query, which is what warehouses
   * that charge for reading do: there it throws `nothing_kept`, and leaves no row in the history.
   */
  unasked?: boolean | undefined;
  /**
   * Its answer goes beside what the person is doing, and nobody waits for it to go on (ADR 0458): it
   * takes its turn with the background, at most half of the connection, and does not count for the caps
   * of the person. It is only for whoever calls inside the server: no route takes it from a request.
   */
  beside?: boolean | undefined;
  /**
   * Only with `cache: "refresh"` (ADR 0111): the limits whoever received the expired ran with,
   * which are those of the key to refresh. What is saved falls under that key only if the content
   * limits of this run (rows, bytes of the result and bytes read) are the same; if the installation
   * changed them in between, nothing is saved (`QueryRefreshSkipped`). Time does not count: a cut
   * by time is an error, never a half result.
   */
  cacheKeyLimits?: QueryLimits | undefined;
  /**
   * Parameters whose value has to reach the source. If some does not enter the compiled text (the
   * query does not name it, or it goes in a block that was left out), it neither runs nor reads the
   * cache: `parameter_not_applied`. It is only for whoever calls inside the server (the period
   * comparison, ADR 0162): no route takes it from a request.
   */
  requireParameters?: readonly string[] | undefined;
  /**
   * What the source does over the query before delivering: filter, group and cut (ADR 0226). The
   * access decision of whoever asks is written inside, before grouping, and the cache key
   * distinguishes it. It is only for whoever calls inside the server (`runShapedQuery`): no route
   * takes it from a request. It does not hold with `background` or with `driver`.
   */
  pushdown?: PushdownQuery | undefined;
  /**
   * With a `pushdown` that brings formulas (ADR 0274): the columns they were checked with, those this
   * same query already delivered to whoever asks. The hidden ones for them are put by the published
   * version.
   */
  pushdownColumns?: QueryRunResponse["columns"] | undefined;
  /**
   * What the date and time columns of that query bring, seen in the rows it delivered: a calculated column needs
   * it to be worked out in the source (ADR 0520), also for the rows that are looked for.
   */
  pushdownKinds?: Readonly<Record<string, DatetimeKind>> | undefined;
  /**
   * Only the rows that say this, in the source and over all of them (ADR 0392): the same query, with
   * its same columns, and the same access gate over what it brings. It does not hold with `pushdown`,
   * `background` or `driver`.
   */
  looks?: readonly RowLook[] | undefined;
  /** Check the exact dataset and source of a one-off date review before opening it (ADR 0335). */
  onReviewSource?: (target: StoredTarget, canReview: boolean) => void;
  /** The dialect of whoever answers: the source or, with a saved copy, the store. */
  onDialect?: ((dialect: SqlDialect) => void) | undefined;
}

export interface QueryRunResponse {
  dateSuggestions?: DateSuggestion[];
  runId: string;
  /**
   * `masked` goes only on the columns that arrive empty because of their class (ADR 0032), and `calculated` on those
   * that the table calculates with a formula (ADR 0520): its query does not bring them.
   */
  columns: { name: string; type: CommonType; masked?: true; calculated?: true }[];
  rows: readonly Row[];
  truncated: boolean;
  truncatedBy: TruncatedBy | null;
  origin: "source" | "cache";
  /** Age of the saved result. `null` if it came from the source. */
  ageSeconds: number | null;
  /**
   * Until when what was saved holds. `null` if it came from the source or if the policy does not
   * expire.
   */
  expiresAt: Date | null;
  durationMs: number;
  /**
   * The result came out of the cache already expired, because the dataset asked to "serve and
   * refresh" (ADR 0111): `ageSeconds` says how old it is and `expiresAt` when it expired. False in
   * everything else.
   */
  stale: boolean;
  /**
   * What happened with the refresh that follows delivering the expired: this request launched it,
   * there was already one pending (or it was tried less than a minute ago) or it could not be done.
   * `null` if the expired was not delivered.
   */
  refresh: RefreshState | null;
  /**
   * The data came from the saved copy of the dataset and not from its source (F4 task 3, ADR 0269):
   * from when they are, how often they are expected to be up to date and whether they are already
   * past it. `null` live.
   */
  saved: SavedReading | null;
}

export interface SavedReading {
  /** When the source started to be read: the data are, at most, from that moment. */
  readonly readAt: Date;
  readonly expectedSeconds: number | null;
  readonly late: boolean;
}

/**
 * The copy that was going to be read (or some, if they were several) is no longer in the store: a
 * refresh put another between choosing and opening it. It is not a failure of whoever asks or
 * leaves a trace: it starts again with what there is now. With a dataset `runQuery` does it; with a
 * model, whoever asked it, because the whole question has to be repeated and not only one of its
 * statements.
 */
export class SavedCopyGone extends Error {
  constructor(readonly copyIds: readonly string[]) {
    super("The saved copy is no longer in the store");
    this.name = "SavedCopyGone";
  }
}

/** With what the saved copy is resolved on preparing a run. */
interface SavedChoice {
  /**
   * `live`: this run goes to the source even if the dataset is saved. The refresh asks for it,
   * which is what makes the copy, and the one that already launched its job in the source in
   * another call.
   */
  readonly mode: "copy" | "live";
  readonly avoid: ReadonlySet<string>;
}
const ANY_COPY: SavedChoice = { mode: "copy", avoid: new Set() };

/**
 * What a dataset column says about how it is shown: its shape and decimals (ADR 0038), its currency
 * or unit (ADR 0223) and its label, the name the person gave it for whoever looks (ADR 0193).
 */
export interface ColumnSettings {
  readonly name: string;
  readonly label: DatasetColumn["label"];
  readonly format: DatasetColumn["format"];
  readonly decimals: DatasetColumn["decimals"];
  readonly currency: DatasetColumn["currency"];
  readonly unit: DatasetColumn["unit"];
  /** It is calculated with a division (ADR 0261 and 0520): it has no decimals of its own. */
  readonly divided?: true;
}

/**
 * The settings of the result columns that have them in the published dataset. Only when what ran is
 * that published version: the draft has its own columns.
 */
function columnSettingsOf(
  target: QueryRunTarget,
  resolved: Resolved | undefined,
  columns: readonly { name: string }[],
): ColumnSettings[] {
  if (target.kind !== "dataset" || target.source !== "published") return [];
  const declared = resolved?.dataset?.published?.columns ?? [];
  const present = new Set(columns.map((column) => column.name));
  const dividing = dividingColumns(declared);
  return declared
    .filter(
      (c) =>
        present.has(c.name) &&
        (c.label !== null || c.format !== null || c.decimals !== null || dividing.has(c.name)),
    )
    .map((c) => ({
      name: c.name,
      label: c.label,
      format: c.format,
      decimals: c.decimals,
      currency: c.currency,
      unit: c.unit,
      ...(dividing.has(c.name) ? { divided: true as const } : {}),
    }));
}

/**
 * All the columns a dataset query delivers, to write its formulas: those whoever asks already
 * received, with the type the source said, and those they do not see, as the published version
 * saved them. These are only used to apply the policy: no formula can name them.
 */
function pushdownColumnsOf(
  { pushdownColumns = [] }: Pick<QueryRunRequest, "pushdownColumns">,
  { dataset }: Resolved,
  access: AccessDecision | null,
): QueryRunResponse["columns"] {
  const hidden = new Set(access?.hidden ?? []);
  const seen = pushdownColumns.filter(({ name }) => !hidden.has(name));
  const saved = dataset?.published?.columns ?? [];
  return [
    ...seen,
    ...saved.filter(({ name }) => hidden.has(name)).map(({ name, type }) => ({ name, type })),
  ];
}

/** What adds its calculated columns to the rows as they arrive (ADR 0520). */
const calculateWith = (calculation: Calculation | null): ExecuteOptions["calculate"] =>
  calculation === null ? undefined : (columns) => calculateRows(columns, calculation);

/**
 * What the source works out its calculated columns from: with the type it said of each column and what its dates
 * and times are, if its rows were already read.
 */
function calculatedSourceOf(
  calculation: Calculation,
  types: QueryRunResponse["columns"],
  { pushdownKinds = {} }: Pick<QueryRunRequest, "pushdownKinds">,
): CalculatedSource {
  return {
    ...calculation,
    types: types.map(({ name, type }) => ({ name, type })),
    datetimes: pushdownKinds,
  };
}

/**
 * The query with the calculated columns among `names`, for whoever chooses its rows by them: its other columns
 * stay as they are.
 */
function withChosenColumns(
  query: PreparedQuery,
  own: CalculatedSource,
  names: readonly string[],
  dialect: SqlDialect,
): PreparedQuery {
  const chosen = calculatedAmong(own.columns, new Set(names));
  if (chosen.length === 0) return query;
  const all = new Set([...queriedColumns(own.columns).map(({ name }) => name), ...chosen]);
  return { ...query, ...withCalculatedColumns(query, own, all, dialect, { keepOrder: true }) };
}

/**
 * The policy over the rows, in the source. By a calculated column that the source cannot work out, the access
 * gate filters, over the rows the app completes.
 */
function prefilterOf(
  query: PreparedQuery,
  dialect: SqlDialect,
  access: AccessDecision,
  own: CalculatedSource | null,
): ReturnType<typeof rowPrefilter> {
  if (own === null || access.rows.kind !== "filtered") return rowPrefilter(query, dialect, access);
  const named = access.rows.filters.map(({ column }) => column);
  try {
    return rowPrefilter(withChosenColumns(query, own, named, dialect), dialect, access);
  } catch (error) {
    if (!isAppError(error) || error.status >= 500) throw error;
    return null;
  }
}

/** What is added to the time of a query to decide how long its slot in the connection lives. */
export const SLOT_MARGIN_MS = CLOSE_GRACE_MS + 5000;

/**
 * Releases the slot the engine took. If it cannot be done, whoever asks receives the same they
 * would have received, but the slot stays occupied until it expires: the server log says so, so
 * that a queue that fills without a visible reason has somewhere to be looked at.
 */
async function releaseOwnSlot(
  logger: Logger,
  slot: Slot,
  where: { workspaceId: string; connectionId: string },
): Promise<void> {
  try {
    await slot.release();
  } catch (error) {
    logger.warn("query.slot.release_failed", { ...where, slotId: slot.id, error });
  }
}

/**
 * Whether a run is background: nobody waits for its answer (prewarming and the refresh of what
 * expired, ADR 0111). It is the same predicate that decides it runs without confirming a large read
 * (`unattended`) and the one the slot sharing uses (ADR 0114): background does not count for the
 * person's caps and the connection gives it at most half of its slots.
 */
export function isBackgroundRun(origin: string, cache?: string): boolean {
  return origin === "prewarm" || cache === "refresh";
}

/** The fingerprint of a run that only brings some of its rows: what it chooses them by goes in it. */
function looksFingerprint(
  key: Uint8Array,
  hash: string,
  looks: readonly RowLook[],
  own: QueryRunRequest["pushdownKinds"] | null,
): string {
  const kinds = own === null ? "" : `:${JSON.stringify(own ?? {})}`;
  return createHmac("sha256", key)
    .update(`looks/v1:${hash}:${JSON.stringify(looks)}${kinds}`, "utf8")
    .digest("hex");
}

/** What the cache key knows of the copy being read. */
const copyStampOf = (copy: SavedCopy) => () => Promise.resolve(copy.id);

/** The fingerprint key, derived from the installation secret. */
export function fingerprintKey(authSecret: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(`mixto/query-run/v1:${authSecret}`).digest());
}

/** What makes a calculation give something else. The day, only if some formula asks for it. */
function calculationKey({ columns, settings }: Calculation): JsonValue {
  const { timezone, weekStart, today } = settings;
  return [
    columns.flatMap(({ name, formula }) => (formula === undefined ? [] : [[name, formula]])),
    timezone,
    weekStart,
    calculatesWithToday(columns) ? today : null,
  ] as unknown as JsonValue;
}

/**
 * The fingerprint of a run: equal for the same values, the same context and the same access;
 * impossible to guess without the key.
 *
 * `access` is the access decision of whoever asks, or `null` if the query runs without a policy. It
 * enters through its stable form (`accessKey` of `@mixto/core`), which is by scope and not by
 * person: two people who would receive the same give the same fingerprint, and two with different
 * access never. Without a policy, the fingerprint is that from before this contract.
 *
 * For the cache (task 10): its key is this fingerprint plus the dataset and its version. It builds
 * no other on its own, and saves only what `executeQuery` returns with this same decision, which
 * already comes filtered. That way two people with different access never share a result.
 */
export function queryFingerprint(
  key: Uint8Array,
  prepared: Pick<PreparedQuery, "normalized" | "context">,
  access: AccessDecision | null,
  calculation: Calculation | null = null,
): string {
  const stable = JSON.stringify({
    params: prepared.normalized,
    context: prepared.context,
    ...(access === null ? {} : { access: accessKey(access) }),
    ...(calculation === null ? {} : { calculated: calculationKey(calculation) }),
  });
  return createHmac("sha256", key).update(stable, "utf8").digest("hex");
}

/**
 * The fingerprint of a run plus what the source does over its result (ADR 0226). The SQL of a
 * formula also depends on the type of its columns.
 */
function pushdownFingerprint(
  key: Uint8Array,
  hash: string,
  pushdown: PushdownQuery,
  columns: QueryRunRequest["pushdownColumns"],
  /** What its dates and times bring, if some of its columns are calculated. */
  own: QueryRunRequest["pushdownKinds"] | null,
): string {
  const typed =
    pushdown.formulas === undefined && own === null ? "" : `:${JSON.stringify(columns ?? [])}`;
  const kinds = own === null ? "" : `:${JSON.stringify(own ?? {})}`;
  return createHmac("sha256", key)
    .update(`pushdown/v1:${hash}:${JSON.stringify(pushdown)}${typed}${kinds}`, "utf8")
    .digest("hex");
}

/**
 * The fingerprint of an access decision, alone: what is saved with a result to deliver it later
 * only if the decision of that moment is the same. Signed with the server key: it does not let
 * anyone's values be read. `null` without a policy.
 */
function decisionKey(key: Uint8Array, access: AccessDecision | null): string | null {
  if (access === null) return null;
  const stable = JSON.stringify({ access: accessKey(access) });
  return createHmac("sha256", key).update(`access/v1:${stable}`, "utf8").digest("hex");
}

/** What runs, already resolved (it is the same a long query saves). */
type Resolved = StoredTarget;

async function resolve(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  target: QueryRunTarget,
): Promise<Resolved> {
  // What the queue saved on being asked is run as is: the access decision is taken again with
  // whoever asked, the same as for the rest (`decideRunAccess`).
  if (target.kind === "stored") return target.stored;
  if (target.kind === "model") {
    const { place } = target;
    if (place.kind !== "connection") throw new AppError("internal", "It does not run on a source");
    return { connectionId: place.connectionId, text: "", parameters: [], dataset: null };
  }
  if (target.kind === "dataset") {
    const found = await resolveDataset(deps, actor, {
      workspaceId,
      datasetId: target.datasetId,
      source: target.source,
    });
    return {
      connectionId: found.connectionId,
      text: found.query,
      // The engine and the long query save the parameter as the engine reads it: without the range
      // column, which belongs to the definition (ADR 0176) and does not change what is run.
      parameters: found.definition.parameters.map(queryParameterOf),
      ...(hasCalculated(found.definition.columns) ? { columns: found.definition.columns } : {}),
      dataset: {
        id: found.datasetId,
        version: found.number,
        source: found.source,
        published:
          found.source === "published" && found.versionId !== null
            ? { versionId: found.versionId, columns: found.definition.columns }
            : null,
        ...(found.connectionId === null ? { references: found.definition.references } : {}),
      },
    };
  }
  const problems = checkQueryParameters(target.parameters);
  if (problems.length > 0) {
    throw new AppError("validation_failed", "The parameters are not valid", {
      details: { reason: "invalid_declarations", problems },
    });
  }
  return {
    connectionId: target.connectionId,
    text: target.text,
    parameters: target.parameters,
    dataset: null,
  };
}

/** The connection columns that lower the limits. */
interface ConnectionLimitsRow {
  queryMaxRows: number | null;
  queryTimeoutSeconds: number | null;
  queryMaxResultMb: number | null;
  queryMaxReadGb: number | null;
}

/** What a connection lowers of the installation limits. It never raises them. */
export function connectionLimits(row: ConnectionLimitsRow, background: boolean): LowerLimits {
  const lower = (value: number | null, unit: number) => (value === null ? undefined : value * unit);
  return {
    maxRows: row.queryMaxRows ?? undefined,
    // The connection time is that of queries waiting for an answer.
    timeoutMs: background ? undefined : lower(row.queryTimeoutSeconds, 1000),
    maxResultBytes: lower(row.queryMaxResultMb, 1024 * 1024),
    maxBytesRead: lower(row.queryMaxReadGb, 1024 * 1024 * 1024),
  };
}

/**
 * The limits of a run or an estimate: the installation ceiling, lowered by the connection and by
 * what the request asks.
 *
 * With a row filter involved (or if no row reaches the person: `rowsHeldBack`), what the request
 * lowers of the read bytes cap does not count. That cap is compared with what the source estimates
 * or reads before the filter: whoever lowers it at will asks "does it go past so much?" as many
 * times as they want, and thus recovers how much there is of what they do not see (ADR 0090,
 * revision). The other limits they do lower: they count what the person receives. What was asked is
 * validated all the same.
 */
function runLimits(
  deps: Pick<QueryRunDeps, "limits">,
  row: ConnectionLimitsRow,
  background: boolean,
  asked: LowerLimits | undefined,
  access: AccessDecision | null,
): QueryLimits {
  const connection = connectionLimits(row, background);
  const limits = narrowLimits(deps.limits, connection, asked);
  if (!rowsHeldBack(access)) return limits;
  return { ...limits, maxBytesRead: narrowLimits(deps.limits, connection).maxBytesRead };
}

/** The limits of several connections together: of each one, the lowest. */
function lowestLimits(rows: readonly ConnectionLimitsRow[]): ConnectionLimitsRow {
  const lowest = (name: keyof ConnectionLimitsRow): number | null =>
    rows.reduce<number | null>((found, { [name]: value }) => {
      if (value === null) return found;
      return found === null ? value : Math.min(found, value);
    }, null);
  return {
    queryMaxRows: lowest("queryMaxRows"),
    queryTimeoutSeconds: lowest("queryTimeoutSeconds"),
    queryMaxResultMb: lowest("queryMaxResultMb"),
    queryMaxReadGb: lowest("queryMaxReadGb"),
  };
}

/**
 * The warning threshold of a connection, in bytes; `null` if it does not ask to confirm (ADR 0090).
 */
function confirmReadBytesOf(row: { queryConfirmReadMb: number | null }): number | null {
  return row.queryConfirmReadMb === null ? null : row.queryConfirmReadMb * 1024 * 1024;
}

/**
 * Is it the rejection for lack of read confirmation (ADR 0090)? It is not a failure or a run:
 * nothing went out to the source other than the estimate.
 */
export function isReadConfirmationRequired(error: unknown): boolean {
  return isAppError(error) && error.details.reason === "read_confirmation_required";
}

/** Where the rows of a connection come from: from its source, or from the materialization store. */
type QuerySource =
  | { kind: "connector"; connector: AnyConnector; dialect: SqlDialect }
  | {
      kind: "store";
      store: MaterializationStore;
      dialect: SqlDialect;
      /**
       * With what the store is read: the slot of the connection, that of the workspace datasets, or
       * the copies a chained dataset reads.
       */
      owner: SessionOwner;
    };

/**
 * The source of a workspace connection, without opening it, and what the connection lowers of the
 * limits. A connection of the SQL family runs the query in its source. The rest (files, API) copied
 * their rows to the materialization store, and the query runs there, with the same engine, the same
 * limits and the same access decision.
 */
/**
 * What is known of the source of a dataset that reads from others before knowing which copies: it
 * is the store, without connection limits. With what it is opened `chainReading` says.
 */
function chainSourceOf(deps: QueryRunDeps, workspaceId: string) {
  const { store } = deps;
  if (store === undefined) {
    throw new AppError("validation_failed", "This installation has no store", {
      details: { reason: "not_a_query_source" },
    });
  }
  const querySource: QuerySource = {
    kind: "store",
    store,
    dialect: store.dialect,
    owner: savedPlaceOf(workspaceId),
  };
  const row = {
    queryMaxRows: null,
    queryTimeoutSeconds: null,
    queryMaxResultMb: null,
    queryMaxReadGb: null,
    queryMaxConcurrent: null,
    queryConfirmReadMb: null,
    // Closed while nothing else is said: what holds comes from the origin connections.
    agentOutput: "structure" as const,
    agentMinRows: AGENT_SUMMARY_INITIAL.minRows,
    agentExtremes: AGENT_SUMMARY_INITIAL.extremes,
  };
  return { querySource, dialect: store.dialect, row };
}

async function sourceOf(deps: QueryRunDeps, workspaceId: string, connectionId: string | null) {
  if (connectionId === null) return chainSourceOf(deps, workspaceId);
  if (!isUuid(connectionId)) throw new AppError("not_found", "Connection not found");
  const [row] = await deps.db
    .select({
      connectorId: connection.connectorId,
      queryMaxRows: connection.queryMaxRows,
      queryTimeoutSeconds: connection.queryTimeoutSeconds,
      queryMaxResultMb: connection.queryMaxResultMb,
      queryMaxReadGb: connection.queryMaxReadGb,
      queryMaxConcurrent: connection.queryMaxConcurrent,
      queryConfirmReadMb: connection.queryConfirmReadMb,
      agentOutput: connection.agentOutput,
      agentMinRows: connection.agentMinRows,
      agentExtremes: connection.agentExtremes,
    })
    .from(connection)
    .where(
      and(
        eq(connection.id, connectionId),
        eq(connection.workspaceId, workspaceId),
        // A connection being removed (ADR 0056) is no longer queried.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw new AppError("not_found", "Connection not found");
  const connector = deps.registry.get(row.connectorId);
  if (!connector) {
    throw new AppError("validation_failed", "The connector of this connection is not installed", {
      details: { reason: "unknown_connector" },
    });
  }
  const { manifest } = connector;
  let querySource: QuerySource;
  if (manifest.family === "sql") {
    querySource = { kind: "connector", connector, dialect: manifest.dialect };
  } else if (deps.store !== undefined) {
    // Every source that does not run queries (files, an API, whatever comes) copied its rows to the
    // store: the query runs there, without the engine knowing which family it is.
    querySource = {
      kind: "store",
      store: deps.store,
      dialect: deps.store.dialect,
      owner: { workspaceId, connectionId },
    };
  } else {
    throw new AppError("validation_failed", "This connection does not run queries", {
      details: { reason: "not_a_query_source" },
    });
  }
  return { querySource, dialect: querySource.dialect, row };
}

/**
 * Opens the source of a query. Opening counts towards its time: a connector that does not respond
 * on opening does not hold the request, and if it opens late it is closed without waiting. The
 * caller closes the session.
 */
async function openSource(
  deps: QueryRunDeps,
  source: QuerySource,
  target: { workspaceId: string; connectionId: string | null },
  time: { timeoutMs: number; signal: AbortSignal | undefined; elapsedMs?: number },
): Promise<{ session: ConnectorSession; capabilities: readonly Capability[] }> {
  if (source.kind === "connector") {
    const { connectionId } = target;
    if (connectionId === null) throw new AppError("internal", "A connector needs a connection");
    const opened = await withinTime(
      time.timeoutMs,
      time.signal,
      (signal) =>
        openConnectionSession(
          { ...deps, log: deps.logger },
          { workspaceId: target.workspaceId, connectionId, signal },
        ),
      (late) => {
        void closeWithin(late.session, CLOSE_GRACE_MS);
      },
      time.elapsedMs,
    );
    return { session: opened.session, capabilities: opened.connector.manifest.capabilities };
  }
  return openStore(source.store, source.owner, time);
}

/**
 * The store opens a session that only reads the tables of that slot (or the copies named to it, ADR 0275),
 * with its own database credential (ADR 0033 and 0064): not even with a query built on purpose does it reach
 * anything else, nor the tables of another file connection of the workspace.
 */
async function openStore(
  store: MaterializationStore,
  owner: SessionOwner,
  time: { timeoutMs: number; signal: AbortSignal | undefined; elapsedMs?: number },
): Promise<{ session: ConnectorSession; capabilities: readonly Capability[] }> {
  const session = await withinTime(
    time.timeoutMs,
    time.signal,
    (signal) => store.openSession(owner, { signal }),
    (late) => {
      void closeWithin(late, CLOSE_GRACE_MS);
    },
    time.elapsedMs,
  );
  return { session, capabilities: store.capabilities };
}

/** How a run ends, for the history. */
interface Outcome {
  result?: QueryResult;
  /** The result was saved in the store, without handing it to anyone: only its counts (ADR 0269). */
  copied?: StreamStats;
  /**
   * The result came out of the cache (or another request that was calculating it left it), not from
   * the source.
   */
  cached?: { ageSeconds: number; expiresAt: Date | null };
  /** What came out of the cache was expired (ADR 0111) and what happened with its refresh. */
  stale?: { refresh: RefreshState };
  error?: unknown;
  hash: string | null;
  /**
   * What was estimated reached the warning threshold and the query went on: confirmed or without
   * anyone to confirm.
   */
  readPassed?: ReadConfirmationPassed & { thresholdBytes: number };
}

/**
 * The error as it is saved: that of the source, or the app's code and reason.
 *
 * `governed` says there is an access policy involved. Then the original message of the source is
 * not saved: it may repeat a value of a row or of a column not everyone receives, and the history
 * and the log are read later by other people. The error class and the fixed message of the
 * connector stay, which bring no names or values of the source.
 */
function storedError(error: unknown, governed: boolean) {
  const whole = toSourceErrorData(error);
  const source =
    whole !== null && governed ? { errorClass: whole.errorClass, message: whole.message } : whole;
  if (!isAppError(error)) return { code: "internal", error: null, source };
  const reason = typeof error.details.reason === "string" ? error.details.reason : undefined;
  const limit = typeof error.details.limit === "string" ? error.details.limit : undefined;
  // Of a policy that does not fit the result, which columns are missing is saved: they are
  // configuration names, not data.
  const policy =
    reason === "access_policy_not_applicable"
      ? { problem: error.details.problem, columns: error.details.columns }
      : {};
  const app = reason === undefined && limit === undefined ? null : { reason, limit, ...policy };
  return { code: error.code, error: source ?? app, source };
}

/** An error without its message: its name and where it passed. */
function withoutMessage(error: unknown): { name: string; trace: string[] } {
  if (!(error instanceof Error)) return { name: typeof error, trace: [] };
  const trace = (error.stack ?? "").split("\n").filter((line) => /^\s+at\s/.test(line));
  return { name: error.name, trace: trace.map((line) => line.trim()) };
}

async function record(
  deps: QueryRunDeps,
  run: {
    id: string;
    actor: Actor;
    workspaceId: string;
    origin: QueryRunOrigin;
    resolved: Resolved | null;
    connectionId: string | null;
    durationMs: number;
    /** There is an access policy involved: the source message is not saved. */
    governed: boolean;
  },
  outcome: Outcome,
): Promise<void> {
  const { result, copied, error } = outcome;
  const cancelled = isAppError(error) && error.details.reason === "cancelled";
  const done = result !== undefined || copied !== undefined;
  const status = done ? "succeeded" : cancelled ? "cancelled" : "failed";
  const failure = done || cancelled ? null : storedError(error, run.governed);
  const row = {
    id: run.id,
    workspaceId: run.workspaceId,
    userId: run.actor.userId,
    origin: run.origin,
    connectionId: run.connectionId,
    datasetId: run.resolved?.dataset?.id ?? null,
    datasetVersion: run.resolved?.dataset?.version ?? null,
    paramsHash: outcome.hash,
    status,
    fromCache: outcome.cached !== undefined,
    durationMs: run.durationMs,
    rowCount: result?.stats.rows ?? copied?.rows ?? null,
    truncatedBy: result?.truncatedBy ?? null,
    resultBytes: result?.stats.resultBytes ?? null,
    // From the cache nothing was read from the source.
    bytesRead: outcome.cached ? null : (result?.stats.bytesRead ?? copied?.bytesRead ?? null),
    errorCode: failure?.code ?? null,
    errorClass: failure?.source?.errorClass ?? null,
    error: failure?.error ?? null,
    // Over the warning threshold and without confirmation: it only happens when there is nobody to
    // confirm.
    readUnconfirmed: outcome.readPassed?.outcome === "unattended",
  } as const;
  const line = {
    runId: run.id,
    workspaceId: run.workspaceId,
    connectionId: run.connectionId,
    datasetId: row.datasetId,
    origin: run.origin,
    status,
    durationMs: run.durationMs,
    rows: row.rowCount,
    truncatedBy: row.truncatedBy,
    bytesRead: row.bytesRead,
    fromCache: row.fromCache,
    ...(row.readUnconfirmed ? { readUnconfirmed: true } : {}),
  };
  if (failure) {
    deps.logger.warn("query.run.failed", {
      ...line,
      errorCode: failure.code,
      ...(failure.source ? { sourceError: failure.source } : { detail: failure.error }),
      // An error that is not the app's is an internal failure. With a policy involved it is noted
      // what it was and where, without its message, which could repeat a value.
      ...(isAppError(error) ? {} : { error: run.governed ? withoutMessage(error) : error }),
    });
  } else {
    deps.logger.info("query.run", line);
  }
  try {
    await deps.db.insert(queryRun).values(row);
  } catch (insertError) {
    // That the history fails does not take the result away from whoever asked; it stays in the log.
    deps.logger.error("query.run.record_failed", { runId: run.id, error: insertError });
  }
}

/**
 * A query ran over the warning threshold of its connection without anyone confirming it, because
 * there was nobody (prewarming, or the refresh of what expired): besides the mark in the history,
 * it stays in the audit, in the name of whoever turned on prewarming or of whoever received the
 * expired. That the audit fails does not take the result away from anyone; it stays in the log.
 */
async function noteUnconfirmedRead(
  deps: QueryRunDeps,
  run: {
    id: string;
    actor: Actor;
    workspaceId: string;
    origin: QueryRunOrigin;
    resolved: Resolved | null;
    connectionId: string | null;
    /**
     * The published page whose publication acted as confirmation (ADR 0183), if it was through it.
     */
    pageId: string | null;
  },
  passed: ReadConfirmationPassed & { thresholdBytes: number },
): Promise<void> {
  const datasetId = run.resolved?.dataset?.id ?? null;
  try {
    await recordAudit(deps.db, {
      workspaceId: run.workspaceId,
      actorId: run.actor.userId,
      action: "query_run.read_unconfirmed",
      entityType: datasetId === null ? "connection" : "dataset",
      entityId: datasetId ?? run.connectionId,
      after: {
        runId: run.id,
        origin: run.origin,
        connectionId: run.connectionId,
        confirmReadBytes: passed.thresholdBytes,
        estimatedBytesRead: passed.estimatedBytesRead,
        ...(run.pageId === null ? {} : { pageId: run.pageId }),
      },
    });
  } catch (error) {
    deps.logger.error("query.run.audit_failed", { runId: run.id, error });
  }
}

/**
 * Compares the columns of the published version that just ran with those it saved, and keeps the
 * schema change notice up to date. That it fails does not take the result away from whoever asked.
 *
 * A hidden column (ADR 0032) does not reach anyone who reads the dataset, so the result does not
 * bring it even though the source keeps delivering it: it is not compared. Without this, each run
 * of a dataset with a hidden column left the notice that the source had removed it. If it really
 * disappears from the source, the policy stops fitting and the run fails before getting here. The
 * hidden columns are passed apart, without removing them from what the version saved: if all are
 * hidden, whatever arrives is new all the same.
 */
async function noteResultSchema(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  resolved: Resolved | null,
  access: AccessDecision | null,
  result: Pick<QueryResult, "columns">,
): Promise<void> {
  const dataset = resolved?.dataset;
  const published = dataset?.published;
  if (!dataset || !published || dataset.version === null) return;
  const queried = queriedColumns(published.columns);
  const calculated = new Set(
    published.columns.flatMap(({ name, formula }) => (formula === undefined ? [] : [name])),
  );
  try {
    await observeResultSchema(deps, actor, {
      workspaceId,
      datasetId: dataset.id,
      // The whole version: what is hidden is decided by `observeResultSchema`, and a baseline left
      // empty by hiding is not a version without saved columns. Without what the app calculates over them (ADR
      // 0520): it is not the source who brings it.
      version: { id: published.versionId, number: dataset.version, columns: queried },
      hidden: access?.hidden ?? [],
      measured: result.columns
        .filter((column) => !calculated.has(column.name))
        .map((column) => ({ name: column.name, type: column.type })),
    });
  } catch (error) {
    deps.logger.error("dataset.schema_check_failed", { datasetId: dataset.id, error });
  }
}

/**
 * The error for whoever asked: the same, with the number of the run. A source error also carries
 * the original message if whoever asks can see it (`canSeeSource`). The columns a policy that does
 * not fit the result names go only to that same person: the rest get the reason, without names.
 *
 * With a policy involved (`governed`) the error that comes out does not carry the original inside:
 * whoever receives and notes it (the route notes whole what is not an app error, and a new surface
 * may note the cause) cannot unintentionally write a value the source message or that of an
 * internal failure repeat. An internal failure comes out as an internal error without text of its
 * own, with the number of the run, which joins it with its log line.
 *
 * If the source did not understand the query and some of its parameters travelled with its type
 * written in the placeholder (`typed`), the error says so (`typedParameters`), with the name of
 * each parameter and the type it travelled with, never its value: a query that compared a number
 * with a text column, or used it where the source asks for an integer, stops running, and the
 * person has to know what to declare. It goes to whoever can see the source message, which is
 * whoever edits the query.
 */
function answerError(
  error: unknown,
  runId: string | null,
  canSeeSource: boolean,
  governed: boolean,
  typed: readonly TypedParameter[] = [],
): unknown {
  if (!isAppError(error) || error.status >= 500) {
    return governed
      ? new AppError("internal", "The query failed", {
          details: runId === null ? {} : { runId },
        })
      : error;
  }
  const source = canSeeSource && sourceErrorClass(error) !== null ? toSourceErrorData(error) : null;
  let details = error.details;
  if (details.reason === "access_policy_not_applicable" && !canSeeSource) {
    const { columns: _names, ...unnamed } = details;
    details = unnamed;
  }
  // The query over the store names a table its connection does not have: each file connection has
  // its own tables (ADR 0064), and a dataset that joined tables of two stopped being able to run.
  // The reason does not name the table: whoever can see the source message knows it.
  const missingTable = isStoreMissingTable(error);
  if (missingTable) details = { ...details, reason: "table_not_in_connection" };
  // The type notice goes when the source did not understand the query and it is not known why. With
  // a missing table it is already known: it is not the types.
  const withTypes = source?.errorClass === "syntax" && typed.length > 0 && !missingTable;
  return new AppError(error.code, error.message, {
    details: {
      ...details,
      ...(runId === null ? {} : { runId }),
      ...(source ? { sourceError: source } : {}),
      ...(withTypes ? { typedParameters: typed } : {}),
    },
    ...(governed ? {} : { cause: error }),
  });
}

/** Whether the source message of a failed run can go to whoever asked for it (`answerError`). */
async function seesSourceMessage(
  deps: QueryRunDeps,
  current: Actor,
  workspaceId: string,
  resource: ResourceFor<"query.edit">,
  { target, origin }: Pick<QueryRunRequest, "target" | "origin">,
  { access = null, connectionId = null, governed = false }: Progress,
): Promise<boolean> {
  if (!can(current, "query.edit", resource)) return false;
  // What belongs to a model carries the access inside the statement: with a policy, it counts as if
  // it brought it outside.
  if (access === null && !(governed && target.kind === "model")) return true;
  if (connectionId === null) return true;
  // If it cannot be known, it is not shown.
  const seen = { workspaceId, connectionId };
  return hasFullConnectionAccess(deps.db, current, seen, readerOf(origin)).catch(() => false);
}

/** What is known of a run even if it fails halfway through steps 1 to 4, for the history. */
interface Progress {
  resolved?: Resolved;
  /** The connection, once it is known to be of the workspace. `null`: it reads from copies. */
  connectionId?: string | null;
  /** The access decision, once taken. `null`: the query runs without a policy. */
  access?: AccessDecision | null;
  /**
   * Whether there is a policy involved: that of the dataset that runs or, in free SQL, some of its
   * connection. It is known before touching the source, so no error that comes from it is saved
   * without having decided it.
   */
  governed?: boolean;
  /**
   * The parameters that travel to the source with the declared type written in the placeholder (ADR
   * 0066). If the source rejects the query, whoever writes it is told.
   */
  typed?: readonly TypedParameter[];
}

/** What steps 1 to 4 leave. */
export interface Prepared {
  resolved: Resolved;
  row: ConnectionLimitsRow & {
    queryMaxConcurrent: number | null;
    /** From how many estimated megabytes the editor asks to confirm (ADR 0090). */
    queryConfirmReadMb: number | null;
    /**
     * What an agent receives from this connection. `null`: what the installation sets (ADR 0271).
     */
    agentOutput: AgentOutputLevel | null;
    /** What counts as a summarized figure, when it only receives those. */
    agentMinRows: number;
    agentExtremes: AgentExtremes;
  };
  querySource: QuerySource;
  prepared: PreparedQuery;
  /** What its calculated columns are worked out with: `prepared` does not bring them. */
  calculation: Calculation | null;
  /** The access decision of whoever asks. `null`: the query runs without a policy. */
  access: AccessDecision | null;
  governed: boolean;
  /** With what decision it runs, for whoever saves the result. */
  stamp: AccessStamp;
  /** The fingerprint of the values, the context and the access. */
  hash: string;
  /** The saved copy that is read instead of the source. `null`: it is queried live. */
  copy: SavedCopy | null;
  /** The copies a chained dataset being run now reads; empty in the others. */
  sources: readonly ChainSource[];
  /**
   * The fingerprint of those copies as they were chosen (`ChainReading.stamp`); `null` in the
   * others.
   */
  sourcesStamp: string | null;
}

/**
 * Data access (ADR 0032), inside step 3. It decides by what was already resolved, whether it comes
 * from a request or from what the queue saved, so it holds the same for both paths:
 *
 * - The published version of a dataset runs with its policy, for whoever asks.
 * - Everything else is free SQL (a loose query, a draft): the engine cannot filter a text it does
 *   not know, so it does not run it for whoever does not see everything there is in the connection.
 */
async function decideRunAccess(
  deps: QueryRunDeps,
  current: Actor,
  workspaceId: string,
  resolved: Resolved,
  statement: { governed: boolean; connectionId: string } | null,
  reader: DataReader,
): Promise<{ access: AccessDecision | null; governed: boolean; stamp: AccessStamp }> {
  if (statement !== null) {
    // The access already goes inside the statement: it is not applied again here.
    return {
      access: null,
      governed: statement.governed,
      stamp: { kind: "connection", connectionId: statement.connectionId },
    };
  }
  const target = resolved.dataset;
  // A dataset that reads from others demands seeing whole all its origins, on reading and not only
  // on refreshing (ADR 0275). Over its result its own policy is also applied, if it is what is
  // published; its draft is not free SQL over a connection: it only reaches what is seen whole.
  const chain =
    resolved.connectionId === null
      ? await assertSeesSources(deps.db, current, workspaceId, target?.references ?? [], reader)
      : null;
  if (target !== null && target.source === "published") {
    const columns = resolved.columns ?? [];
    const access = await datasetAccessDecision(
      deps.db,
      current,
      { workspaceId, datasetId: target.id, columns },
      reader,
    );
    // Here and not only in the gate: what the source groups does not pass through it.
    if (access !== null) assertConfirmedColumns(access);
    // The policy goes with the dataset. What the queue saved does not look for it again: if it was
    // deleted, the decision would come out empty and the query would run without a filter. It is
    // looked at after deciding: if the dataset is still there, the decision was taken with its
    // policy.
    const [still] = await deps.db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.id, target.id), eq(dataset.workspaceId, workspaceId)));
    if (!still) throw new AppError("not_found", "Dataset not found");
    return {
      access,
      governed: access !== null || chain?.governed === true,
      stamp: {
        kind: "dataset",
        datasetId: target.id,
        key: decisionKey(deps.fingerprintKey, access),
      },
    };
  }
  const { connectionId } = resolved;
  if (connectionId === null) {
    if (target === null) throw new AppError("internal", "A query needs a connection");
    return {
      access: null,
      governed: chain?.governed === true,
      stamp: { kind: "dataset", datasetId: target.id, key: null },
    };
  }
  const found = await assertFullConnectionAccess(
    deps.db,
    current,
    { workspaceId, connectionId },
    reader,
  );
  return {
    access: null,
    governed: found.governed,
    stamp: { kind: "connection", connectionId },
  };
}

/** Who is going to read what is run. */
const readerOf = (origin: QueryRunOrigin): DataReader => (origin === "agent" ? "agent" : "person");

/** What a connection chose for agents, with the installation level if it did not choose. */
export const agentPolicyOf = (
  deps: Pick<QueryRunDeps, "agentOutput">,
  row: Pick<Prepared["row"], "agentOutput" | "agentMinRows" | "agentExtremes">,
): AgentOutputPolicy => ({
  level: row.agentOutput ?? deps.agentOutput ?? "structure",
  minRows: row.agentMinRows,
  extremes: row.agentExtremes,
});

/**
 * The output level towards agents (ADR 0271). It is looked at on the connection this same run
 * resolved, not on one read before: moving the dataset to another connection in between does not
 * get around it. The refresh of what expired delivers nothing to anyone.
 */
function assertAgentOutput(
  deps: Pick<QueryRunDeps, "agentOutput">,
  row: Parameters<typeof agentPolicyOf>[1],
  request: Pick<QueryRunRequest, "origin" | "agentAnswer" | "cache">,
): void {
  if (request.origin !== "agent" || request.cache === "refresh") return;
  const policy = agentPolicyOf(deps, row);
  const answer = request.agentAnswer ?? { kind: "rows" };
  if (agentOutputCovers(policy, answer)) return;
  // With promised figures and a level that gives them, what does not suffice is the rule: it was
  // changed after the caller read it.
  const changed = policy.level === "aggregates" && answer.kind === "aggregates";
  throw new AppError("forbidden", "This connection does not give agents that kind of data", {
    details: {
      reason: changed ? "agent_output_changed" : "agent_output_restricted",
      level: policy.level,
      answer: answer.kind,
    },
  });
}

/**
 * An already built statement, with the shape of a prepared query: without variables or parameters. Its
 * text and its values are all that tells it apart, so its fingerprint carries both whole.
 */
function statementAsPrepared(statement: CompiledQuery, dialect: SqlDialect): PreparedQuery {
  return {
    template: parseTemplate("", dialect),
    values: new Map(),
    sql: statement.sql,
    params: statement.params,
    ...(statement.whole === true ? { whole: true } : {}),
    normalized: [statement.sql, statement.params.map(({ type, value }) => [type, value])],
    context: {},
    skeleton: statement.sql,
    applied: new Set(),
  };
}

/**
 * Steps 1 to 4: resolve, validate parameters, the read-only filter, data access and the
 * fingerprint. It neither runs nor notes anything. The run uses it (also the queue's), and whoever
 * asks for a long query so that its errors come out on asking and not when the queue gets to it.
 */
async function prepareRun(
  deps: QueryRunDeps,
  current: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "target" | "params" | "requireParameters"> & {
    origin: QueryRunOrigin;
  },
  progress: Progress = {},
  saved: SavedChoice = ANY_COPY,
): Promise<Prepared> {
  const resolved = await resolve(deps, current, workspaceId, request.target);
  progress.resolved = resolved;
  const source = await sourceOf(deps, workspaceId, resolved.connectionId);
  const { querySource, dialect } = source;
  // A dataset that reads from others gives an agent what all the connections it comes from give.
  const chained =
    resolved.connectionId === null && request.origin === "agent"
      ? await chainAgentPolicy(
          deps.db,
          workspaceId,
          resolved.dataset?.references ?? [],
          deps.agentOutput ?? "structure",
        )
      : null;
  const row =
    chained === null
      ? source.row
      : {
          ...source.row,
          agentOutput: chained.level,
          agentMinRows: chained.minRows,
          agentExtremes: chained.extremes,
        };
  progress.connectionId = resolved.connectionId;
  const { access, governed, stamp } = await decideRunAccess(
    deps,
    current,
    workspaceId,
    resolved,
    request.target.kind === "model" && resolved.connectionId !== null
      ? { governed: request.target.governed, connectionId: resolved.connectionId }
      : null,
    readerOf(request.origin),
  );
  progress.access = access;
  progress.governed = governed;
  const literal = querySource.kind === "connector" ? querySource.connector.literal : undefined;
  const { target } = request;
  let prepared: PreparedQuery;
  // What a statement of a model reads already brings them.
  let calculation: Calculation | null = null;
  if (target.kind === "model") {
    prepared = statementAsPrepared(target.statement, dialect);
  } else {
    const context = await queryContextOf(deps, current, workspaceId);
    calculation = calculationIn(context, resolved.columns ?? []);
    prepared = prepareQuery({
      text: resolved.text,
      declarations: resolved.parameters,
      input: request.params,
      context,
      dialect,
      literal: literal === undefined ? undefined : (param) => literal(param),
    });
  }
  const missing = (request.requireParameters ?? []).filter((name) => !prepared.applied.has(name));
  if (missing.length > 0) {
    // Before the cache key: what was saved of this query did not apply that value either.
    throw new AppError("validation_failed", "A parameter does not reach the query", {
      details: { reason: "parameter_not_applied", parameters: missing },
    });
  }
  assertReadOnly(prepared.skeleton, dialect);
  // The saved copy, if the dataset has one that holds for this version (ADR 0269). It goes after
  // checking the dataset query and deciding access: what is rejected live is rejected all the same,
  // and the decision is applied all the same over the rows of the copy.
  const chosen =
    saved.mode === "live"
      ? null
      : await savedCopyOf(deps, current, workspaceId, resolved, prepared, saved.avoid);
  if (chosen !== null) {
    const { store, copy } = chosen;
    const reading = statementAsPrepared(copyStatement(copy, store.dialect), store.dialect);
    return {
      resolved,
      row,
      querySource: {
        kind: "store",
        store,
        dialect: store.dialect,
        owner: savedPlaceOf(workspaceId),
      },
      prepared: reading,
      calculation,
      access,
      governed,
      stamp,
      hash: queryFingerprint(deps.fingerprintKey, reading, access, calculation),
      copy,
      sources: [],
      sourcesStamp: null,
    };
  }
  let sources: readonly ChainSource[] = [];
  let sourcesStamp: string | null = null;
  let from: QuerySource = querySource;
  if (resolved.connectionId === null && querySource.kind === "store") {
    // It is read from the copies of its origins, with a credential that only reaches what is let
    // see of them (ADR 0275). The query goes wrapped: each origin is a table with its name.
    const datasetId = resolved.dataset?.id;
    if (datasetId === undefined) throw new AppError("internal", "A query needs a connection");
    const reading = await chainReading(
      deps,
      deps.db,
      current,
      { workspaceId, datasetId },
      resolved.dataset?.references ?? [],
      saved.avoid,
      readerOf(request.origin),
    );
    sources = reading.sources;
    sourcesStamp = reading.stamp;
    from = { ...querySource, owner: reading.owner };
    const own = { sql: withoutSeparator(prepared.sql, dialect), params: prepared.params };
    prepared = { ...prepared, ...chainStatement(own, sources, dialect) };
  }
  progress.typed = typedParameters(prepared, resolved.parameters, dialect);
  const hash = queryFingerprint(
    deps.fingerprintKey,
    prepared,
    target.kind === "model" ? target.access : access,
    calculation,
  );
  return {
    resolved,
    row,
    querySource: from,
    prepared,
    calculation,
    access,
    governed,
    stamp,
    hash,
    copy: null,
    sources,
    sourcesStamp,
  };
}

/**
 * From when the data are, if they come from copies: the dataset copy or, in a chained one that runs
 * now, those of its origins (the oldest, and late if any of them is).
 */
function savedNote(
  copy: SavedCopy | null,
  sources: readonly ChainSource[],
  now: Date,
): { readAt: Date; expectedSeconds: number | null; late: boolean } | null {
  if (copy !== null) {
    return { readAt: copy.readAt, expectedSeconds: copy.expectedSeconds, late: isLate(copy, now) };
  }
  const [first, ...rest] = sources.map((source) => source.copy);
  if (first === undefined) return null;
  const oldest = rest.reduce((found, next) => (next.readAt < found.readAt ? next : found), first);
  return {
    readAt: oldest.readAt,
    expectedSeconds: oldest.expectedSeconds,
    late: [first, ...rest].some((each) => isLate(each, now)),
  };
}

/**
 * The origin copies that are no longer there, if that explains the failure: a refresh put another
 * between choosing and reading them.
 */
async function goneCopies(
  db: Database,
  sources: readonly ChainSource[],
  error: unknown,
): Promise<string[]> {
  if (sources.length === 0) return [];
  const table =
    isAppError(error) && error.details.reason === "saved_copy_gone" ? error.details.table : null;
  if (table !== null) {
    return sources.flatMap(({ copy }) => (copyTableOf(copy.id) === table ? [copy.id] : []));
  }
  if (!isStoreMissingTable(error)) return [];
  const ids = sources.map((source) => source.copy.id);
  const current = await db
    .select({ id: datasetCopy.id })
    .from(datasetCopy)
    .where(and(inArray(datasetCopy.id, ids), isNull(datasetCopy.retiredAt)));
  const still = new Set(current.map((row) => row.id));
  return ids.filter((id) => !still.has(id));
}

/**
 * The copy that is read instead of the source, or `null` if the dataset is queried live. Only the
 * published version has copies. If it is in saved mode, there is no copy that holds and its owner
 * asked not to go to the source, it fails: whoever looks has to know a refresh is missing.
 */
async function savedCopyOf(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  resolved: Resolved,
  prepared: PreparedQuery,
  avoid: ReadonlySet<string>,
): Promise<{ store: MaterializationStore; copy: SavedCopy } | null> {
  const target = resolved.dataset;
  if (target === null || target.source !== "published" || target.published === null) return null;
  const state = await savedStateOf(
    deps.db,
    {
      workspaceId,
      datasetId: target.id,
      connectionId: resolved.connectionId,
      versionId: target.published.versionId,
      context: prepared.context,
      connectionStamp: () => {
        const { connectionId } = resolved;
        return connectionId === null
          ? chainStamp(
              deps,
              deps.db,
              actor,
              workspaceId,
              target.references ?? [],
              new Set([target.id]),
            )
          : currentConnectionStamp(deps.db, { workspaceId, connectionId });
      },
    },
    avoid,
  );
  if (state.kind === "live") return null;
  if (state.kind === "copy" && deps.store !== undefined) {
    return { store: deps.store, copy: state.copy };
  }
  if (state.kind === "none" && state.unavailable) {
    throw new AppError("conflict", "The saved copy of this dataset is not up to date", {
      details: { reason: "saved_copy_missing" },
    });
  }
  return null;
}

/** The published version of the page declares the model (ADR 0246). */
export async function pagePublishesModel(
  db: Database,
  workspaceId: string,
  pageId: string,
  modelId: string,
): Promise<boolean> {
  if (!isUuid(pageId) || !isUuid(modelId)) return false;
  const [found] = await db
    .select({ id: page.id })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
    .where(
      and(
        eq(page.id, pageId),
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        versionDeclaresModel(modelId),
      ),
    )
    .limit(1);
  return found !== undefined;
}

/**
 * Whether the published version of the page, in that workspace, uses the dataset: it declares it, or
 * it names a comparison rule that reads it as its calendar (ADR 0312). It is the same reading as
 * «dónde se usa un dataset» (`pageDatasetUsages`, `pages.ts`), only over the published one: a draft
 * gives nobody the data of a dataset. The rule is looked at as it is today, which is how it compares.
 */
async function pagePublishesDataset(
  db: Database,
  workspaceId: string,
  pageId: string,
  datasetId: string,
): Promise<boolean> {
  if (!isUuid(pageId) || !isUuid(datasetId)) return false;
  const published = async (uses: SQL): Promise<boolean> => {
    const [found] = await db
      .select({ id: page.id })
      .from(page)
      .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
      .where(
        and(eq(page.id, pageId), eq(page.workspaceId, workspaceId), isNull(page.deletedAt), uses),
      )
      .limit(1);
    return found !== undefined;
  };
  const declares = sql`${pageVersion.datasetIds} @> array[${datasetId.toLowerCase()}]::uuid[]`;
  if (await published(declares)) return true;
  const rules = await calendarRuleNames(db, workspaceId, datasetId);
  return rules.length > 0 && published(versionNamesRule(rules.map(({ name }) => name)));
}

/**
 * The published dataset what runs points to, if it is that: a dataset through its published version,
 * or what the queue saved of one (the refresh of what expired asked for by whoever only sees, ADR
 * 0183).
 */
function publishedDatasetOf(target: QueryRunTarget): string | undefined {
  if (target.kind === "dataset")
    return target.source === "published" ? target.datasetId : undefined;
  if (target.kind === "stored" && target.stored.dataset?.source === "published") {
    return target.stored.dataset.id;
  }
  return undefined;
}

/**
 * Who is asking today and whether they can run. It goes before everything else (step 3). With
 * `query.edit` on the query, with `query.use` for what is published (ADR 0393), or (ADR 0183) with
 * `page.view` on the published page that declares the dataset, and only for its published version.
 *
 * `viaPage` says that the published version of the named page declares that dataset and that
 * whoever asks can see it. It also holds for whoever has `query.edit`: what runs is what the page
 * published, and the publication is the read confirmation of whoever published it (ADR 0183, point
 * 11). With a page that does not declare it, `viaPage` is false and opens nothing.
 */
async function authorize(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  target: QueryRunTarget,
  via?: QueryRunRequest["page"],
): Promise<{ current: Actor; resource: ResourceFor<"query.edit">; viaPage: boolean }> {
  const datasetId =
    target.kind === "dataset"
      ? target.datasetId
      : target.kind === "stored"
        ? target.stored.dataset?.id
        : undefined;
  const resource = {
    type: "query" as const,
    workspaceId,
    ...(datasetId === undefined ? {} : { id: datasetId }),
  };
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  const published = publishedDatasetOf(target);
  const viaPage =
    via !== undefined &&
    current !== null &&
    can(current, "page.view", { type: "page", workspaceId, id: via.pageId }) &&
    (target.kind === "model"
      ? await pagePublishesModel(deps.db, workspaceId, via.pageId, target.modelId)
      : published !== undefined &&
        (await pagePublishesDataset(deps.db, workspaceId, via.pageId, published)));
  if (viaPage && current !== null) return { current, resource, viaPage };
  // A statement of a model is written by the engine, and `askDataModel` already asked for
  // `query.edit` if it comes from a draft. A query of one's own and a draft are of whoever writes.
  const needed = published !== undefined || target.kind === "model" ? "query.use" : "query.edit";
  assertCan(current, needed, resource);
  if (current === null) throw new AppError("forbidden", `Not allowed: ${needed}`);
  return { current, resource, viaPage: false };
}

/**
 * Asks for a long query: it checks the same as a run (permission, data access, parameters, read
 * only) and returns what was already resolved, to save it and have the queue run it as checked. As
 * through the direct path, a rejected attempt at free SQL stays in the history (ADR 0032).
 */
export async function checkRunRequest(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "target" | "params" | "origin" | "page">,
): Promise<{ stored: StoredTarget & { connectionId: string } }> {
  if (request.target.kind === "model") {
    // What belongs to a model is answered at once: its statement already carries the access of
    // whoever asks and is not saved to run later.
    throw new AppError("internal", "A model statement cannot be queued");
  }
  const started = performance.now();
  const { current } = await authorize(deps, actor, workspaceId, request.target, request.page);
  const progress: Progress = {};
  try {
    const { resolved } = await prepareRun(deps, current, workspaceId, request, progress);
    if (resolved.connectionId === null) {
      // It reads from copies with the credential of this moment: it is not saved to run later.
      throw new AppError("validation_failed", "This dataset cannot run as a long query", {
        details: { reason: "chain_long_query" },
      });
    }
    return { stored: { ...resolved, connectionId: resolved.connectionId } };
  } catch (error) {
    if (isAppError(error) && error.details.reason === "data_access_restricted") {
      await record(
        deps,
        {
          id: uuidv7(),
          actor: current,
          workspaceId,
          origin: request.origin,
          resolved: progress.resolved ?? null,
          connectionId: progress.connectionId ?? null,
          durationMs: Math.max(0, Math.round(performance.now() - started)),
          governed: progress.governed ?? false,
        },
        { error, hash: null },
      );
    }
    throw error;
  }
}

/** Runs a query with the permissions of whoever asks and leaves its trace in the history. */
export async function runQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
): Promise<QueryRunResponse> {
  const { target } = request;
  if (
    request.reviewDates &&
    target.kind === "dataset" &&
    ((request.origin === "editor" && target.source === "draft") ||
      (request.origin === "agent" && request.agentAnswer?.kind === "rows"))
  ) {
    // Both reads enter here with the same actor, dataset and agent policy. Only the preview
    // can use an accepted read estimate. The summary must pass the access checks again.
    return runWithDateReview(deps, actor, workspaceId, request, (read) =>
      runSingle(deps, actor, workspaceId, {
        ...read,
        target,
        origin: request.origin,
        agentAnswer: request.agentAnswer,
      }),
    );
  }
  return runSingle(deps, actor, workspaceId, request);
}

async function runSingle(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
): Promise<QueryRunResponse> {
  const started = performance.now();
  const { target } = request;
  if (target.kind === "model" && target.place.kind === "copies") {
    return runOnCopies(deps, actor, workspaceId, request, target, target.place.copies, started);
  }
  // The saved copies that were looked for and were no longer there (ADR 0269). Each turn adds one
  // and does not choose it again: it ends with the copy of now or, if there is no other, as a
  // dataset without a copy.
  const gone = new Set<string>();
  for (;;) {
    try {
      return await runOnce(deps, actor, workspaceId, request, {
        // The one that already launched its job in the source collects that job.
        mode: request.driver !== undefined && request.cache === "off" ? "live" : "copy",
        avoid: gone,
        started,
      });
    } catch (error) {
      if (!(error instanceof SavedCopyGone)) throw error;
      for (const copyId of error.copyIds) gone.add(copyId);
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: error.copyIds });
    }
  }
}

type ExecuteOptions = Parameters<typeof executeQuery>[0];

/** What the engine runs in an already open session, and with what access. */
interface Execution {
  query: ExecuteOptions["query"];
  access: AccessDecision | null;
  /**
   * Who applies the policy: the engine, row by row, or the statement itself, which already carries
   * it inside (the grouped and the model's). The decision always goes: the engine needs it to know
   * what it can count of what it read.
   */
  policy: "engine" | "statement";
}

/**
 * The only place where the engine runs (ADR 0032, "A single door"), whether it goes to the
 * source, to a saved copy or to the copies of a model.
 */
function execute(
  source: DrivenSession & { elapsedMs?: number },
  { query, access, policy }: Execution,
  options: Pick<ExecuteOptions, "prefilter" | "calculate" | "readConfirmation" | "signal">,
): Promise<QueryResult> {
  return executeQuery({
    ...options,
    session: source.session,
    capabilities: source.capabilities,
    limits: source.limits,
    elapsedMs: source.elapsedMs,
    query,
    access: policy === "engine" ? access : null,
    appliedAccess: policy === "statement" ? access : null,
  });
}

/**
 * Runs a model statement over the saved copies of its datasets (ADR 0272). It touches no source: it
 * does not occupy a slot of its connections or ask about the warning threshold, and it can be read
 * even if one is full or down. The rest is the same as in the source: whoever asks has to be able
 * to run, the limits of the connections the copies came from hold (of each one, the lowest) and it
 * stays in the history.
 */
async function runOnCopies(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "page" | "runId" | "limits" | "signal" | "origin" | "agentAnswer">,
  target: Extract<QueryRunTarget, { kind: "model" }>,
  copies: readonly { id: string; connectionId: string }[],
  started: number,
): Promise<QueryRunResponse> {
  const { current, resource } = await authorize(deps, actor, workspaceId, target, request.page);
  const { statement, access, governed } = target;
  const { signal } = request;
  const runId = request.runId ?? uuidv7();
  const connectionIds = [...new Set(copies.map((copy) => copy.connectionId))];
  const outcome: Outcome = { hash: null };
  try {
    const { store } = deps;
    if (store === undefined) throw new AppError("internal", "There is no store to read copies");
    // A connection being removed is not queried through its copy either.
    const sources = await Promise.all(
      connectionIds.map((connectionId) => sourceOf(deps, workspaceId, connectionId)),
    );
    const prepared = statementAsPrepared(statement, store.dialect);
    assertReadOnly(prepared.skeleton, store.dialect);
    outcome.hash = queryFingerprint(deps.fingerprintKey, prepared, access);
    // What an agent receives is decided by each connection a copy came from (ADR 0271): one that
    // does not give it is enough for the statement, which joins them, not to run.
    const { origin, agentAnswer } = request;
    for (const { row } of sources) assertAgentOutput(deps, row, { origin, agentAnswer });
    const lowest = lowestLimits(sources.map((one) => one.row));
    const limits = runLimits(deps, lowest, false, request.limits, access);
    const begun = performance.now();
    const { session, capabilities } = await openStore(store, savedPlaceOf(workspaceId), {
      timeoutMs: limits.timeoutMs,
      signal,
    });
    try {
      outcome.result = await execute(
        { session, capabilities, limits, elapsedMs: performance.now() - begun },
        { query: statement, access, policy: "statement" },
        { signal },
      );
    } finally {
      await closeWithin(session, CLOSE_GRACE_MS);
    }
  } catch (error) {
    // Without copies to name, whoever repeats the question would have nothing left to change.
    if (copies.length > 0 && isStoreMissingTable(error)) {
      throw new SavedCopyGone(copies.map((copy) => copy.id));
    }
    outcome.error = error;
  }
  const durationMs = Math.max(0, Math.round(performance.now() - started));
  const [connectionId = null, ...others] = connectionIds;
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: request.origin,
      resolved: null,
      // The history row names a single connection: if the copies are from several, none.
      connectionId: others.length === 0 ? connectionId : null,
      durationMs,
      governed,
    },
    outcome,
  );
  const { result } = outcome;
  if (result === undefined) {
    const seesWhole = (id: string) =>
      hasFullConnectionAccess(
        deps.db,
        current,
        { workspaceId, connectionId: id },
        readerOf(request.origin),
      ).catch(() => false);
    // As in the source: with a policy involved, the message goes only to whoever sees everything
    // there is in the connections of all the copies.
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (!governed || (await Promise.all(connectionIds.map(seesWhole))).every(Boolean));
    throw answerError(outcome.error, runId, canSeeSource, governed);
  }
  return {
    runId,
    columns: result.columns.map(({ name, type }) => ({ name, type })),
    rows: result.rows,
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    origin: "source",
    ageSeconds: null,
    expiresAt: null,
    durationMs,
    stale: false,
    refresh: null,
    // From when each copy is, whoever asked the model knows.
    saved: null,
  };
}

/**
 * What a run reads that can be kept, or `null`: the published version of a dataset, or the statement
 * of a model, which only goes over published versions. A draft and free SQL are always asked.
 */
function keptReadingOf(target: QueryRunTarget, { dataset }: Resolved): CachedReading | null {
  if (target.kind === "model") {
    const { place } = target;
    return place.kind === "connection" ? { kind: "model", ids: [...place.datasets].sort() } : null;
  }
  if (dataset === null || dataset.source !== "published" || dataset.version === null) return null;
  return { kind: "dataset", id: dataset.id, version: dataset.version };
}

/**
 * How a run goes through the cache (ADR 0041), or `null` if it does not: what can be kept, with a
 * policy that saves.
 */
async function cachePlanOf(
  deps: QueryRunDeps,
  workspaceId: string,
  target: QueryRunTarget,
  { resolved, querySource, copy }: Pick<Prepared, "resolved" | "querySource" | "copy">,
  run: { fingerprint: string; limits: QueryLimits; staleAllowed: boolean },
): Promise<CachePlan | null> {
  const { connectionId } = resolved;
  const of = keptReadingOf(target, resolved);
  // A chained dataset does not save in the cache: what it reads changes with each copy of its
  // origins.
  if (connectionId === null || of === null) return null;
  return planCache(deps, workspaceId, {
    ...run,
    of,
    connectionId,
    // The source that launches jobs and runs in serverless does not save what the queue refreshes
    // (ADR 0041): the expired is not delivered there. Nor that of a saved copy: reading it again
    // does not bring it up to date.
    staleAllowed:
      run.staleAllowed &&
      copy === null &&
      !(
        querySource.kind === "connector" &&
        querySource.connector.manifest.capabilities.includes("async_jobs") &&
        deps.refresh?.asyncSourcesStore !== true
      ),
    secretsStamp: () => sealedSecretsStamp(deps.db, { workspaceId, connectionId }),
    // The tables of a file connection are only its own (ADR 0064): reloading one changes what the
    // queries of that connection see, not those of another. A saved copy never changes: its number
    // is enough.
    storeStamp:
      copy !== null
        ? copyStampOf(copy)
        : querySource.kind === "store"
          ? () => storeStamp(deps.db, { workspaceId, connectionId })
          : null,
  });
}

/** What the rows of a published dataset come out of right now, for whoever asks. */
export interface ReadingIdentity {
  /** Two readings with the same one bring the same: what was worked out of one holds for the other. */
  readonly digest: string;
  /** With the same one, nothing can have changed. A source that is queried live changes on its own. */
  readonly settled: boolean;
}

/**
 * What identifies a reading of the published version of a dataset, for whoever keeps something worked
 * out of its rows (ADR 0371): the same things as the key of its result (ADR 0041), the access
 * decision of whoever asks included, whether the dataset keeps its results or not. The permission is
 * checked here. It reads nothing from the source and leaves no trace. `null`: there is nowhere to
 * keep it, or its data are being loaded right now.
 */
export async function readingIdentity(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  { datasetId, params }: { readonly datasetId: string; readonly params: unknown },
): Promise<ReadingIdentity | null> {
  const target = { kind: "dataset", datasetId, source: "published" } as const;
  const { current } = await authorize(deps, actor, workspaceId, target);
  const ready = await prepareRun(deps, current, workspaceId, { target, params, origin: "page" });
  const { resolved, querySource, row, access, hash, copy, sources, sourcesStamp } = ready;
  const { connectionId, dataset: published } = resolved;
  if (deps.queryCache === undefined || published === null || published.version === null)
    return null;
  const from =
    copy !== null
      ? [copy.id]
      : connectionId === null
        ? [sourcesStamp, ...sources.map((source) => source.copy.id)]
        : querySource.kind === "store"
          ? [await storeStamp(deps.db, { workspaceId, connectionId })]
          : [await currentConnectionStamp(deps.db, { workspaceId, connectionId })];
  if (from.includes(null)) return null;
  let epochs: Awaited<ReturnType<typeof readEpochs>>;
  try {
    epochs = await readEpochs(deps.queryCache.cache, { workspaceId, connectionId, datasetId });
  } catch (error) {
    deps.logger.warn("query.cache.unavailable", { error });
    return null;
  }
  const { maxRows, maxResultBytes } = runLimits(deps, row, false, undefined, access);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "reading/v1",
        workspaceId,
        connectionId,
        published.id,
        published.version,
        hash,
        from,
        epochs,
        // How many rows fit says whether they are all of them.
        [maxRows, maxResultBytes],
      ]),
      "utf8",
    )
    .digest("hex");
  return { digest, settled: copy !== null || querySource.kind === "store" };
}

async function runOnce(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
  saved: SavedChoice & { started: number },
): Promise<QueryRunResponse> {
  const { started } = saved;
  const { current, resource, viaPage } = await authorize(
    deps,
    actor,
    workspaceId,
    request.target,
    request.page,
  );

  const runId = request.runId ?? uuidv7();
  const progress: Progress = {};
  const outcome: Outcome = { hash: null };
  const signal = request.signal;
  const background = request.background === true;
  let copy: SavedCopy | null = null;
  let sources: readonly ChainSource[] = [];
  try {
    const ready = await prepareRun(deps, current, workspaceId, request, progress, saved);
    const { resolved, row, querySource, prepared, access, stamp, hash, calculation } = ready;
    copy = ready.copy;
    sources = ready.sources;
    // A saved copy launches no jobs in the source: it is read like any table of the store.
    const driver = copy === null ? request.driver : undefined;
    outcome.hash = hash;
    assertAgentOutput(deps, row, request);
    request.onAccess?.(stamp);
    if (request.onReviewSource) {
      request.onReviewSource(
        resolved,
        row.queryConfirmReadMb === null &&
          (querySource.kind === "store" ||
            !querySource.connector.manifest.capabilities.includes("async_jobs")) &&
          querySource.dialect.grouping !== undefined &&
          querySource.dialect.formulas !== undefined,
      );
    }
    const { pushdown, looks } = request;
    if (
      (pushdown !== undefined || looks !== undefined) &&
      (background || request.driver !== undefined)
    ) {
      throw new AppError("internal", "A grouped query only runs within the request");
    }
    const { dialect } = querySource;
    const types = pushdownColumnsOf(request, resolved, access);
    const own =
      calculation === null
        ? null
        : copy === null
          ? calculatedSourceOf(calculation, types, request)
          : calculatedInCopy(copy, calculation);
    // It is still the author's query, with its columns: what follows treats it as such.
    let query: PreparedQuery = prepared;
    if (looks !== undefined) {
      const named = looks.map(({ column }) => column);
      const chosen = own === null ? prepared : withChosenColumns(prepared, own, named, dialect);
      query = { ...prepared, ...lookedRows(chosen, dialect, access, looks) };
    }
    // With the decision of this same call: a column that became hidden or empty is not read, even
    // if whoever builds the query saw it before.
    const { target } = request;
    // What the source builds instead of the query: the grouped (ADR 0226) or a model statement.
    // Both already carry the policy inside, and `appliedAccess` says which.
    const pushed =
      target.kind === "model"
        ? target.statement
        : pushdown === undefined
          ? null
          : compileShapeQuery(pushdown, prepared, dialect, access, types, own ?? undefined);
    request.onDialect?.(dialect);
    const appliedAccess = target.kind === "model" ? target.access : access;
    const limits = runLimits(deps, row, background, request.limits, access);
    const sourceId = resolved.connectionId;
    // The warning threshold of the connection (ADR 0090). It is enforced here, on the only path
    // that goes to the source, with the estimate of this same run: it does not depend on the caller
    // (the screen, the agent, another route) having estimated before or on what they knew on
    // opening. What comes out of the cache does not read from the source and does not pass through
    // here.
    const thresholdBytes = confirmReadBytesOf(row);
    const confirmation: ReadConfirmation | undefined =
      thresholdBytes === null
        ? undefined
        : {
            thresholdBytes,
            accepted: request.confirmRead,
            // Prewarming and the refresh of what expired run without anyone to confirm: they go on,
            // and are noted (the refresh, by team decision of 22-nov-2026, ADR 0111). Whoever
            // received the expired already has their answer and there is nobody to ask; without this,
            // on a connection with a threshold the expired would never refresh on its own. What a
            // published page that declares the dataset asks does not ask either: publishing it was
            // the confirmation of whoever published it (ADR 0183, point 11), and whoever looks has no
            // way to confirm.
            unattended: isBackgroundRun(request.origin, request.cache) || viaPage,
            onPassed: (passed) => {
              outcome.readPassed = { ...passed, thresholdBytes };
            },
          };

    // Open, read and close. `begun` is since when the query time runs.
    const readSource = async (begun: number): Promise<QueryResult> => {
      const { session, capabilities } = await openSource(
        deps,
        querySource,
        { workspaceId, connectionId: sourceId },
        { timeoutMs: limits.timeoutMs, signal, elapsedMs: performance.now() - begun },
      );
      try {
        const elapsedMs = performance.now() - begun;
        // A source that launches jobs is driven by the caller; what it delivers is still read by
        // the engine, here, with the access decision of whoever asks.
        const source: DrivenSession & { elapsedMs?: number } =
          driver === undefined
            ? { session, capabilities, limits, elapsedMs }
            : await driver({
                session,
                capabilities,
                query,
                limits,
                signal,
                elapsedMs,
                sourceMaxRows: sourceRowLimit(limits, access),
                confirmRead: (estimatedBytesRead) =>
                  passReadConfirmation(confirmation, estimatedBytesRead, rowsHeldBack(access)),
              });
        return await execute(
          source,
          pushed === null
            ? { query, access, policy: "engine" }
            : { query: pushed, access: appliedAccess, policy: "statement" },
          {
            // The rows that do not belong to them stay in the source, if it knows how to do it the
            // same. A source that launches jobs delivers what whoever drives it ran.
            prefilter:
              pushed === null && access !== null && driver === undefined
                ? prefilterOf(query, dialect, access, own)
                : null,
            // What the source built already brings them.
            calculate: pushed === null ? calculateWith(calculation) : undefined,
            readConfirmation: confirmation,
            signal,
          },
        );
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    };

    // Steps 6 to 8: go to the source. `since` is from when the query time runs: what was waited for
    // another request that was calculating the same also counts, so none goes past its limit (ADR
    // 0041). What is waited for a slot in the connection does not count (ADR 0034).
    const fromSource = async (since: number): Promise<QueryResult> => {
      // A saved copy does not touch the source: it occupies no slot of its connection, and it can
      // be read even if the source is full or down. How many are read at once is taken care of by
      // the store, per workspace (ADR 0105). A chained dataset neither: it reads from the copies.
      if (copy !== null || resolved.connectionId === null) return readSource(since);
      const { connectionId } = resolved;
      // A slot in the connection: those that do not fit wait their turn in a short queue, and if
      // the queue is full or the turn does not arrive in time, the answer is "too many requests".
      // It goes after the cache and only whoever calculates takes it: what comes out of it occupies
      // no slot, and twenty equal requests do not occupy twenty slots (ADR 0041).
      const asked = performance.now();
      const ownSlot =
        request.slot ??
        (await acquireSlot(
          deps.db,
          connectionId,
          slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
          {
            userId: current.userId,
            holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
            wait: true,
            background: request.beside === true || isBackgroundRun(request.origin, request.cache),
            // A page launches its queries by turns, and each one of its requests counts its own.
            patient: request.page !== undefined,
            signal,
            logger: deps.logger,
            afterRelease: deps.afterSlotRelease,
          },
        ));
      if (ownSlot === null) throw new AppError("internal", "The slot was not taken");
      // The time runs from when there is a slot: the wait for the slot is discounted.
      const begun = since + (performance.now() - asked);
      try {
        return await readSource(begun);
      } finally {
        // The slot the engine took, the engine releases; the one the caller brought, the caller.
        if (request.slot === undefined) {
          await releaseOwnSlot(deps.logger, ownSlot, { workspaceId, connectionId });
        }
      }
    };

    // Step 5: the cache (ADR 0041). Only the published version of a dataset, or a statement of a
    // model over several (ADR 0476), with a policy that saves. The access decision is already taken (`prepareRun`) and enters the key through the
    // fingerprint. It goes the same for what runs directly and for what runs through the queue,
    // which decides again on running.
    const plan =
      request.cache === "off"
        ? null
        : await cachePlanOf(deps, workspaceId, target, ready, {
            // Another query over the same values is another key.
            fingerprint:
              pushdown !== undefined
                ? pushdownFingerprint(
                    deps.fingerprintKey,
                    hash,
                    pushdown,
                    request.pushdownColumns,
                    calculation === null ? null : request.pushdownKinds,
                  )
                : looks !== undefined
                  ? looksFingerprint(
                      deps.fingerprintKey,
                      hash,
                      looks,
                      calculation === null ? null : request.pushdownKinds,
                    )
                  : hash,
            // The refresh of what expired saves under the key of whoever received it: their limits.
            limits: request.cache === "refresh" ? (request.cacheKeyLimits ?? limits) : limits,
            // The grouped is not delivered expired: the background refresh runs the dataset query
            // again, not this one.
            staleAllowed: target.kind !== "model" && pushdown === undefined && looks === undefined,
          });
    if (
      request.unasked === true &&
      querySource.kind === "connector" &&
      querySource.connector.manifest.capabilities.includes("async_jobs")
    ) {
      const hit = plan === null ? null : await peekCache(plan);
      if (hit === null) throw nothingKept();
      outcome.result = hit.result;
      outcome.cached = hit.cached;
    } else if (plan === null) {
      if (request.cache === "fill") throw new QueryPrewarmSkipped("no_cache");
      if (request.cache === "refresh") throw new QueryRefreshSkipped("no_cache");
      outcome.result = await fromSource(performance.now());
    } else if (request.cache === "refresh") {
      // The refresh of what expired (ADR 0111): it recalculates the key of whoever received the
      // expired, without waiting for anyone. If what was asked is no longer of that key, it saves
      // nothing.
      const key = request.cacheKeyLimits;
      if (
        key !== undefined &&
        (key.maxRows !== limits.maxRows ||
          key.maxResultBytes !== limits.maxResultBytes ||
          key.maxBytesRead !== limits.maxBytesRead)
      ) {
        throw new QueryRefreshSkipped("limits_changed");
      }
      // It may have waited in the queue (#14). With the option off nobody receives the expired, and
      // the text sealed with the request is that of a version that may not be published any more:
      // in neither case is the source asked.
      if (!plan.today.staleOption) throw new QueryRefreshSkipped("option_off");
      if (resolved.dataset?.published?.versionId !== plan.today.publishedVersionId) {
        throw new QueryRefreshSkipped("version_changed");
      }
      outcome.result = await refreshInCache(plan, () => fromSource(performance.now()));
    } else if (background) {
      // The queue looks at the cache before going to the source and saves on finishing, with the
      // same key, but does not join the shared wait (ADR 0041, "Integration with tasks 11 and
      // 17").
      const hit = await peekCache(plan);
      if (hit === null) {
        // What it saves holds from when it started to run: a long query reads at the start.
        const startedAt = plan.deps.now();
        outcome.result = await fromSource(performance.now());
        await storeInCache(plan, outcome.result, startedAt);
      } else {
        outcome.result = hit.result;
        outcome.cached = hit.cached;
      }
    } else {
      if (request.cache === "fill" && (await peekCache(plan)) !== null) {
        throw new QueryPrewarmSkipped("fresh");
      }
      const waiting = performance.now();
      const served = await serveFromCache(plan, () => fromSource(waiting), {
        limits,
        signal,
        // Prewarming recalculates the expired, it does not receive it (ADR 0043).
        deliverStale: request.cache !== "fill",
      });
      outcome.result = served.result;
      if (served.cached !== null) outcome.cached = served.cached;
      if (served.stale) {
        // The expired is delivered now; refreshing it is a matter for the queue, and it never gets
        // in the way of the answer.
        outcome.stale = {
          refresh: await requestRefresh(deps, current, workspaceId, {
            datasetId: resolved.dataset?.id ?? "",
            key: plan.key.digest,
            params: request.params,
            limits,
            origin: request.origin,
            // Whoever only sees received the expired through the page: the refresh is authorized
            // the same as their read, through it, on being asked and again on running (ADR 0183,
            // point 10).
            ...(viaPage && request.page !== undefined ? { page: request.page } : {}),
          }),
        };
      }
    }
  } catch (error) {
    // The run goes on in another call: it is not a result or a failure, it leaves no trace yet.
    if (
      error instanceof QuerySuspended ||
      error instanceof QueryPrewarmSkipped ||
      error instanceof QueryRefreshSkipped
    ) {
      throw error;
    }
    if (isNothingKept(error)) throw error;
    if (copy !== null && isStoreMissingTable(error)) throw new SavedCopyGone([copy.id]);
    const goneSources = await goneCopies(deps.db, sources, error);
    if (goneSources.length > 0) throw new SavedCopyGone(goneSources);
    // The read confirmation is missing (ADR 0090): the source only estimated. It is not a run or a
    // failure: it leaves no row in the history, and whoever asks decides with what the rejection
    // says.
    if (isReadConfirmationRequired(error)) {
      deps.logger.info("query.run.confirmation_required", {
        workspaceId,
        connectionId: progress.connectionId ?? null,
        datasetId: progress.resolved?.dataset?.id ?? null,
        origin: request.origin,
      });
      throw error;
    }
    outcome.error = error;
  }

  const governed = progress.governed ?? false;
  const durationMs = Math.max(0, Math.round(performance.now() - started + (request.priorMs ?? 0)));
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: request.origin,
      resolved: progress.resolved ?? null,
      connectionId: progress.connectionId ?? null,
      durationMs,
      governed,
    },
    outcome,
  );
  if (outcome.readPassed?.outcome === "unattended") {
    await noteUnconfirmedRead(
      deps,
      {
        id: runId,
        actor: current,
        workspaceId,
        origin: request.origin,
        resolved: progress.resolved ?? null,
        connectionId: progress.connectionId ?? null,
        pageId: viaPage && request.page !== undefined ? request.page.pageId : null,
      },
      outcome.readPassed,
    );
  }
  const { result } = outcome;
  if (!result) {
    // With a policy involved, the source message and the names of its columns go only to whoever
    // sees the whole connection. Without a policy, to whoever edits the query, as always. What the
    // queue answers is saved in the row of the long query: with a policy involved, that does not
    // carry them, not even for whoever sees everything (ADR 0032, like the history).
    const canSeeSource =
      !(background && governed) &&
      (await seesSourceMessage(deps, current, workspaceId, resource, request, progress));
    throw answerError(outcome.error, runId, canSeeSource, governed, progress.typed);
  }
  // The columns of a grouped query are not those of the dataset: they say nothing of its schema.
  // Those of a saved copy were compared on copying it.
  if (request.pushdown === undefined && copy === null) {
    await noteResultSchema(
      deps,
      current,
      workspaceId,
      progress.resolved ?? null,
      progress.access ?? null,
      result,
    );
  }
  request.onColumnSettings?.(columnSettingsOf(request.target, progress.resolved, result.columns));
  return {
    ...answerOf(
      runId,
      result,
      outcome,
      durationMs,
      request.pushdown === undefined ? progress.resolved?.columns : undefined,
    ),
    saved: savedNote(copy, sources, deps.now?.() ?? new Date()),
  };
}

/** What a run answers, without saying whether it came from a copy. */
function answerOf(
  runId: string,
  result: QueryResult,
  { cached, stale }: Pick<Outcome, "cached" | "stale">,
  durationMs: number,
  declared?: StoredTarget["columns"],
): Omit<QueryRunResponse, "saved"> {
  return {
    runId,
    columns: answeredColumns(result.columns, declared),
    rows: result.rows,
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    origin: cached ? "cache" : "source",
    ageSeconds: cached?.ageSeconds ?? null,
    expiresAt: cached?.expiresAt ?? null,
    durationMs,
    stale: stale !== undefined,
    refresh: stale?.refresh ?? null,
  };
}

/** `declared`: the columns of the table, if what is answered is its rows. */
function answeredColumns(
  columns: QueryResult["columns"],
  declared: StoredTarget["columns"] = [],
): QueryRunResponse["columns"] {
  const calculated = new Set(
    declared.flatMap(({ name, formula }) => (formula === undefined ? [] : [name])),
  );
  return columns.map(({ name, type, masked }) => ({
    name,
    type,
    ...(masked === true ? { masked } : {}),
    ...(calculated.has(name) ? { calculated: true as const } : {}),
  }));
}

/** What is asked of the saved copy of a dataset (`withSavedCopy`). */
export interface CopyReadRequest
  extends Pick<
    QueryRunRequest,
    "params" | "origin" | "agentAnswer" | "page" | "limits" | "signal"
  > {
  datasetId: string;
}

/** The saved copy of a dataset, open for one run: everything asked of it comes from the same rows. */
export interface CopyReading {
  /** The columns of the dataset, as whoever asks receives them. */
  readonly columns: QueryRunResponse["columns"];
  /** Whether each date and time column brings instants or clock times. */
  readonly datetimeKinds: Readonly<Record<string, DatetimeKind>>;
  /** How its columns are shown (`QueryRunRequest.onColumnSettings`). */
  readonly columnSettings: readonly ColumnSettings[];
  readonly dialect: SqlDialect;
  /** False if it is known that its rows go past the row cap: asking for them brings only a part. */
  readonly fits: boolean;
  /** Filters, groups and cuts in the copy: only what comes out travels. */
  readonly group: (pushdown: PushdownQuery) => Promise<QueryRunResponse>;
  /** Its rows, the same as `runQuery` delivers them. */
  readonly rows: () => Promise<QueryRunResponse>;
  /** The run up to now, without rows. */
  readonly run: () => Omit<QueryRunResponse, "columns" | "rows">;
}

/**
 * Hands `use` the saved copy of a dataset, to ask it for several things in a single run (ADR 0315).
 * `null` if the dataset is not read from a copy: then whoever asks goes on through `runQuery`, and
 * nothing was noted.
 *
 * It is the same path as `runQuery` up to the copy, walked only once: permission, access decision,
 * output level for agents, limits, cache and history. That way everything `use` asks for comes from
 * the same copy and with the same decision, even if meanwhile the dataset is refreshed or its
 * policy changes, and the history has one row.
 *
 * If a refresh removes the copy halfway, `use` starts again from the beginning with the new one: it
 * cannot leave anything done halfway.
 */
export async function withSavedCopy<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: CopyReadRequest,
  use: (copy: CopyReading | null) => Promise<T>,
): Promise<T> {
  const { datasetId } = request;
  const gone = new Set<string>();
  while (deps.store !== undefined && (await readsFromCopy(deps.db, { workspaceId, datasetId }))) {
    try {
      const read = await readCopyOnce(deps, actor, workspaceId, request, use, gone);
      if (read === null) break;
      return read.value;
    } catch (error) {
      if (!(error instanceof SavedCopyGone)) throw error;
      for (const copyId of error.copyIds) gone.add(copyId);
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: error.copyIds });
    }
  }
  return use(null);
}

async function readCopyOnce<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: CopyReadRequest,
  use: (copy: CopyReading) => Promise<T>,
  gone: ReadonlySet<string>,
): Promise<{ readonly value: T } | null> {
  const started = performance.now();
  const { datasetId, params, origin, signal } = request;
  const target = { kind: "dataset", datasetId, source: "published" } as const;
  const { current, resource } = await authorize(deps, actor, workspaceId, target, request.page);
  const runId = uuidv7();
  const progress: Progress = {};
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  const note = (outcome: Outcome) =>
    record(
      deps,
      {
        id: runId,
        actor: current,
        workspaceId,
        origin,
        resolved: progress.resolved ?? null,
        connectionId: progress.connectionId ?? null,
        durationMs: elapsed(),
        governed: progress.governed ?? false,
      },
      outcome,
    );
  /** The failure as whoever asked receives it. */
  const answered = async (error: unknown) => {
    const asked = { target, origin };
    const sees = await seesSourceMessage(deps, current, workspaceId, resource, asked, progress);
    return answerError(error, runId, sees, progress.governed ?? false);
  };

  const open = async () => {
    const asked = { target, params, origin };
    const chosen = { mode: "copy", avoid: gone } as const;
    const ready = await prepareRun(deps, current, workspaceId, asked, progress, chosen);
    const { copy, access, hash, row, resolved, calculation } = ready;
    if (copy === null) return null;
    assertAgentOutput(deps, row, request);
    const limits = runLimits(deps, row, false, request.limits, access);
    // What the source would say of its columns, the copy already knows.
    const described =
      (calculation === null ? null : calculateRows(copy.described, calculation)?.columns) ??
      copy.described;
    const seen = access === null ? described : openAccessGate(access, described).columns;
    const columns = answeredColumns(seen);
    const names = new Set(columns.map(({ name }) => name));
    const kinds = copyDatetimes(copy.described);
    return {
      ...ready,
      copy,
      limits,
      columns,
      columnSettings: columnSettingsOf(target, resolved, seen),
      datetimeKinds: Object.fromEntries(
        Object.entries(
          calculation === null ? kinds : kindsOverCalculated(kinds, calculation.columns),
        ).filter(([name]) => names.has(name)),
      ),
      /** `null`: what is read from this dataset is not saved. */
      cache: await cachePlanOf(deps, workspaceId, target, ready, {
        fingerprint: hash,
        limits,
        staleAllowed: false,
      }),
    };
  };
  let opened: Awaited<ReturnType<typeof open>>;
  try {
    opened = await open();
  } catch (error) {
    await note({ hash: null, error });
    throw await answered(error);
  }
  if (opened === null) return null;

  const { copy, limits, access, querySource, prepared, hash, columns, calculation } = opened;
  const own = calculation === null ? null : calculatedInCopy(copy, calculation);
  const saved = savedNote(copy, [], deps.now?.() ?? new Date());
  const { connectionId } = opened.resolved;
  const bring = async (
    since: number,
    execution: Execution,
    { prefilter, calculate }: Pick<ExecuteOptions, "prefilter" | "calculate">,
  ): Promise<QueryResult> => {
    const { session, capabilities } = await openSource(
      deps,
      querySource,
      { workspaceId, connectionId },
      { timeoutMs: limits.timeoutMs, signal, elapsedMs: performance.now() - since },
    );
    try {
      const elapsedMs = performance.now() - since;
      return await execute({ session, capabilities, limits, elapsedMs }, execution, {
        prefilter,
        calculate,
        signal,
      });
    } finally {
      await closeWithin(session, CLOSE_GRACE_MS);
    }
  };

  /** What the statements of this run brought, added up. */
  const brought = {
    rows: 0,
    bytes: 0,
    truncatedBy: null as TruncatedBy | null,
    fromCopy: 0,
    cached: [] as { ageSeconds: number; expiresAt: Date | null }[],
  };
  /** The last failure that left something without an answer: the history notes the original. */
  let failed: { readonly error: unknown } | null = null;
  const statement = async (
    plan: CachePlan | null,
    fetch: (since: number) => Promise<QueryResult>,
  ): Promise<QueryRunResponse> => {
    const since = performance.now();
    const served =
      plan === null
        ? { result: await fetch(since), cached: null }
        : await serveFromCache(plan, () => fetch(since), { limits, signal });
    const { result, cached } = served;
    brought.rows += result.stats.rows;
    brought.bytes += result.stats.resultBytes;
    if (cached === null) brought.fromCopy += 1;
    else brought.cached.push(cached);
    const took = Math.round(performance.now() - since);
    return { ...answerOf(runId, result, { ...(cached === null ? {} : { cached }) }, took), saved };
  };
  const guarded = async (work: () => Promise<QueryRunResponse>): Promise<QueryRunResponse> => {
    try {
      return await work();
    } catch (error) {
      if (isStoreMissingTable(error)) throw new SavedCopyGone([copy.id]);
      failed = { error };
      throw await answered(error);
    }
  };
  /** From the cache only if everything came from it; as old as the oldest. */
  const cachedAll = (): Pick<Outcome, "cached"> => {
    const [first, ...rest] = brought.cached;
    if (brought.fromCopy > 0 || first === undefined) return {};
    return {
      cached: rest.reduce((old, one) => (one.ageSeconds > old.ageSeconds ? one : old), first),
    };
  };
  /** The whole run as one result, for the history and for whoever asks about it. */
  const sumUp = (): { result: QueryResult } & Pick<Outcome, "cached"> => ({
    ...cachedAll(),
    result: {
      columns: [],
      rows: [],
      truncated: brought.truncatedBy !== null,
      truncatedBy: brought.truncatedBy,
      stats: {
        rows: brought.rows,
        resultBytes: brought.bytes,
        bytesRead: null,
        estimatedBytesRead: null,
        durationMs: elapsed(),
      },
    },
  });

  const reading: CopyReading = {
    columns,
    datetimeKinds: opened.datetimeKinds,
    columnSettings: opened.columnSettings,
    dialect: querySource.dialect,
    // With a row policy it is not known how many of them reach whoever asks.
    fits: copy.rowCount <= limits.maxRows || rowsHeldBack(access),
    group: (pushdown) =>
      guarded(async () => {
        const seen = pushdownColumnsOf({ pushdownColumns: columns }, opened.resolved, access);
        const { dialect } = querySource;
        const query = compileShapeQuery(
          pushdown,
          prepared,
          dialect,
          access,
          seen,
          own ?? undefined,
        );
        const plan =
          opened.cache === null
            ? null
            : await cachePlanOf(deps, workspaceId, target, opened, {
                fingerprint: pushdownFingerprint(
                  deps.fingerprintKey,
                  hash,
                  pushdown,
                  columns,
                  calculation === null ? null : opened.datetimeKinds,
                ),
                limits,
                staleAllowed: false,
              });
        return statement(plan, (since) => bring(since, { query, access, policy: "statement" }, {}));
      }),
    rows: () =>
      guarded(async () => {
        const how = {
          prefilter:
            access === null ? null : prefilterOf(prepared, querySource.dialect, access, own),
          calculate: calculateWith(calculation),
        };
        const all = await statement(opened.cache, (since) =>
          bring(since, { query: prepared, access, policy: "engine" }, how),
        );
        brought.truncatedBy = all.truncatedBy;
        // Whoever asks for all the rows no longer needs what the copy could not group.
        if (!all.truncated) failed = null;
        return all;
      }),
    run: () => {
      const { result, ...how } = sumUp();
      const { columns: _none, rows: _rows, ...run } = answerOf(runId, result, how, elapsed());
      return { ...run, saved };
    },
  };
  const close = () => note({ hash, ...(failed === null ? sumUp() : failed) });
  try {
    const value = await use(reading);
    await close();
    return { value };
  } catch (error) {
    // The copy is no longer there: this attempt leaves no trace, the one that follows does.
    if (!(error instanceof SavedCopyGone)) await close();
    throw error;
  }
}

/** What is going to be copied, for whoever saves it. */
export interface CopySource {
  /** The connection that was read; `null` in a dataset that reads from others. */
  readonly connectionId: string | null;
  /** Which copies it came from, in one that reads from others; `null` in the others. */
  readonly inputs: SavedCopyInputs | null;
  /** The number of the published version that runs. */
  readonly version: number;
  /** What the copy comes from (`copyFingerprint`): it holds while that stays the same. */
  readonly fingerprint: string;
  /**
   * When the source started to be read; in one that reads from others, the oldest of its copies.
   */
  readonly readAt: Date;
}

export interface DatasetCopyRequest {
  datasetId: string;
  /** What whoever asks accepted to read, if the connection has a warning threshold (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  /** The most rows it can have. One more and it fails: a copy is never left halfway. */
  maxRows: number;
  /** The deadline for everything: estimate, read and save. */
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/**
 * Reads whole the published version of a dataset and passes it to whoever saves it in the store (F4
 * task 3, ADR 0269). It is the same path as a run up to the source: permission, parameters, read
 * only, slot in the connection, read confirmation, history and log. It changes in two things:
 *
 * - It does not apply the dataset policy: the copy has all the rows and all the columns, and each
 *   person's decision is applied on reading it. That is why only whoever sees the whole connection
 *   makes it (`assertFullConnectionAccess`).
 * - It returns no rows: only what `consume` returns, which is what writes them.
 *
 * It runs as a background job in the slot sharing: it does not take more than half of the
 * connection from whoever is looking at pages.
 */
export async function copyDataset<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: DatasetCopyRequest,
  consume: (stream: ResultStream, source: CopySource) => Promise<T>,
): Promise<{ runId: string; value: T }> {
  // An origin refreshed just between choosing its copy and reading it: it starts again.
  const gone = new Set<string>();
  for (;;) {
    try {
      return await copyOnce(deps, actor, workspaceId, request, consume, gone);
    } catch (error) {
      if (!(error instanceof SavedCopyGone)) throw error;
      for (const copyId of error.copyIds) gone.add(copyId);
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: error.copyIds });
    }
  }
}

async function copyOnce<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: DatasetCopyRequest,
  consume: (stream: ResultStream, source: CopySource) => Promise<T>,
  gone: ReadonlySet<string>,
): Promise<{ runId: string; value: T }> {
  const started = performance.now();
  const target = {
    kind: "dataset",
    datasetId: request.datasetId,
    source: "published",
  } as const;
  const { current, resource } = await authorize(deps, actor, workspaceId, target);
  const runId = uuidv7();
  const progress: Progress = {};
  const outcome: Outcome = { hash: null };
  let columns: QueryResult["columns"] = [];
  let value: { readonly saved: T } | undefined;
  let sources: readonly ChainSource[] = [];
  try {
    const ready = await prepareRun(
      deps,
      current,
      workspaceId,
      { target, params: {}, origin: "refresh" },
      progress,
      {
        mode: "live",
        avoid: gone,
      },
    );
    const { resolved, row, querySource, prepared, hash } = ready;
    sources = ready.sources;
    outcome.hash = hash;
    const { connectionId } = resolved;
    const connectionTarget = { workspaceId, connectionId };
    // Copying it is taking everything the query delivers: the whole connection or, if it reads from
    // others, its whole origins (`prepareRun` already demanded it).
    if (connectionId !== null) {
      await assertFullConnectionAccess(deps.db, current, { workspaceId, connectionId });
    }
    const published = resolved.dataset?.published;
    const version = resolved.dataset?.version;
    if (!published || version === null || version === undefined) {
      throw new AppError("internal", "The published version is missing");
    }
    const blockers = copyBlockers(resolved.parameters, prepared.template);
    if (blockers.parameters.length > 0 || blockers.variables.length > 0) {
      throw savedBlockedError(blockers);
    }
    // What the connection lowers holds all the same, except the row cap: that one takes care of
    // what a person receives, and is applied on reading the copy. The read bytes the connection
    // does take care of.
    const limits = {
      maxRows: request.maxRows,
      timeoutMs: request.timeoutMs,
      maxBytesRead: runLimits(deps, row, true, undefined, null).maxBytesRead,
    };
    const thresholdBytes = confirmReadBytesOf(row);
    // The fingerprint is built before opening the source: if the connection changes in between, the
    // copy is left with the earlier state and does not hold, instead of passing for one of the new
    // state. In a dataset that reads from others, the copies were already chosen: its fingerprint
    // is that of what was chosen. Finding it out here would note a change those copies do not
    // bring.
    const stamp =
      connectionId === null
        ? ready.sourcesStamp
        : await currentConnectionStamp(deps.db, { workspaceId, connectionId });
    if (stamp === null) {
      throw new AppError("not_found", "A source of this dataset is not available");
    }
    const fingerprint = copyFingerprint({
      connectionId,
      connectionStamp: stamp,
      versionId: published.versionId,
      context: copyContext(prepared.context),
    });
    // The copies of the origins occupy no slot on any connection.
    const slot =
      connectionId === null
        ? null
        : await acquireSlot(
            deps.db,
            connectionId,
            slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
            {
              userId: current.userId,
              holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
              wait: true,
              background: true,
              signal: request.signal,
              logger: deps.logger,
              afterRelease: deps.afterSlotRelease,
            },
          );
    if (connectionId !== null && slot === null) {
      throw new AppError("internal", "The slot was not taken");
    }
    const begun = performance.now();
    try {
      const { session, capabilities } = await openSource(deps, querySource, connectionTarget, {
        timeoutMs: limits.timeoutMs,
        signal: request.signal,
      });
      try {
        const now = deps.now?.() ?? new Date();
        const readAt = new Date(
          Math.min(now.getTime(), ...sources.map((source) => source.copy.readAt.getTime())),
        );
        const inputs: SavedCopyInputs | null =
          connectionId !== null
            ? null
            : {
                sources: [
                  ...new Map(sources.map((source) => [source.datasetId, source.copy.id])),
                ].map(([datasetId, copyId]) => ({ datasetId, copyId })),
                // Whoever saves the copy checks it, once it is written.
                summaryChecked: false,
              };
        const read = await streamQuery(
          {
            session,
            capabilities,
            query: prepared,
            limits,
            readConfirmation:
              thresholdBytes === null
                ? undefined
                : {
                    thresholdBytes,
                    accepted: request.confirmRead,
                    onPassed: (passed) => {
                      outcome.readPassed = { ...passed, thresholdBytes };
                    },
                  },
            signal: request.signal,
            elapsedMs: performance.now() - begun,
          },
          (stream) => {
            columns = stream.columns;
            return consume(stream, { connectionId, inputs, version, fingerprint, readAt });
          },
        );
        outcome.copied = read.stats;
        value = { saved: read.value };
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    } finally {
      if (slot !== null && connectionId !== null) {
        await releaseOwnSlot(deps.logger, slot, { workspaceId, connectionId });
      }
    }
  } catch (error) {
    // The read confirmation is missing: the source only estimated. It is not a failure or a run.
    if (isReadConfirmationRequired(error)) throw error;
    const goneSources = await goneCopies(deps.db, sources, error);
    if (goneSources.length > 0) throw new SavedCopyGone(goneSources);
    outcome.error = error;
  }
  const governed = progress.governed ?? false;
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: "refresh",
      resolved: progress.resolved ?? null,
      connectionId: progress.connectionId ?? null,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      governed,
    },
    outcome,
  );
  if (value === undefined) {
    const connectionId = progress.connectionId ?? null;
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (connectionId === null ||
        (await hasFullConnectionAccess(deps.db, current, { workspaceId, connectionId }).catch(
          () => false,
        )));
    throw answerError(outcome.error, runId, canSeeSource, governed, progress.typed);
  }
  await noteResultSchema(deps, current, workspaceId, progress.resolved ?? null, null, { columns });
  return { runId, value: value.saved };
}

/**
 * Asks for the refresh of the expired that was just delivered. It never throws or waits for the
 * source.
 */
async function requestRefresh(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  input: Omit<Parameters<RefreshQueue["submit"]>[0], "actor" | "workspaceId">,
): Promise<RefreshState> {
  const queue = deps.refresh;
  if (queue === undefined) return "unavailable";
  try {
    return await queue.submit({ ...input, actor, workspaceId });
  } catch (error) {
    deps.logger.warn("query.refresh.failed", { datasetId: input.datasetId, error });
    return "unavailable";
  }
}

/** What a source can say about what a query would cost, without running it. */
export type QueryEstimate =
  /** The source cannot estimate (it does not declare `estimate`): no session was opened. */
  | { kind: "unsupported" }
  /** It can estimate, but this time it reported neither bytes nor rows. No number is invented. */
  | { kind: "unknown"; maxBytesRead: number; confirmReadBytes: number | null }
  /** What the source reported. A piece of data it did not report goes empty. */
  | {
      kind: "estimated";
      bytesRead: number | null;
      rows: number | null;
      /** The read bytes cap that would hold on running (installation, connection and request). */
      maxBytesRead: number;
      /**
       * The estimated bytes go past that cap: running would not go to the source (ADR 0031, step
       * 6).
       */
      overLimit: boolean;
      /**
       * From how many bytes read the connection asks to confirm before running (its threshold, in
       * bytes), or nothing if it does not ask. It is not a limit: with the confirmation, the query
       * runs.
       */
      confirmReadBytes: number | null;
      /**
       * Running would ask for confirmation: the connection has a threshold and the estimated bytes
       * reach it, or the source did not report bytes and then it cannot be known. It is a preview
       * for whoever looks before deciding; what enforces it is `runQuery`, with its own estimate.
       */
      overConfirm: boolean;
      /**
       * The source reported, but the number is not delivered: whoever asks has a row filter, and
       * what the source estimates is from before that filter. `bytesRead` and `rows` go empty;
       * `overLimit` and `overConfirm` are calculated with what the source reported.
       */
      withheld: boolean;
    };

export interface QueryEstimateRequest {
  target: Exclude<QueryRunTarget, { kind: "stored" }>;
  /** The values, unchecked. */
  params: unknown;
  /** The limits whoever asks would run with; only `maxBytesRead` and the time count. */
  limits?: LowerLimits | undefined;
  signal?: AbortSignal | undefined;
}

/** A number the source reports: an integer from 0, or nothing. */
function reportedCount(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

/**
 * Estimate before running (F1 task 30, ADR 0090): what the source says the query would cost,
 * without running it. Steps 1 to 4 are those of `runQuery` (the `query.edit` permission, data
 * access, parameters and the read-only filter), and from there it goes to the source only through
 * `session.estimate`: never through `execute` or `start`. An estimate is not a run: it leaves no
 * row in the history and does not touch the cache. It leaves a line in the log, without values.
 *
 * - A source that does not declare `estimate` (or whose session does not bring it) answers
 *   `unsupported`, without opening the session.
 * - One that declares it and reports nothing answers `unknown`.
 * - With a policy involved `rows` is not returned: it is the count without the row filter.
 * - With a row filter involved the bytes are not returned either (`withheld`): in a source that
 *   calculates them from the plan rows (Postgres: rows times width) they are that same count, and
 *   they change with the values. Whoever does not see a row does not find out that way how many
 *   there are. And the cap against which `overLimit` is said is that of the installation and the
 *   connection, without what the request lowers (`runLimits`, the same as on running): if not, by
 *   lowering it little by little the number is recovered.
 * - It takes a slot in the connection and is cut with the same deadline as a run: the cap of
 *   queries at once of the connection (task 11) holds also for whoever estimates.
 */
export async function estimateQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryEstimateRequest,
): Promise<QueryEstimate> {
  const { current, resource } = await authorize(deps, actor, workspaceId, request.target);
  const progress: Progress = {};
  const signal = request.signal;
  try {
    const { resolved, row, querySource, prepared, access } = await prepareRun(
      deps,
      current,
      workspaceId,
      // Estimating belongs to the person who edits: an agent does not ask for it.
      { ...request, origin: "editor" },
      progress,
    );
    const limits = runLimits(deps, row, false, request.limits, access);
    const declared =
      querySource.kind === "connector"
        ? querySource.connector.manifest.capabilities
        : querySource.store.capabilities;
    const line = {
      workspaceId,
      connectionId: resolved.connectionId,
      datasetId: resolved.dataset?.id ?? null,
    };
    const sourceId = resolved.connectionId;
    // Over the copies of a chained dataset there is nothing to estimate.
    if (!declared.includes("estimate") || sourceId === null) {
      deps.logger.info("query.estimate", { ...line, kind: "unsupported" });
      return { kind: "unsupported" };
    }
    const started = performance.now();
    const slot = await acquireSlot(
      deps.db,
      sourceId,
      slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
      {
        userId: current.userId,
        holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
        wait: true,
        signal,
        logger: deps.logger,
        afterRelease: deps.afterSlotRelease,
      },
    );
    if (slot === null) throw new AppError("internal", "The slot was not taken");
    try {
      const { session } = await openSource(
        deps,
        querySource,
        { workspaceId, connectionId: sourceId },
        { timeoutMs: limits.timeoutMs, signal },
      );
      try {
        const estimator = session.estimate;
        if (estimator === undefined) {
          deps.logger.info("query.estimate", { ...line, kind: "unsupported" });
          return { kind: "unsupported" };
        }
        const told = await withinTime(
          limits.timeoutMs,
          signal,
          (callSignal) =>
            estimator.call(
              session,
              { sql: prepared.sql, params: prepared.params },
              { signal: callSignal },
            ),
          () => {},
          performance.now() - started,
        );
        // What the source estimates is from before the row filter: whoever has one is not given the
        // number, and the cap it is compared against is not one they can move (`runLimits`).
        const withheld = rowsHeldBack(access);
        const reported = reportedCount(told.bytesRead);
        const rows = access === null ? reportedCount(told.rows) : null;
        const maxBytesRead = limits.maxBytesRead;
        const confirmReadBytes = confirmReadBytesOf(row);
        if (reported === null && reportedCount(told.rows) === null) {
          deps.logger.info("query.estimate", { ...line, kind: "unknown" });
          return { kind: "unknown", maxBytesRead, confirmReadBytes };
        }
        deps.logger.info("query.estimate", {
          ...line,
          kind: "estimated",
          bytesRead: reported,
          rows,
        });
        return {
          kind: "estimated",
          bytesRead: withheld ? null : reported,
          rows,
          maxBytesRead,
          overLimit: reported !== null && reported > maxBytesRead,
          confirmReadBytes,
          overConfirm:
            confirmReadBytes !== null && (reported === null || reported >= confirmReadBytes),
          withheld,
        };
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    } finally {
      await releaseOwnSlot(deps.logger, slot, { workspaceId, connectionId: sourceId });
    }
  } catch (error) {
    const governed = progress.governed ?? false;
    const access = progress.access ?? null;
    const connectionId = progress.connectionId ?? null;
    // As on running: the source message goes to whoever edits the query and, with a policy
    // involved, also sees the whole connection. If it cannot be known, it is not shown.
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (access === null ||
        connectionId === null ||
        (await hasFullConnectionAccess(deps.db, current, { workspaceId, connectionId }).catch(
          () => false,
        )));
    deps.logger.warn("query.estimate.failed", {
      workspaceId,
      connectionId,
      errorCode: isAppError(error) ? error.code : "internal",
      errorClass: sourceErrorClass(error),
      reason: isAppError(error) ? (error.details.reason ?? null) : null,
    });
    throw answerError(error, null, canSeeSource, governed, progress.typed);
  }
}

/**
 * Would whoever asks today receive the same as the result saved with this fingerprint? Whoever
 * delivers a saved result asks it (the queue, and the task 10 cache if it serves them): if the rule
 * changed, it is not delivered (ADR 0032, "For the tasks that follow", task 11).
 *
 * - Published version: it is decided again and the fingerprint compared, also without a policy
 *   against with a policy, in both directions. And the dataset has to still be there: deleting it
 *   takes its policy, and the decision of a dataset that no longer exists comes out empty, the same
 *   as that of one that never had a policy. Today there is no rule that gives that result to
 *   anyone.
 * - Free SQL: today they have to still see the whole connection.
 *
 * `actor` is that of the request, already read again from the database.
 */
export async function sameAccessToday(
  deps: Pick<QueryRunDeps, "db" | "fingerprintKey">,
  actor: Actor,
  workspaceId: string,
  stamp: AccessStamp,
): Promise<boolean> {
  if (stamp.kind === "connection") {
    return hasFullConnectionAccess(deps.db, actor, {
      workspaceId,
      connectionId: stamp.connectionId,
    });
  }
  const today = await datasetAccessDecision(deps.db, actor, {
    workspaceId,
    datasetId: stamp.datasetId,
    columns: "published",
  });
  // It is looked at after deciding, as on running: if the dataset is still there, the decision was
  // taken with its policy.
  const [still] = await deps.db
    .select({ id: dataset.id, connectionId: dataset.connectionId })
    .from(dataset)
    .where(and(eq(dataset.id, stamp.datasetId), eq(dataset.workspaceId, workspaceId)));
  // What belongs to a dataset that reads from others is not saved to deliver later.
  if (!still || still.connectionId === null) return false;
  return decisionKey(deps.fingerprintKey, today) === stamp.key;
}

/**
 * Stops in the source a job nobody is going to collect. The queue asks for it (task 11) when a
 * query that already launched its job is closed without reaching the source in that call: whoever
 * asked for it lost the permission or access, or the dataset was deleted. Without this the job goes
 * on in the source up to its own time, and there are sources that charge for what they read.
 *
 * It neither reads nor delivers anything, so it carries no access decision or actor: it is the
 * server stopping something it launched itself. What fails is noted with the error class, without
 * its message, and is not thrown: the query is already closed.
 */
export async function stopSourceJob(
  deps: QueryRunDeps,
  target: { workspaceId: string; connectionId: string; ticket: JobTicket },
  timeoutMs: number,
): Promise<boolean> {
  try {
    const { session } = await withinTime(
      timeoutMs,
      undefined,
      (signal) =>
        openConnectionSession(
          { ...deps, log: deps.logger },
          { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
        ),
      (late) => {
        void closeWithin(late.session, CLOSE_GRACE_MS);
      },
    );
    try {
      if (session.stop === undefined) return false;
      await withinTime(
        timeoutMs,
        undefined,
        (signal) => session.stop?.(target.ticket, { signal }) ?? Promise.resolve(),
        () => {},
      );
      return true;
    } finally {
      await closeWithin(session, CLOSE_GRACE_MS);
    }
  } catch (error) {
    deps.logger.warn("query.job.stop_failed", {
      workspaceId: target.workspaceId,
      connectionId: target.connectionId,
      errorClass: sourceErrorClass(error) ?? (isAppError(error) ? error.code : "internal"),
    });
    return false;
  }
}
