/**
 * The materialization store (ADR 0033): where the rows of the sources that do not run queries
 * (files, spreadsheets, APIs) are copied to query them with SQL.
 *
 * It is one more installation adapter: this is its contract, `postgres.ts` the usual implementation
 * (one schema per connection in the same database) and `describeMaterializationStoreConformance`
 * the suite every implementation passes. An embedded analytics engine is added as another
 * implementation, without touching whoever uses the store.
 *
 * The tables belong to the connection that loaded them, not to the workspace (ADR 0064): each
 * connection has its own place, just as an SQL connection has its database, and a connection does
 * not see another's place. What a dataset saves (ADR 0269) belongs to none: it lives in a place of
 * its own in the workspace.
 *
 * Two paths, with different credentials:
 * - Writing (`replaceTable`, `dropTable`, `dropConnection`) is done by the app with its own
 *   credential, with names it checks and values that travel apart from the text.
 * - Reading (`openSession`) is done by an isolated credential, one per connection, that can only
 *   read the tables of that connection. The SQL a person writes runs through there, so that
 *   credential is the guarantee: not even with a query built on purpose does it reach anything
 *   else.
 */
import type {
  CallOptions,
  Capability,
  Catalog,
  CommonType,
  ExecuteRequest,
  IntrospectRequest,
  QueryParam,
  ResultCursor,
  Row,
  SqlDialect,
} from "@mixto/connectors";
import type { DatabaseExecutor } from "@mixto/db";

/** A column of a table that is loaded: the name it is written with in the query and its type. */
export interface StoreColumn {
  readonly name: string;
  readonly type: CommonType;
}

/** A column as it was left in the store. */
export interface StoredColumn extends StoreColumn {
  /**
   * The type the store gave it: `bigint`, `timestamp with time zone`. It is to show it, and to know
   * whether dates and times are instants (`keepsInstants`).
   */
  readonly sourceType: string;
}

/** The rows of a load, in batches. Each row brings one value per column, in its common form. */
export type StoreRows = AsyncIterable<readonly Row[]> | Iterable<readonly Row[]>;

/**
 * Whose a store place is: a connection, and the workspace it belongs to. The place belongs to the
 * connection; the workspace goes along to find what was left from the previous format, in which the
 * tables belonged to the workspace (ADR 0064).
 */
export interface StoreOwner {
  readonly workspaceId: string;
  readonly connectionId: string;
}

/**
 * The place of a workspace's saved datasets (ADR 0269). It belongs to no connection: the copies of
 * all of them are gathered there, to be able to join them, and no connection session sees it.
 */
export interface SavedDatasetsOwner {
  readonly workspaceId: string;
  readonly savedDatasets: true;
}

/** Whose a store place is: a connection, or the saved datasets of a workspace. */
export type StorePlaceOwner = StoreOwner | SavedDatasetsOwner;

/** A copy that a chained dataset reads, and the columns it can see of it. */
export interface ReadingSource {
  /** The dataset of the copy. */
  readonly datasetId: string;
  /** The table of the copy in the place of the saved datasets. */
  readonly table: string;
  readonly columns: readonly string[];
}

/**
 * What a dataset that reads from others reads (ADR 0275): those columns of those copies, and
 * nothing else of the place of the saved datasets. It is not a place of its own: it is a narrower
 * read credential over it, one per dataset and per set of columns. It only serves to open a
 * session.
 */
export interface SavedReadingOwner {
  readonly workspaceId: string;
  /** The dataset that reads. */
  readonly readingOf: string;
  readonly sources: readonly ReadingSource[];
}

/** Whose a read session of the store is. */
export type SessionOwner = StorePlaceOwner | SavedReadingOwner;

/** A dataset that has read credentials in the store. */
export interface ReadingRef {
  readonly workspaceId: string;
  readonly datasetId: string;
}

export type ReplaceTableRequest = StorePlaceOwner & TableLoad;

export interface TableLoad {
  /**
   * The name it is written with in the query. It is created if it does not exist and replaced if it
   * does.
   */
  readonly table: string;
  readonly columns: readonly StoreColumn[];
  readonly rows: StoreRows;
  /** Rows it can have, at most. One more makes the load fail (`limit_exceeded`). */
  readonly maxRows?: number;
  /**
   * The most it can take up in the store, in bytes, with its indexes. It is measured while loading
   * and again on finishing: going over makes the load fail (`validation_failed`, reason
   * `table_too_large`) and the table is left as it was. With this, the result says how much it took
   * up.
   */
  readonly maxBytes?: number;
  /**
   * The name of a column that the store adds with the position of each row, from 1 and with an
   * index, to be able to return them in the order they arrived: a table keeps no order. It cannot
   * be that of another column, and it does not go in the result columns.
   */
  readonly positionColumn?: string;
  /**
   * The number of this load in the ledger (`materialization.load_id`), if the load is a ledger one.
   * The store notes it next to the table and only puts it if the row still names this load: if
   * another took the name while this one was running, it fails (`conflict`) and the table is left
   * as it was.
   */
  readonly loadId?: string;
  /**
   * What is checked of the load once it is whole and before anyone sees it (ADR 0307). If it fails,
   * the table is left as it was and its error comes out as is. It runs without any lock: the swap
   * waits for it, and whoever reads the previous table does not.
   */
  readonly check?: LoadCheck;
  /**
   * What the ledger does with the load (ADR 0069, "The account's step on loading"): leaving its
   * row `ready` with the columns, the row count, the time and the origin. The store runs it in the
   * same transaction in which it swaps the table, at the end and with the connection lock, and the
   * transaction is committed only if the step finishes. If it fails, the previous table is still
   * there, whole, and its error comes out as is. That way the table and the row never say different
   * things: either the whole previous load, or the whole new one.
   *
   * If the load is cancelled, or fails before swapping the table, the step does not run.
   *
   * An implementation that keeps the tables outside the ledger database cannot use a transaction
   * for this, and has to give the same in another way: that no table can be queried without its row
   * saying it is its own.
   */
  readonly account?: LoadAccountStep;
  /** Cancels the load. The table is left as it was. */
  readonly signal?: AbortSignal;
}

/** A check of a load (`TableLoad.check`). */
export interface LoadCheck {
  /** The most each statement can run. The signal of the load can cut it before. */
  readonly timeoutMs: number;
  readonly run: (loaded: LoadedTable) => Promise<void>;
}

/** A load already written that nobody sees yet, for whoever checks it. */
export interface LoadedTable {
  /** How a statement names it. The other tables of its place go by their name alone, quoted. */
  readonly from: string;
  readonly columns: readonly StoredColumn[];
  readonly rowCount: number;
  /**
   * Runs one read statement and delivers its rows in their common form, in memory. It runs with the
   * credential of the app, which sees more than this place: only statements the app writes, never
   * the text of a person.
   */
  read(sql: string, params?: readonly QueryParam[]): Promise<readonly Row[]>;
}

/**
 * What the ledger does when a load swaps the table. It receives the transaction of the swap and
 * what was left loaded.
 */
export type LoadAccountStep = (tx: DatabaseExecutor, loaded: ReplaceTableResult) => Promise<void>;

/**
 * What the ledger (`materialization`) does with the removal of a table: removing the row that
 * describes it and noting it. It receives the removal transaction.
 */
export type AccountStep = (tx: DatabaseExecutor) => Promise<void>;

export interface DropTableOptions {
  /**
   * What the ledger does with the removal (ADR 0069). The store runs it in the same transaction in
   * which it removes the table, after removing it and with the same lock a load puts its own with
   * (the one that first looks that the row still names it, `ReplaceTableRequest.loadId`). If it
   * fails, the table comes back, nothing changed and its error goes on as is. That way the row and
   * the table go together: a load that put its table earlier sees it removed with its row, and one
   * that arrives later no longer finds the row and puts nothing.
   *
   * An implementation that keeps the tables outside the ledger database cannot use a transaction
   * for this, and has to give the same in another way: that no load puts its table between the
   * removal and the ledger step.
   */
  readonly account?: AccountStep;
}

export interface ReplaceTableResult {
  readonly rowCount: number;
  readonly columns: readonly StoredColumn[];
  /** What the table takes up in the store, if the load set a cap (`maxBytes`). */
  readonly bytes?: number;
}

/**
 * A read-only session over the tables of a connection. It has the shape of the session of a
 * connector of the SQL family (`@mixto/connectors`), so the query engine uses it like any other. It
 * serves one call at a time and whoever opens it closes it.
 */
export interface StoreSession {
  /** The tables of the connection with their columns. The path of each one is just its name. */
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  /** Runs a read statement over the connection's tables and delivers the result in batches. */
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  /** Releases the connection. Calling it twice is not an error. */
  close(): Promise<void>;
}

export interface OpenSessionOptions {
  /** Stops waiting for the opening. */
  readonly signal?: AbortSignal;
}

export interface MaterializationStore {
  /** How queries over the store are written, as the engine needs it. */
  readonly dialect: SqlDialect;
  /** What a session knows how to do, as a connector's manifest would declare it. */
  readonly capabilities: readonly Capability[];

  /**
   * Loads a whole table and puts it in place of the previous one in one go: whoever queries sees
   * the previous one or the new one, never a half one. If the load fails or is cancelled, the
   * previous one stays.
   */
  replaceTable(request: ReplaceTableRequest): Promise<ReplaceTableResult>;
  /**
   * Deletes a table of the connection. Deleting one that does not exist is not an error. With
   * `account`, the ledger changes in the same transaction (see `DropTableOptions`).
   *
   * In the place of the saved datasets it does not wait for whoever reads the table: whoever reads
   * a copy to build another needs, with the read open, the same lock it is removed with here. If it
   * is being read, it fails (`table_busy`), nothing changes and the caller tries later.
   */
  dropTable(owner: StorePlaceOwner, table: string, options?: DropTableOptions): Promise<void>;
  /**
   * Opens a session that only reads the tables of that place. With a `SavedReadingOwner`, only the
   * columns it names; if one of those copies is no longer there, it fails (`saved_copy_gone`, with
   * the table in `table`).
   */
  openSession(owner: SessionOwner, options?: OpenSessionOptions): Promise<StoreSession>;
  /** Deletes the read credentials of a dataset that reads from others. It can be repeated. */
  dropReading(reading: ReadingRef): Promise<void>;
  /**
   * The datasets that have read credentials, to remove those of the ones that are no longer there.
   */
  listReading(): Promise<ReadingRef[]>;
  /**
   * Removes the read credentials that no longer read anything: those of columns or origins that the
   * dataset stopped naming, when the copies they read were deleted. Returns how many it removed.
   */
  dropIdleReadings(): Promise<number>;
  /**
   * Deletes everything of the connection in the store: its tables and its read credential. From
   * when it finishes, nothing opens or creates that connection's place again: a session asked for
   * later is rejected (`not_found`), also if it was asked before and arrives late. It can be
   * repeated.
   */
  dropConnection(owner: StoreOwner): Promise<void>;
  /**
   * The previous format, if the store had one (ADR 0064): the Postgres one has it, which kept the
   * tables per workspace. One born with today's format does not have it.
   */
  readonly legacy?: LegacyStoreFormat;
  /** Releases the connections it has open. */
  close(): Promise<void>;
}

/** What the conversion of a workspace's previous format did (ADR 0064). */
export interface LegacyConversion {
  /**
   * The tables that moved from the workspace's place to that of the connection that loaded them.
   */
  readonly moved: number;
  /**
   * Of those, the ones that replaced one the connection already had with that name: an instance
   * with the previous format left the workspace one later, with a whole load, and it is the one
   * that counts.
   */
  readonly replaced: number;
  /**
   * Those still in the workspace's place with another of the same name in their connection, without
   * being able to know which counts. Neither was touched: the connection reads its own until that
   * table is loaded again or removed.
   */
  readonly unsettled: number;
}

/** What the retirement of a workspace's previous place left. */
export type LegacyRetirement =
  /**
   * The previous place no longer has anything with an owner: its credential does not exist and, if
   * it was left empty, neither does its schema. What has no owner (`orphans`) stays, without a
   * credential to read it, and the retirement is noted with that. `removed` says whether it was
   * this call that retired it: of two at once, only one.
   */
  | { readonly retired: true; readonly orphans: number; readonly removed: boolean }
  /**
   * There is still some table with an owner in the workspace's place, or one of which it is not
   * known which of the two copies counts (`unsettled`): nothing was touched.
   */
  | { readonly retired: false; readonly pending: number };

/**
 * The reason of the error (`conflict`) of `convert` and `retire` when the previous code appeared
 * again in an already retired workspace: its role exists again, or there is in its schema something
 * that was not there on retiring it. Only an instance with the previous code does that, which
 * updating to this version requires stopping (ADR 0064). Neither copy is touched: whoever operates
 * decides it.
 */
export const LEGACY_REAPPEARED = "legacy_reappeared";

/**
 * What was seen of the previous code in an already retired workspace. It goes in the error's
 * `details`.
 */
export interface LegacyReappearance {
  /** The workspace role exists again. */
  readonly role: boolean;
  /** How many objects there are in the workspace schema that were not there on retiring it. */
  readonly tables: number;
}

/**
 * How the previous format is left behind, in which the tables belonged to the workspace (ADR 0064).
 * Each operation on a connection already moves its tables to their place first; this is for the
 * queue, which finishes what no one touched and retires what is left of the workspace. Everything
 * can be repeated and interrupted.
 */
export interface LegacyStoreFormat {
  /**
   * The workspaces whose previous place has not been retired yet, and the already retired ones
   * where the previous code appeared again.
   */
  workspaces(): Promise<string[]>;
  /**
   * Moves each table of the workspace's place to the connection that loaded it, according to the
   * ledger. In an already retired workspace nothing moves, and if the previous code appeared again,
   * it fails with `LEGACY_REAPPEARED` without touching anything.
   */
  convert(workspaceId: string): Promise<LegacyConversion>;
  /**
   * If in the workspace's place no table with an owner is left, removes its credential and, if it
   * was left empty, its schema, and notes the retirement. If any is left, it touches nothing. In an
   * already retired workspace where the previous code appeared again, it fails with
   * `LEGACY_REAPPEARED`.
   */
  retire(workspaceId: string): Promise<LegacyRetirement>;
}
