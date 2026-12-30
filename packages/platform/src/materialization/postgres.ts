/**
 * The materialization store in Postgres (ADR 0033 and 0064): in the same database as the app, one
 * schema per connection, and one read role per connection that can only read that schema. The tables
 * belong to the connection that loaded them: a file connection behaves like an SQL one, which has its
 * own database, and the database itself prevents one from reading another's tables.
 *
 * What lives in the database, with names that come from the connection and that no one types by hand:
 * - `mixto_data_c_<connection>`: the connection's tables. Their owner is the app's credential.
 * - `mixto_data_d_<workspace>`: what the workspace's datasets save (ADR 0269), with its own read
 *   role. No connection sees it, and it does not come from the previous format: nothing is converted
 *   towards there.
 * - `mixto_data_load`: where a load is built before putting it in place. The read role does not see
 *   it: no one reads a half-built table.
 * - `mixto_reader_<fingerprint>`: the connection's read role. It signs in with its own password,
 *   which the app derives from its secret and never stores, and can only read the tables of its
 *   schema. Its name carries a fingerprint of the connection and of the database, because roles
 *   belong to the whole server: two databases on the same server (a restored copy next to it, the
 *   test one) do not step on each other.
 *
 * Why a role with its own sign-in and not `SET ROLE` over the app's connection: what a query does
 * with `SET ROLE` can be undone by another query on the same connection (with
 * `set_config('role', ...)` inside the same statement, for example). A connection that signed in with
 * the read role has nothing to go back to.
 *
 * In addition, in `mixto_data_load` live two tables of the app that the read role does not reach:
 * - `mixto_lock`, with which instances order themselves among each other (one takes a row and the
 *   others wait), so no query can block the app by taking it;
 * - `mixto_gone`, the connections whose place was deleted: nothing creates it again (ADR 0064);
 * - `mixto_retired`, the workspaces whose previous-format place was retired (below).
 *
 * The app creates and maintains all of this on its own (`prepare`): it needs permission to create
 * roles. Without it, the store reports that it is not available and opens nothing. Every time it
 * prepares a connection, it checks in the database that the role is isolated (`isolationProblems`);
 * if it is not, it opens no session.
 *
 * **The previous format** (until ADR 0064): the tables belonged to the workspace, in
 * `mixto_data_<workspace>`, with one role per workspace. Before any operation on a connection, the
 * store moves to its schema the tables that the ledger (`materialization`) says are its own and that
 * are still in the workspace schema (`convertConnection`). The queue finishes what no one touched and
 * retires the workspace role and schema when nothing with an owner is left (`legacy.retire`).
 *
 * **Retired, it is not converted again** (the team's decision, 20 November 2026): updating to this
 * version requires stopping every instance with the previous code first. The retirement is noted, and
 * each table left in the workspace schema (unowned) carries a note in its comment. From then on
 * nothing passes from that schema to a connection. If the workspace role reappears, or a table
 * without the note appears there (both things only done by the previous code), the queue errors and
 * leaves it in the log, without touching either of the two copies (`legacy_reappeared`). Whoever
 * operates stops that instance, decides and deletes the mark; the queue goes back to the earlier
 * rules.
 *
 * A table of the workspace schema belongs to a connection only if its ledger row **finished a load**
 * (`refreshed_at`): a row carrying its name is not enough. A row that never loaded (a load that
 * failed, or that is halfway) does not take a table that was left there without a row, which may have
 * belonged to another connection. And what this code writes in a connection's place never leaves
 * behind a copy with the same name in the workspace schema: loading the table or removing it takes
 * that copy too.
 *
 * **Removing a table takes its row** (ADR 0069): `dropTable` runs, in the same transaction and with
 * the connection lock, the ledger step that the caller passes. That is why every store transaction
 * goes in `read committed`, whatever the database says (`begin`).
 *
 * **Loading a table notes its row** (ADR 0069, "The account's step on loading"): `replaceTable`
 * runs, at the end of the transaction that changes the table and with the same locks, the ledger step
 * the caller passes (the `ready` row with its columns, its count, its time and its origin). Both
 * things are committed or neither: if the process dies at any point, the whole previous load or the
 * whole new one remains, never the table of one with the row of another.
 *
 * **The load number goes with the table** (as its comment in the database): each table of a
 * connection's place says which ledger load wrote it, and a load only puts its table if the row still
 * names it. With that, if the conversion finds two copies with the same name (an instance with the
 * previous code loaded later into the workspace schema), it knows which one the row describes without
 * assuming which arrived last: if the row is ready with the number of the connection's table, the
 * workspace one is foreign and is not touched; if it is ready with another, that load was finished by
 * the previous code, its table is the workspace one and it replaces the earlier one.
 */
import { createHash, createHmac } from "node:crypto";
import type { Capability, CommonValue, SqlDialect } from "@mixto/connectors";
import { POSTGRES_FORMULAS, SourceError } from "@mixto/connectors";
import {
  AppError,
  createLogger,
  isAppError,
  isUuid,
  type Logger,
  uuidv7,
  uuidv7Time,
} from "@mixto/core";
import { schema as accountSchema, createUnlessPresent, withQueryDeadline } from "@mixto/db";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import { isolationProblems, type Queryable } from "./isolation";
import { checkColumns, checkTableName } from "./names";
import { sqlStateOf, toStoreError } from "./postgres-errors";
import { beginRead, createStoreSession, quoteIdent as q } from "./postgres-session";
import {
  columnsOf,
  createRowConverter,
  doesNotFit,
  INSTANT,
  isInstant,
  LOCAL_DATETIME,
  RAW_TEXT_TYPES,
  rejectedValue,
  STORAGE,
  type StorageType,
  storageText,
} from "./postgres-values";
import { type AcquiredReaderClient, createReaderPool } from "./reader-pool";
import { scramVerifier } from "./scram";
import {
  type DropTableOptions,
  LEGACY_REAPPEARED,
  type LegacyConversion,
  type LegacyReappearance,
  type LegacyRetirement,
  type LegacyStoreFormat,
  type LoadCheck,
  type LoadedTable,
  type MaterializationStore,
  type OpenSessionOptions,
  type ReadingRef,
  type ReplaceTableRequest,
  type ReplaceTableResult,
  type SavedDatasetsOwner,
  type SavedReadingOwner,
  type SessionOwner,
  type StoreColumn,
  type StoredColumn,
  type StoreOwner,
  type StorePlaceOwner,
  type StoreRows,
  type StoreSession,
} from "./types";

/** The prefix of the store schemas. No other object of the database starts like that. */
export const STORE_SCHEMA_PREFIX = "mixto_data_";
/** Where loads are built. */
export const LOAD_SCHEMA = `${STORE_SCHEMA_PREFIX}load`;
/**
 * The prefix of the connection schemas. It carries `c_` so as never to match one of the previous
 * format (`mixto_data_` and 32 hexadecimal digits) or that of the loads.
 */
export const CONNECTION_SCHEMA_PREFIX = `${STORE_SCHEMA_PREFIX}c_`;
/** The prefix of the saved dataset schemas: one per workspace (ADR 0269). */
export const SAVED_SCHEMA_PREFIX = `${STORE_SCHEMA_PREFIX}d_`;
/** The schemas of the previous format: one per workspace, with its identifier without hyphens. */
export const LEGACY_SCHEMA_PATTERN = /^mixto_data_[0-9a-f]{32}$/;
/** The prefix of the read roles. */
export const READER_ROLE_PREFIX = "mixto_reader_";
/**
 * The table with which the app instances order themselves among each other: one row per thing
 * taken. It lives where loads are built, which the read role does not reach.
 */
export const LOCK_TABLE = "mixto_lock";
/** The connections whose place was deleted. It lives next to the lock one. */
export const GONE_TABLE = "mixto_gone";
/** The workspaces whose previous-format place was retired. It lives next to the lock one. */
export const RETIRED_TABLE = "mixto_retired";
/**
 * The note that retirement leaves in the comment of each table that stays in the workspace schema
 * (unowned). The previous code does not comment tables: someone put one without the note there
 * later. It goes in the comment and not by the number of each object (`oid`) because a database
 * restored from a backup keeps the comments and not the numbers.
 */
export const RETIRED_NOTE = "mixto/materialization-retired/v1";
/** What is taken to prepare or delete a connection's place: roles belong to the whole server. */
const STORE_LOCK = "store";
/**
 * The lock of a connection. It carries a prefix: that of the workspace is its identifier alone, as
 * the previous code takes it when changing or removing a table of the workspace, and the conversion
 * takes it too so as not to cross with an instance still running that code.
 */
const connectionLock = (connectionId: string) => `connection/${connectionId}`;

/** The lock of the place of a workspace's saved datasets. */
const savedLock = (workspaceId: string) => `saved/${workspaceId}`;

const LOAD_TABLE = /^l_[0-9a-f]{32}$/;
/** A load left halfway (the process crashed) is deleted past this time. */
const STALE_LOAD_MS = 24 * 60 * 60 * 1000;
/** How often abandoned loads are looked for, at most. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;
/** How often a connection's place is prepared and checked again. */
const RECHECK_EVERY_MS = 60 * 60 * 1000;
/** How many rows and how many bytes (approximate) go in each insert. */
const CHUNK_ROWS = 5000;
const CHUNK_BYTES = 8 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * How long the app waits for a lock or for a table: the table swap, for the queries reading the
 * previous one to finish; preparing, for another instance that is preparing.
 */
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
/** How long the conversion that goes before a catalog read waits, at most. */
const CATALOG_CONVERT_TIMEOUT_MS = 30_000;
/** The longest deadline a timer accepts, in milliseconds (almost 25 days). */
const MAX_TIMER_MS = 2_147_483_647;

const ROLE_COMMENT =
  "Mixto Lab: lectura aislada del almacen de materializacion de una conexion. La crea y la mantiene la app; no se toca a mano.";

/** The names a column cannot have: the system columns of every table. */
const SYSTEM_COLUMNS = new Set(["tableoid", "xmin", "cmin", "xmax", "cmax", "ctid"]);
/**
 * A table cannot start with `pg_`: the system catalog is searched before the connection's schema,
 * and a `pg_class` table of the connection would never be read.
 */
const isReservedTable = (name: string) => name.startsWith("pg_");
const isReservedColumn = (name: string) => SYSTEM_COLUMNS.has(name);

/** What the conversion of a connection did. */
type ConnectionConversion = Pick<LegacyConversion, "moved" | "replaced">;

/** Where a connection lives in the store. */
export interface StorePlace {
  readonly schema: string;
  readonly role: string;
}

export interface PostgresMaterializationStore extends MaterializationStore {
  /** The schema and role of a place. For whoever operates the installation and for tests. */
  placeOf(owner: StorePlaceOwner): Promise<StorePlace>;
  /** The schema and role of a workspace in the previous format. */
  legacyPlaceOf(workspaceId: string): Promise<StorePlace>;
  /**
   * The previous format: one schema and one role per workspace. `convert` moves each table,
   * connection by connection, the same as each operation on a connection does on its own. `retire`
   * takes every permission from the previous role and deletes it, and deletes the schema if it was
   * left empty; an unowned table (without a ledger row) is not deleted: it stays where it is,
   * without a role to read it and with the retirement note. The retirement is noted: from then on,
   * if the previous code reappears, `convert` and `retire` fail (`legacy_reappeared`) without
   * touching anything.
   */
  readonly legacy: LegacyStoreFormat;
}

export interface PostgresMaterializationStoreOptions {
  /** The app's pool: the store is loaded and maintained with its credential. */
  readonly pool: Pool;
  /**
   * The database address. The read roles sign in through the same one, with their name and password.
   */
  readonly databaseUrl: string;
  /** The secret from which the read role passwords are derived. At least 32 bytes. */
  readonly roleSecret: Uint8Array;
  /** Open connections at most among all the store's read roles. */
  readonly readerPoolMax?: number;
  /**
   * Connections of that cap a single workspace can have (ADR 0114). Without a value, none is limited:
   * whoever builds the app's store gives it half (`MATERIALIZATION_POOL_MAX_PER_SPACE`).
   */
  readonly readerPoolMaxPerSpace?: number;
  /** How long the app waits for a lock or for a table, in milliseconds. */
  readonly lockTimeoutMs?: number;
  readonly logger?: Logger;
  /** The clock. For tests. */
  readonly now?: () => number;
}

/** The key of the role passwords, derived from the installation secret. */
export function materializationRoleSecret(authSecret: string): Uint8Array {
  return new Uint8Array(
    createHash("sha256").update(`mixto/materialization-role/v1:${authSecret}`).digest(),
  );
}

function unavailable(problem: string): AppError {
  return new AppError("config_invalid", "The materialization store is not available", {
    details: { reason: "store_unavailable", problem },
  });
}

function notIsolated(): AppError {
  return new AppError("config_invalid", "The materialization store is not isolated", {
    details: { reason: "store_not_isolated" },
  });
}

/** The connection no longer has a place in the store: it was deleted (`dropConnection`). */
function connectionGone(): AppError {
  return new AppError("not_found", "The connection is not in the materialization store", {
    details: { reason: "connection_removed" },
  });
}

/**
 * The previous code reappeared in an already retired workspace: its role exists again, or there is
 * in its schema a table that was not there on retiring it. Nothing was touched (ADR 0064).
 */
function reappeared(workspaceId: string, seen: LegacyReappearance): AppError {
  return new AppError("conflict", "The previous store format reappeared in a retired workspace", {
    details: { reason: LEGACY_REAPPEARED, workspaceId, role: seen.role, tables: seen.tables },
  });
}

function checkId(
  id: string,
  reason: "invalid_workspace" | "invalid_connection" | "invalid_load" | "invalid_dataset",
): string {
  if (!isUuid(id)) {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason },
    });
  }
  return id.toLowerCase();
}

/** Another load took the name while this one was running: the table of this one is not put in. */
function superseded(): AppError {
  return new AppError("conflict", "The load is no longer the current one of its table", {
    details: { reason: "loading" },
  });
}

function checkWorkspaceId(workspaceId: string): string {
  return checkId(workspaceId, "invalid_workspace");
}

/** Checks whose the place is and leaves it in lowercase, the form in which everything is named. */
function checkOwner(owner: StoreOwner): StoreOwner {
  if (owner === null || typeof owner !== "object") {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason: "invalid_connection" },
    });
  }
  return {
    workspaceId: checkWorkspaceId(owner.workspaceId),
    connectionId: checkId(owner.connectionId, "invalid_connection"),
  };
}

/** Whether the place is that of a workspace's saved datasets, and not that of a connection. */
const isSaved = (owner: StorePlaceOwner): owner is SavedDatasetsOwner => "savedDatasets" in owner;

/** The same as `checkOwner`, for either of the two places. */
function checkPlaceOwner(owner: StorePlaceOwner): StorePlaceOwner {
  if (owner === null || typeof owner !== "object" || !isSaved(owner)) return checkOwner(owner);
  // A place belongs to a connection or to the workspace's datasets, never to both.
  if (owner.savedDatasets !== true || "connectionId" in owner) {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason: "invalid_place" },
    });
  }
  return { workspaceId: checkWorkspaceId(owner.workspaceId), savedDatasets: true };
}

const isReading = (owner: SessionOwner): owner is SavedReadingOwner =>
  owner !== null && typeof owner === "object" && "readingOf" in owner;

const invalidPlace = (): AppError =>
  new AppError("validation_failed", "The store owner is not valid", {
    details: { reason: "invalid_place" },
  });

/** Checks what a chained dataset reads and orders it: the credential is named from this. */
function checkReadingOwner(owner: SavedReadingOwner): SavedReadingOwner {
  if ("connectionId" in owner || "savedDatasets" in owner) throw invalidPlace();
  if (!Array.isArray(owner.sources) || owner.sources.length === 0) throw invalidPlace();
  const sources = owner.sources.map((source) => {
    checkTableName(source.table, isReservedTable);
    checkColumns(
      source.columns.map((name: string) => ({ name, type: "text" as const })),
      isReservedColumn,
    );
    return {
      datasetId: checkId(source.datasetId, "invalid_dataset"),
      table: source.table,
      columns: [...source.columns].sort(),
    };
  });
  if (new Set(sources.map((source) => source.datasetId)).size !== sources.length) {
    throw invalidPlace();
  }
  return {
    workspaceId: checkWorkspaceId(owner.workspaceId),
    readingOf: checkId(owner.readingOf, "invalid_dataset"),
    sources: sources.sort((a, b) => (a.datasetId < b.datasetId ? -1 : 1)),
  };
}

/** The beginning of the note of the read credentials of a chained dataset. */
const READING_NOTE = "Mixto Lab: lectura de un dataset encadenado ";
const READING_NOTE_END = ". La crea y la mantiene la app; no se toca a mano.";

/** A copy that a chained dataset was going to read is no longer there: there is a newer one. */
const copyGone = (table: string): AppError =>
  new AppError("conflict", "A copy this dataset reads is no longer there", {
    details: { reason: "saved_copy_gone", table },
  });

/** The lock of a place. It also serves as a key to remember that it was already prepared. */
const placeLock = (owner: StorePlaceOwner): string =>
  isSaved(owner) ? savedLock(owner.workspaceId) : connectionLock(owner.connectionId);

/** The load takes up more than it was allowed. */
function tooLarge(maxBytes: number): AppError {
  return new AppError("validation_failed", "The table takes more space than allowed", {
    details: { reason: "table_too_large", maxBytes },
  });
}

/** The rows of a load, as batches asked for one at a time. */
function batchesOf(rows: StoreRows): AsyncIterator<readonly (readonly CommonValue[])[]> {
  if (Symbol.asyncIterator in rows) return rows[Symbol.asyncIterator]();
  const sync = rows[Symbol.iterator]();
  return {
    next: async () => sync.next(),
    return: async () => sync.return?.() ?? { done: true, value: undefined },
  };
}

/** How long to wait for the server to stop the check of a cancelled load. */
const CHECK_CANCEL_MS = 5000;

/** Whether a work ended, well or badly, within that time. */
function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    work.then(done, done);
  });
}

/** Waits for something without ceasing to listen for cancellation. */
async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  onLate: (value: T) => void,
): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    // The work already started: what it brings is released, and its failure is not left unowned.
    work.then(onLate, () => {});
    throw signal.reason;
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      // What arrives after cancellation is released.
      work.then(onLate, () => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

const isAuthFailure = (error: unknown) => {
  const state = sqlStateOf(error);
  return state === "28P01" || state === "28000";
};

/** True if the schema has a table with that name. */
async function hasTable(db: Queryable, schema: string, table: string): Promise<boolean> {
  const found = await db.query(
    `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
    [schema, table],
  );
  return (found.rowCount ?? 0) > 0;
}

async function hasSchema(db: Queryable, schema: string): Promise<boolean> {
  const found = await db.query("select 1 from pg_namespace where nspname = $1", [schema]);
  return (found.rowCount ?? 0) > 0;
}

async function hasRole(db: Queryable, role: string): Promise<boolean> {
  const found = await db.query("select 1 from pg_roles where rolname = $1", [role]);
  return (found.rowCount ?? 0) > 0;
}

/**
 * When a ledger row owns the table of the previous schema that carries its name: when some load
 * finished. The previous format put the table and then noted the time, so every table it left has
 * its row with `refreshed_at`. A row without that time never loaded anything: the table with that
 * name is not its own (it was left from before, without a row), and is not handed to it.
 */
const LOADED = "m.refreshed_at is not null";

/**
 * When that table of the previous schema has to move over: its row finished a load and, if the
 * connection already has one with that name, the row does not describe that one but the workspace
 * one. The row describes the connection's when it is not ready (an unfinished load describes
 * nothing new) or when its load number is the one the connection's table has noted.
 */
const PENDING = `${LOADED} and not exists (
  select 1 from pg_class k join pg_namespace kn on kn.oid = k.relnamespace
  where kn.nspname = '${CONNECTION_SCHEMA_PREFIX}' || replace(m.connection_id::text, '-', '')
    and k.relname = m.table_name and k.relkind in ('r', 'p')
    and (m.status <> 'ready' or m.load_id is null
         or obj_description(k.oid, 'pg_class') is null
         or obj_description(k.oid, 'pg_class') = m.load_id::text))`;

/**
 * When it cannot be known which of the two copies counts: the connection has one with that name and
 * the row is not ready (taking the name for a load overwrites the number of the previous one), or
 * the connection's table carries no noted number. Nothing is moved or replaced there: the
 * connection goes on reading its own, the workspace one is left whole, and it is reported
 * (`materialization.legacy_unsettled`).
 */
const UNSETTLED = `${LOADED} and exists (
  select 1 from pg_class k join pg_namespace kn on kn.oid = k.relnamespace
  where kn.nspname = '${CONNECTION_SCHEMA_PREFIX}' || replace(m.connection_id::text, '-', '')
    and k.relname = m.table_name and k.relkind in ('r', 'p')
    and (m.status <> 'ready' or m.load_id is null
         or obj_description(k.oid, 'pg_class') is null))`;

/**
 * What is noted on a table that moved over from the previous format without its row saying which
 * load wrote it (the row was not ready). It is not the number of any load: if the row is later left
 * ready with one, that load was finished by the previous code.
 */
const UNKNOWN_LOAD = "sin-numero";

/**
 * The tables of a workspace's previous schema that the ledger says belong to this connection. The
 * ledger (`materialization`, ADR 0033) lives in the same database: it is what says whose each table
 * is, and the conversion has no other way to know it.
 */
const LEGACY_OWNED_SQL = `
select c.relname::text as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1 and c.relkind in ('r', 'p')
  and exists (select 1 from materialization m
              where m.workspace_id = $2 and m.connection_id = $3 and m.table_name = c.relname::text
                and ${PENDING})
order by 1`;

/**
 * How many tables of a workspace's previous schema have to move to their owner, of how many it
 * cannot be known, and how many things there are in total.
 */
const LEGACY_LEFT_SQL = `
select count(*) filter (where c.relkind in ('r', 'p') and exists (
         select 1 from materialization m
         where m.workspace_id = $2 and m.table_name = c.relname::text and ${PENDING}))::int as owned,
       count(*) filter (where c.relkind in ('r', 'p') and exists (
         select 1 from materialization m
         where m.workspace_id = $2 and m.table_name = c.relname::text and ${UNSETTLED}))::int as unsettled,
       count(*)::int as total
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1`;

/** The connections with some table in a workspace's previous schema. */
const LEGACY_OWNERS_SQL = `
select distinct m.connection_id::text as id
from pg_class c join pg_namespace n on n.oid = c.relnamespace
join materialization m on m.workspace_id = $2 and m.table_name = c.relname::text and ${PENDING}
where n.nspname = $1 and c.relkind in ('r', 'p')
order by 1`;

export function createPostgresMaterializationStore(
  options: PostgresMaterializationStoreOptions,
): PostgresMaterializationStore {
  const { pool, databaseUrl, roleSecret } = options;
  if (roleSecret.length < 32) throw new Error("The role secret must have at least 32 bytes");
  const logger = options.logger ?? createLogger();
  const now = options.now ?? Date.now;
  const readerPoolMax = Math.max(1, Math.floor(options.readerPoolMax ?? 10));
  const readerPoolMaxPerSpace = Math.min(
    readerPoolMax,
    Math.max(1, Math.floor(options.readerPoolMaxPerSpace ?? readerPoolMax)),
  );
  const lockTimeoutMs = Math.max(1, Math.floor(options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS));
  const readerBase = parseIntoClientConfig(databaseUrl);

  let databaseName: Promise<string> | undefined;
  /** Each place prepared and checked, by the name of its lock. */
  const prepared = new Map<string, { at: number; place: Promise<StorePlace> }>();
  /** The conversion of each connection, by connection identifier. */
  const converted = new Map<string, { at: number; done: Promise<ConnectionConversion> }>();
  let lastSweep = 0;
  let closed = false;

  const secretFor = (label: string, role: string) =>
    createHmac("sha256", roleSecret).update(`${label}\u0000${role}`).digest();
  const passwordOf = (role: string) => secretFor("password", role).toString("base64url");
  const verifierOf = (role: string) =>
    scramVerifier(passwordOf(role), secretFor("salt", role).subarray(0, 16));

  const readerPool = createReaderPool({
    baseConfig: readerBase,
    passwordOf,
    maxConnections: readerPoolMax,
    maxPerSpace: readerPoolMaxPerSpace,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    applicationName: "mixto-materialization-reader",
    logger,
  });

  const currentDatabase = (): Promise<string> => {
    databaseName ??= pool
      .query<{ name: string }>("select current_database() as name")
      .then((result) => result.rows[0]?.name ?? "")
      .catch((error: unknown) => {
        databaseName = undefined;
        throw error;
      });
    return databaseName;
  };

  const roleOf = (label: string, database: string, id: string) =>
    `${READER_ROLE_PREFIX}${createHash("sha256")
      .update(`${label}\u0000${database}\u0000${id}`)
      .digest("hex")
      .slice(0, 24)}`;

  const placeOf = async (owner: StorePlaceOwner): Promise<StorePlace> => {
    const checked = checkPlaceOwner(owner);
    const database = await currentDatabase();
    if (isSaved(checked)) {
      const { workspaceId } = checked;
      return {
        schema: `${SAVED_SCHEMA_PREFIX}${workspaceId.replaceAll("-", "")}`,
        role: roleOf("mixto/materialization-role/saved/v1", database, workspaceId),
      };
    }
    const { connectionId } = checked;
    return {
      schema: `${CONNECTION_SCHEMA_PREFIX}${connectionId.replaceAll("-", "")}`,
      // A label other than the workspace one: a connection's role is never named like that of a
      // workspace of the previous format, which the conversion deletes by its name.
      role: roleOf("mixto/materialization-role/connection/v1", database, connectionId),
    };
  };

  const savedSchemaOf = (workspaceId: string) =>
    `${SAVED_SCHEMA_PREFIX}${workspaceId.replaceAll("-", "")}`;

  /**
   * The role of a chained dataset comes from what it reads: if the columns it is allowed to see
   * change (one becomes hidden), it is another role, and the previous one is not used again.
   */
  const readingPlaceOf = async (owner: SavedReadingOwner): Promise<StorePlace> => {
    const database = await currentDatabase();
    const { workspaceId, readingOf, sources } = owner;
    const what = JSON.stringify([
      workspaceId,
      readingOf,
      sources.map((source) => [source.datasetId, source.columns]),
    ]);
    return {
      schema: savedSchemaOf(workspaceId),
      role: roleOf("mixto/materialization-role/reading/v1", database, what),
    };
  };

  const legacyPlaceOf = async (workspaceId: string): Promise<StorePlace> => {
    const id = checkWorkspaceId(workspaceId);
    const database = await currentDatabase();
    return {
      schema: `${STORE_SCHEMA_PREFIX}${id.replaceAll("-", "")}`,
      role: roleOf("mixto/materialization-role/v1", database, id),
    };
  };

  /**
   * How the app instances order themselves: each one takes a row of a table of its own
   * (`select … for update`) and releases it when its transaction ends. The standalone database
   * locks (`pg_advisory_lock`) are not used: anyone can take those, also a person's query, which
   * besides sees in `pg_locks` which ones the app has taken. A row of a table the read role does
   * not reach, no. All the same, it waits at most a deadline.
   *
   * They are always taken in the same order (the whole store, the workspace, the connection), so
   * two instances do not wait for each other.
   */
  const locks = `${q(LOAD_SCHEMA)}.${q(LOCK_TABLE)}`;
  const gone = `${q(LOAD_SCHEMA)}.${q(GONE_TABLE)}`;
  const retired = `${q(LOAD_SCHEMA)}.${q(RETIRED_TABLE)}`;
  let storeTables: Promise<void> | undefined;
  /**
   * Creates them if missing, outside any lock: the locks live in one of them. If another instance
   * creates them at the same time, it is decided by what was left, like the migration journal (ADR
   * 0180).
   */
  const createStoreTables = async (): Promise<void> => {
    await createUnlessPresent(pool, `create schema if not exists ${q(LOAD_SCHEMA)}`, {
      schema: q(LOAD_SCHEMA),
    });
    await createUnlessPresent(pool, `create table if not exists ${locks} (name text primary key)`, {
      relation: locks,
    });
    await createUnlessPresent(
      pool,
      `create table if not exists ${gone} (connection_id uuid primary key, removed_at timestamptz not null default now())`,
      { relation: gone },
    );
    await createUnlessPresent(
      pool,
      `create table if not exists ${retired} (workspace_id uuid primary key, retired_at timestamptz not null default now())`,
      { relation: retired },
    );
  };
  const ensureStoreTables = (): Promise<void> => {
    storeTables ??= createStoreTables().catch((error: unknown) => {
      storeTables = undefined;
      throw error;
    });
    return storeTables;
  };
  /** Takes a row until the transaction ends. If it does not exist, it creates it. */
  const lock = async (client: PoolClient, name: string): Promise<void> => {
    for (;;) {
      await client.query(`insert into ${locks} (name) values ($1) on conflict do nothing`, [name]);
      const held = await client.query(`select 1 from ${locks} where name = $1 for update`, [name]);
      // If another transaction deleted the row while waiting, it is created again.
      if (held.rowCount === 1) return;
    }
  };
  /**
   * True if the connection's place was deleted. It is asked with its lock taken. That of the saved
   * datasets lives as long as the workspace: it is not deleted.
   */
  const isPlaceGone = async (client: PoolClient, owner: StorePlaceOwner): Promise<boolean> =>
    !isSaved(owner) && (await isGone(client, owner.connectionId));
  const isGone = async (client: PoolClient, connectionId: string): Promise<boolean> => {
    const found = await client.query(`select 1 from ${gone} where connection_id = $1`, [
      connectionId,
    ]);
    return (found.rowCount ?? 0) > 0;
  };
  /**
   * True if the retired table exists. It is asked before reading it so as not to create anything in
   * an installation that never used the store: without the table, no one was retired.
   */
  const hasRetiredTable = async (db: Queryable): Promise<boolean> => {
    const found = await db.query<{ present: boolean }>(
      "select to_regclass($1) is not null as present",
      [retired],
    );
    return found.rows[0]?.present === true;
  };
  /**
   * True if the workspace's previous place was already retired (`legacy.retire`). Only retirement
   * sets the mark and only whoever operates removes it, by hand.
   */
  const isRetired = async (db: Queryable, workspaceId: string): Promise<boolean> => {
    if (!(await hasRetiredTable(db))) return false;
    const found = await db.query(`select 1 from ${retired} where workspace_id = $1`, [workspaceId]);
    return (found.rowCount ?? 0) > 0;
  };
  /**
   * What the previous code left in an already retired workspace: whether its role exists again, and
   * how many tables there are in its schema without the retirement note. Only those of the app's
   * credential count, which is the one the previous code wrote with: a table that someone else put
   * by hand is not taken as its own.
   */
  const traceOf = async (db: Queryable, place: StorePlace): Promise<LegacyReappearance> => {
    const role = await hasRole(db, place.role);
    const found = await db.query<{ tables: number }>(
      `select count(*)::int as tables from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) = current_user
         and obj_description(c.oid, 'pg_class') is distinct from $2`,
      [place.schema, RETIRED_NOTE],
    );
    return { role, tables: found.rows[0]?.tables ?? 0 };
  };
  /**
   * True if the workspace's previous schema exists and was not retired: the only thing where the
   * conversion looks for tables. An installation born with today's format does not have it, and
   * that costs one query.
   */
  const legacyOpen = async (workspaceId: string, place: StorePlace): Promise<boolean> => {
    if (!(await hasSchema(pool, place.schema))) return false;
    return !(await isRetired(pool, workspaceId));
  };
  /**
   * Takes a saved copy to remove it, without waiting for whoever is reading it (ADR 0275). It is
   * called with the place lock taken, and whoever reads a copy to build another asks for that lock
   * with the read open: waiting for it here left both stuck without the database seeing it. If it
   * is being read, nothing changes and it is tried later.
   */
  const claimUnread = async (client: PoolClient, schema: string, table: string): Promise<void> => {
    const there = await client.query<{ present: boolean }>(
      "select to_regclass(format('%I.%I', $1::text, $2::text)) is not null as present",
      [schema, table],
    );
    if (there.rows[0]?.present !== true) return;
    try {
      await client.query(`lock table ${q(schema)}.${q(table)} in access exclusive mode nowait`);
    } catch (error) {
      if (sqlStateOf(error) !== "55P03") throw error;
      throw new AppError("conflict", "The table is being read", {
        details: { reason: "table_busy" },
      });
    }
  };
  /**
   * Opens an app transaction that waits at most the deadline for a lock or a table.
   *
   * Always in `read committed`, whatever the database or the role says (ADR 0069). What is decided
   * in here (whether the row still names a load, whether the connection was deleted) is read after
   * taking the lock, and has to see what whoever had it before committed. In `repeatable read` the
   * snapshot is taken with the first statement, which is the one that asks for the lock, before
   * waiting for it: a load would see a row that the removal already took out and would leave its
   * table without a row.
   */
  const begin = async (client: PoolClient) => {
    await client.query("begin isolation level read committed");
    await client.query(`set local lock_timeout = ${lockTimeoutMs}`);
  };

  /** Runs something in an app transaction, with the locks it is told, in that order. */
  const inTransaction = async <T>(
    names: readonly string[],
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => {
    await ensureStoreTables();
    const client = await pool.connect();
    try {
      await begin(client);
      for (const name of names) await lock(client, name);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  /**
   * The number of the load that wrote a table of a connection's place. It goes as the table's
   * comment: it changes with it in the same transaction and goes with it. Empty if the table does
   * not come from a ledger load.
   */
  const loadOf = async (
    db: Queryable,
    schema: string,
    table: string,
  ): Promise<{ exists: boolean; load: string | null }> => {
    const found = await db.query<{ load: string | null }>(
      `select obj_description(c.oid, 'pg_class') as load
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
      [schema, table],
    );
    const row = found.rows[0];
    return row === undefined ? { exists: false, load: null } : { exists: true, load: row.load };
  };
  /** Notes on the table the number of the load that wrote it, or the mark that it is not known. */
  const noteLoad = async (
    client: PoolClient,
    schema: string,
    table: string,
    loadId: string,
  ): Promise<void> => {
    // An already checked uuid or the fixed mark: it brings nothing to escape.
    await client.query(`comment on table ${q(schema)}.${q(table)} is '${loadId}'`);
  };

  /**
   * Moves a table of the workspace's previous schema to the connection's, if the ledger says it is
   * its own. All in one transaction, with the workspace lock (the one the previous code takes when
   * changing or removing a table) and the connection one: the owner is decided inside, with the
   * table still. Read earlier, an instance with the previous code could leave under that name the
   * table of another connection, and it would be moved to the wrong schema.
   *
   * `alter table … set schema` moves the table without copying a row: either it ends up in the new
   * schema with all of them, or it stays where it was.
   *
   * **If the connection already has one with that name**, the load number decides, which the
   * connection's table has noted (`loadOf`):
   * - the row is ready with that same number: it describes the connection's table. The workspace
   *   one is foreign (an old load that finished late, for example) and is not touched;
   * - the row is ready with another number: that load was not finished by this code, which notes
   *   its own on putting the table and only puts it if the row still names it. An instance with the
   *   previous code finished it, and its table is the workspace one: it replaces the connection's,
   *   in the same transaction;
   * - the row is not ready, or the connection's table carries no number (a database restored
   *   without comments): it cannot be known. Taking the name for a load overwrites the number of
   *   the previous one, so the row no longer says which of the two was the last to finish. Neither
   *   is touched: the connection goes on reading its own and the queue reports it
   *   (`legacy_unsettled`).
   *
   * With the workspace already retired nothing moves: whatever appears there was put by the
   * previous code, which should not be running, and whoever operates decides it
   * (`legacy_reappeared`).
   */
  const moveLegacyTable = (
    owner: StoreOwner,
    legacy: StorePlace,
    place: StorePlace,
    table: string,
  ): Promise<"moved" | "replaced" | "skipped"> =>
    inTransaction([owner.workspaceId, connectionLock(owner.connectionId)], async (client) => {
      if (await isGone(client, owner.connectionId)) return "skipped";
      if (await isRetired(client, owner.workspaceId)) return "skipped";
      if (!(await hasTable(client, legacy.schema, table))) return "skipped";
      const account = await client.query<{ status: string; load: string | null }>(
        `select m.status::text as status, m.load_id::text as load from materialization m
         where m.workspace_id = $1 and m.table_name = $2 and m.connection_id = $3 and ${LOADED}`,
        [owner.workspaceId, table, owner.connectionId],
      );
      const row = account.rows[0];
      if (row === undefined) return "skipped";
      // The number of the load the row describes, if it describes a finished one.
      const described =
        row.status === "ready" && row.load !== null && isUuid(row.load) ? row.load : null;
      await client.query(`create schema if not exists ${q(place.schema)}`);
      const current = await loadOf(client, place.schema, table);
      if (current.exists) {
        if (described === null || current.load === null || current.load === described) {
          return "skipped";
        }
        await client.query(`drop table ${q(place.schema)}.${q(table)}`);
      }
      await client.query(
        `alter table ${q(legacy.schema)}.${q(table)} set schema ${q(place.schema)}`,
      );
      await noteLoad(client, place.schema, table, described ?? UNKNOWN_LOAD);
      // The table takes its permissions with it: the previous role stops reading it, and the
      // connection one reads it if it already exists (if not, `prepare` gives it all those of its
      // schema on creating it).
      if (await hasRole(client, legacy.role)) {
        await client.query(`revoke all on ${q(place.schema)}.${q(table)} from ${q(legacy.role)}`);
      }
      if (await hasRole(client, place.role)) {
        await client.query(`grant select on ${q(place.schema)}.${q(table)} to ${q(place.role)}`);
      }
      return current.exists ? "replaced" : "moved";
    });

  /**
   * The locks to change or remove a table of a connection. If in the workspace's previous schema
   * there is one with that name, the workspace one goes too, which is the one that looks after that
   * schema (also for the previous code). It is looked at before opening the transaction, so as not
   * to make wait for the workspace whoever has nothing there, and is looked at again inside.
   */
  const tableLocks = async (
    owner: StoreOwner,
    legacy: StorePlace,
    table: string,
  ): Promise<string[]> =>
    (await hasTable(pool, legacy.schema, table))
      ? [owner.workspaceId, connectionLock(owner.connectionId)]
      : [connectionLock(owner.connectionId)];

  /**
   * Removes the copy left in the workspace's previous schema of a table that the connection loads
   * or removes, if the name is its own according to the ledger. That is how the previous format did
   * it (loading and removing deleted the table with that name) and that way no copy is left behind:
   * neither one that an instance with the previous code left after the conversion, nor one without
   * a row whose name this connection took. Without the workspace lock nothing is touched.
   *
   * With the workspace already retired, only one that was left on retiring is removed (it carries
   * the note): one without the note was put later by an instance with the previous code, and
   * whoever operates decides that one.
   */
  const dropLegacyCopy = async (
    client: PoolClient,
    locked: readonly string[],
    owner: StoreOwner,
    legacy: StorePlace,
    table: string,
  ): Promise<void> => {
    if (!locked.includes(owner.workspaceId)) return;
    const copy = await loadOf(client, legacy.schema, table);
    if (!copy.exists) return;
    if (copy.load !== RETIRED_NOTE && (await isRetired(client, owner.workspaceId))) return;
    const mine = await client.query(
      "select 1 from materialization where workspace_id = $1 and table_name = $2 and connection_id = $3",
      [owner.workspaceId, table, owner.connectionId],
    );
    if ((mine.rowCount ?? 0) === 0) return;
    await client.query(`drop table ${q(legacy.schema)}.${q(table)}`);
    logger.info("materialization.legacy_copy_dropped", { ...owner });
  };

  /** Moves to its schema the tables of a connection that are still in the workspace's one. */
  const convertConnection = async (owner: StoreOwner): Promise<ConnectionConversion> => {
    const legacy = await legacyPlaceOf(owner.workspaceId);
    if (!(await legacyOpen(owner.workspaceId, legacy))) return { moved: 0, replaced: 0 };
    const place = await placeOf(owner);
    const found = await pool.query<{ name: string }>(LEGACY_OWNED_SQL, [
      legacy.schema,
      owner.workspaceId,
      owner.connectionId,
    ]);
    let moved = 0;
    let replaced = 0;
    for (const { name } of found.rows) {
      const outcome = await moveLegacyTable(owner, legacy, place, name);
      if (outcome !== "skipped") moved += 1;
      if (outcome === "replaced") replaced += 1;
    }
    if (moved > 0) {
      logger.info("materialization.legacy_moved", { ...owner, tables: moved });
    }
    if (replaced > 0) {
      // An instance with the previous code reloaded a table that had already been moved: its load
      // is the one that counts, and it replaced the earlier one.
      logger.warn("materialization.legacy_replaced", { ...owner, tables: replaced });
    }
    return { moved, replaced };
  };

  /**
   * The conversion of a connection, done before any operation on it. It is repeated every so often,
   * like `prepare`: an instance with the previous code may have left something afterwards.
   */
  const ensureConverted = (owner: StoreOwner, again = false): Promise<ConnectionConversion> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const id = checkOwner(owner);
    const known = converted.get(id.connectionId);
    if (known && !again && now() - known.at < RECHECK_EVERY_MS) return known.done;
    const done = convertConnection(id).catch((error: unknown) => {
      const state = sqlStateOf(error);
      logger.error("materialization.convert_failed", {
        ...id,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      throw isAppError(error) ? error : unavailable("cannot_convert");
    });
    const entry = { at: now(), done };
    converted.set(id.connectionId, entry);
    done.catch(() => {
      if (converted.get(id.connectionId) === entry) converted.delete(id.connectionId);
    });
    return done;
  };

  /**
   * Before each read of a session: if in the workspace's previous schema there is something of this
   * connection, it moves first. `ready` already converts on preparing, but remembers it for an
   * hour, and during that time an instance with the previous code can load or reload a table there.
   * Without this the session would read the earlier load (or would not find the table) with the
   * ledger saying something else, and the result cache would store that under the fingerprint of
   * the new load. It is looked at on each read and not on opening the session, because whoever uses
   * the cache reads the fingerprint between the two (`query-run.ts`): if the fingerprint is already
   * that of the new load, that load is already in the database when it is looked at here, and what
   * is read is its own.
   *
   * It costs one catalog query per read, and nothing more as long as the workspace does not have
   * its previous schema: an installation born with this format never has it. With the schema
   * already retired, two more (whether the retired table exists, and the mark).
   *
   * It does not wait longer than the read deadline (`timeoutMs`), or after being cancelled: neither
   * for a connection of the app's pool nor for the conversion, which in turn waits at most the lock
   * deadline. What is left running ends on its own, in its transaction.
   */
  const convertBeforeRead = async (
    owner: StoreOwner,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<void> => {
    signal.throwIfAborted();
    const deadline = AbortSignal.timeout(
      Number.isFinite(timeoutMs) ? Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(timeoutMs))) : 1,
    );
    const either = AbortSignal.any([signal, deadline]);
    /** Starts a step only if there is still someone waiting for it: no promise is left loose. */
    const step = <T>(work: () => Promise<T>): Promise<T> => {
      either.throwIfAborted();
      return untilAborted(work(), either, () => {});
    };
    const pending = async (): Promise<boolean> => {
      const legacy = await legacyPlaceOf(owner.workspaceId);
      if (!(await legacyOpen(owner.workspaceId, legacy))) return false;
      const found = await pool.query(LEGACY_OWNED_SQL, [
        legacy.schema,
        owner.workspaceId,
        owner.connectionId,
      ]);
      return (found.rowCount ?? 0) > 0;
    };
    try {
      if (await step(pending)) await step(() => ensureConverted(owner, true));
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (deadline.aborted) throw new SourceError("timeout", "The query took too long");
      throw isAppError(error) ? error : toStoreError(error);
    }
  };

  /**
   * Prepares a place: the role (with its password), its schema and permissions, and the loads
   * schema. It can be run as many times as needed: it leaves everything the same. It grants again
   * the permissions that a restore loses (backups are restored without permissions) and then checks
   * that the role is isolated. A connection whose place was deleted is not prepared.
   */
  const prepare = async (owner: StorePlaceOwner): Promise<StorePlace> => {
    const place = await placeOf(owner);
    const { schema, role } = place;
    const database = await currentDatabase();
    const verifier = verifierOf(role);
    const failed = (error: unknown): AppError => {
      // If the tables the app orders itself with are no longer there (a restore), they are created
      // again in the next attempt.
      storeTables = undefined;
      const state = sqlStateOf(error);
      logger.error("materialization.prepare_failed", {
        ...owner,
        role,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      return unavailable(state === "42501" ? "cannot_create_roles" : "cannot_prepare");
    };
    try {
      await ensureStoreTables();
    } catch (error) {
      throw failed(error);
    }
    const client = await pool.connect();
    try {
      await begin(client);
      await lock(client, STORE_LOCK);
      await lock(client, placeLock(owner));
      if (await isPlaceGone(client, owner)) {
        await client.query("rollback");
        throw connectionGone();
      }
      if (!(await hasRole(client, role))) {
        await client.query(
          `create role ${q(role)} with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password '${verifier}'`,
        );
      } else {
        // Without touching the attributes that only a superuser changes: if someone gave them, the
        // check below finds it.
        await client.query(`alter role ${q(role)} with login password '${verifier}'`);
      }
      await client.query(`alter role ${q(role)} set default_transaction_read_only = on`);
      await client.query(`comment on role ${q(role)} is '${ROLE_COMMENT}'`);
      await client.query(`create schema if not exists ${q(schema)}`);
      await client.query(`create schema if not exists ${q(LOAD_SCHEMA)}`);
      await client.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
      await client.query(`grant select on all tables in schema ${q(schema)} to ${q(role)}`);
      const connect = await client.query<{ ok: boolean }>(
        "select has_database_privilege($1, current_database(), 'CONNECT') as ok",
        [role],
      );
      if (connect.rows[0]?.ok !== true) {
        await client.query(`grant connect on database ${q(database)} to ${q(role)}`);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      if (isAppError(error)) throw error;
      throw failed(error);
    } finally {
      client.release();
    }
    const problems = await isolationProblems(pool, {
      role,
      schema,
      isOtherStoreSchema: (name) => name.startsWith(STORE_SCHEMA_PREFIX) && name !== schema,
    });
    if (problems.length > 0) {
      logger.error("materialization.store_not_isolated", { ...owner, role, problems });
      throw notIsolated();
    }
    return place;
  };

  /** When the isolation of each credential of a chained dataset was checked. */
  const readingChecked = new Map<string, number>();

  /** Whether the credential can already read exactly what is asked of it. */
  const canRead = async (place: StorePlace, owner: SavedReadingOwner): Promise<boolean> => {
    if (!(await hasRole(pool, place.role))) return false;
    const tables = owner.sources.flatMap((s) => s.columns.map(() => s.table));
    const columns = owner.sources.flatMap((s) => s.columns);
    try {
      const found = await pool.query<{ ok: boolean }>(
        `select has_schema_privilege($1, $2, 'USAGE') and has_database_privilege($1, current_database(), 'CONNECT')
           and bool_and(coalesce(has_column_privilege($1, to_regclass(format('%I.%I', $2::text, t.tbl)), t.col, 'SELECT'), false)) as ok
         from unnest($3::text[], $4::text[]) as t(tbl, col)`,
        [place.role, place.schema, tables, columns],
      );
      return found.rows[0]?.ok === true;
    } catch (error) {
      // The schema does not exist yet: preparing says what is missing.
      if (sqlStateOf(error) === "3F000") return false;
      throw toStoreError(error);
    }
  };

  /**
   * The credential of a chained dataset: reading those columns of those copies, and checking it.
   * Permissions are only added: another session still reading the previous copy does not lose them,
   * and the retired copy takes them with it when deleted.
   */
  const prepareReading = async (place: StorePlace, owner: SavedReadingOwner): Promise<void> => {
    const { schema, role } = place;
    const database = await currentDatabase();
    const verifier = verifierOf(role);
    const note = `${READING_NOTE}${database}/${owner.workspaceId}/${owner.readingOf}${READING_NOTE_END}`;
    const failed = (error: unknown): AppError => {
      storeTables = undefined;
      const state = sqlStateOf(error);
      logger.error("materialization.prepare_failed", {
        workspaceId: owner.workspaceId,
        datasetId: owner.readingOf,
        role,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      return unavailable(state === "42501" ? "cannot_create_roles" : "cannot_prepare");
    };
    try {
      await ensureStoreTables();
    } catch (error) {
      throw failed(error);
    }
    const client = await pool.connect();
    try {
      await begin(client);
      await lock(client, STORE_LOCK);
      await lock(client, savedLock(owner.workspaceId));
      // With the place lock no copy is put or removed: what is there, stays.
      for (const source of owner.sources) {
        const found = await client.query<{ present: boolean }>(
          "select to_regclass(format('%I.%I', $1::text, $2::text)) is not null as present",
          [schema, source.table],
        );
        if (found.rows[0]?.present !== true) throw copyGone(source.table);
      }
      if (!(await hasRole(client, role))) {
        await client.query(
          `create role ${q(role)} with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password '${verifier}'`,
        );
      } else {
        await client.query(`alter role ${q(role)} with login password '${verifier}'`);
      }
      await client.query(`alter role ${q(role)} set default_transaction_read_only = on`);
      await client.query(`comment on role ${q(role)} is ${client.escapeLiteral(note)}`);
      await client.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
      for (const source of owner.sources) {
        await client.query(
          `grant select (${source.columns.map(q).join(", ")}) on ${q(schema)}.${q(source.table)} to ${q(role)}`,
        );
      }
      const connect = await client.query<{ ok: boolean }>(
        "select has_database_privilege($1, current_database(), 'CONNECT') as ok",
        [role],
      );
      if (connect.rows[0]?.ok !== true) {
        await client.query(`grant connect on database ${q(database)} to ${q(role)}`);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      if (isAppError(error)) throw error;
      throw failed(error);
    } finally {
      client.release();
    }
    const problems = await isolationProblems(pool, {
      role,
      schema,
      isOtherStoreSchema: (name) => name.startsWith(STORE_SCHEMA_PREFIX) && name !== schema,
      columnsInside: [...new Set(owner.sources.flatMap((source) => source.columns))],
    });
    if (problems.length > 0) {
      logger.error("materialization.store_not_isolated", {
        workspaceId: owner.workspaceId,
        datasetId: owner.readingOf,
        role,
        problems,
      });
      throw notIsolated();
    }
    readingChecked.set(role, now());
  };

  const openReading = async (
    requested: SavedReadingOwner,
    signal: AbortSignal | undefined,
  ): Promise<StoreSession> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const owner = checkReadingOwner(requested);
    const place = await untilAborted(readingPlaceOf(owner), signal, () => {});
    const ready = async (again: boolean): Promise<void> => {
      const checked = readingChecked.get(place.role);
      const fresh = checked !== undefined && now() - checked < RECHECK_EVERY_MS;
      if (!again && fresh && (await canRead(place, owner))) return;
      await prepareReading(place, owner);
    };
    await untilAborted(ready(false), signal, () => {});
    const connect = () => readerPool.acquire(place.role, signal, owner.workspaceId);
    let acquired: AcquiredReaderClient;
    try {
      acquired = await connect();
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!isAuthFailure(error)) throw toStoreError(error);
      await ready(true);
      try {
        acquired = await connect();
      } catch (again) {
        if (signal?.aborted) throw signal.reason;
        throw toStoreError(again);
      }
    }
    return createStoreSession(acquired.client, place.schema, acquired.release);
  };

  /** The note of each credential of a chained dataset of this database. */
  const readingRoles = async (): Promise<{ role: string; ref: ReadingRef }[]> => {
    const database = await currentDatabase();
    const prefix = `${READING_NOTE}${database}/`;
    const found = await pool.query<{ role: string; note: string }>(
      `select r.rolname as role, d.description as note
         from pg_roles r join pg_shdescription d on d.objoid = r.oid and d.classoid = 'pg_authid'::regclass
        where starts_with(r.rolname, $1) and starts_with(d.description, $2)`,
      [READER_ROLE_PREFIX, prefix],
    );
    return found.rows.flatMap(({ role, note }) => {
      const [workspaceId, datasetId] = note
        .slice(prefix.length, note.length - READING_NOTE_END.length)
        .split("/");
      return workspaceId && datasetId ? [{ role, ref: { workspaceId, datasetId } }] : [];
    });
  };

  /**
   * Removes a read credential, with what it was given. With `idleOnly`, only if it no longer reads
   * any column of any table: it is looked at with the workspace lock, so none that is being
   * prepared is taken halfway.
   */
  const dropReadingRole = async (
    role: string,
    workspaceId: string,
    idleOnly: boolean,
  ): Promise<boolean> => {
    const database = await currentDatabase();
    const schema = savedSchemaOf(workspaceId);
    try {
      await ensureStoreTables();
      return await inTransaction([STORE_LOCK, savedLock(workspaceId)], async (client) => {
        if (!(await hasRole(client, role))) return false;
        const there = await hasSchema(client, schema);
        if (idleOnly && there) {
          const reads = await client.query<{ reads: boolean }>(
            `select exists(
               select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = $1 and c.relkind = 'r'
                  and has_any_column_privilege($2, c.oid, 'SELECT')
             ) as reads`,
            [schema, role],
          );
          if (reads.rows[0]?.reads !== false) return false;
        }
        readingChecked.delete(role);
        await readerPool.evictRole(role);
        if (there) {
          await client.query(`revoke all on all tables in schema ${q(schema)} from ${q(role)}`);
          await client.query(`revoke all on schema ${q(schema)} from ${q(role)}`);
        }
        await client.query(`revoke all on database ${q(database)} from ${q(role)}`);
        await client.query(`drop role ${q(role)}`);
        return true;
      });
    } catch (error) {
      throw toStoreError(error);
    }
  };

  const dropReading = async (reading: ReadingRef): Promise<void> => {
    const workspaceId = checkWorkspaceId(reading.workspaceId);
    const datasetId = checkId(reading.datasetId, "invalid_dataset");
    for (const { role, ref } of await readingRoles()) {
      if (ref.workspaceId !== workspaceId || ref.datasetId !== datasetId) continue;
      await dropReadingRole(role, workspaceId, false);
    }
  };

  const dropIdleReadings = async (): Promise<number> => {
    let dropped = 0;
    for (const { role, ref } of await readingRoles()) {
      if (await dropReadingRole(role, ref.workspaceId, true)) dropped += 1;
    }
    return dropped;
  };

  /**
   * A converted place (that of a connection), prepared and checked. It is repeated every so often,
   * or when asked.
   */
  const ready = (owner: StorePlaceOwner, again = false): Promise<StorePlace> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const id = checkPlaceOwner(owner);
    const key = placeLock(id);
    const known = prepared.get(key);
    if (known && !again && now() - known.at < RECHECK_EVERY_MS) return known.place;
    const place = isSaved(id) ? prepare(id) : ensureConverted(id, again).then(() => prepare(id));
    const entry = { at: now(), place };
    prepared.set(key, entry);
    place.catch(() => {
      if (prepared.get(key) === entry) prepared.delete(key);
    });
    return place;
  };

  /** Deletes the loads left halfway long ago (a process that crashed while loading). */
  const sweep = async (): Promise<void> => {
    if (now() - lastSweep < SWEEP_EVERY_MS) return;
    lastSweep = now();
    try {
      const found = await pool.query<{ name: string }>(
        `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $1 and c.relkind = 'r'`,
        [LOAD_SCHEMA],
      );
      for (const { name } of found.rows) {
        if (!LOAD_TABLE.test(name)) continue;
        const hex = name.slice(2);
        const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        let startedAt: number;
        try {
          startedAt = uuidv7Time(id);
        } catch {
          continue;
        }
        if (now() - startedAt > STALE_LOAD_MS) {
          await pool.query(`drop table if exists ${q(LOAD_SCHEMA)}.${q(name)}`);
        }
      }
    } catch (error) {
      logger.warn("materialization.sweep_failed", {
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
    }
  };

  /**
   * Runs the check of a load before it comes into view (`TableLoad.check`), in a read-only
   * transaction with the settings of a store session: the values arrive the same as to the engine.
   *
   * If the load is cancelled, the server is asked to cancel the statement and the connection goes
   * back to the pool only when it answered. If it does not, the connection is discarded, and what was
   * running ends with the deadline of the statement.
   */
  const checkLoad = async (
    place: StorePlace,
    loaded: Omit<LoadedTable, "read">,
    check: LoadCheck,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    signal?.throwIfAborted();
    const client = await pool.connect();
    let discard: Error | undefined;
    const read = async (sql: string) => {
      signal?.throwIfAborted();
      const running = client.query<(string | null)[]>({
        text: sql,
        rowMode: "array",
        types: RAW_TEXT_TYPES,
      });
      try {
        const answer = await untilAborted(running, signal, () => {});
        return answer.rows.map(createRowConverter(columnsOf(answer.fields)));
      } catch (error) {
        if (!signal?.aborted) throw toStoreError(error);
        await cancelStatement(server);
        const answered = await settledWithin(running, CHECK_CANCEL_MS);
        if (!answered) discard = new Error("The check of the load did not stop");
        throw signal.reason;
      }
    };
    let server = 0;
    try {
      await client.query(beginRead(place.schema, check.timeoutMs));
      const own = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
      server = own.rows[0]?.pid ?? 0;
      await check.run({ ...loaded, read });
    } finally {
      if (discard === undefined) {
        await client.query("rollback").catch((error: unknown) => {
          discard = error instanceof Error ? error : new Error("The check was not undone");
        });
      }
      client.release(discard);
    }
  };
  /** Asks the server to stop what a connection is running. It never fails. */
  const cancelStatement = async (server: number): Promise<void> => {
    await pool.query("select pg_cancel_backend($1)", [server]).catch((error: unknown) => {
      logger.warn("materialization.check_cancel_failed", {
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
    });
  };

  const replaceTable = async (request: ReplaceTableRequest): Promise<ReplaceTableResult> => {
    const { table, signal, account, positionColumn, maxBytes } = request;
    const owner = checkPlaceOwner(request);
    const loadId =
      request.loadId === undefined ? undefined : checkId(request.loadId, "invalid_load");
    if (loadId !== undefined && isSaved(owner)) {
      // The load number belongs to the connections' ledger (`materialization`).
      throw new AppError("validation_failed", "The load is not valid", {
        details: { reason: "invalid_load" },
      });
    }
    checkTableName(table, isReservedTable);
    // The position of each row goes as one more column, at the end.
    const columns: readonly StoreColumn[] =
      positionColumn === undefined
        ? request.columns
        : [...request.columns, { name: positionColumn, type: "integer" }];
    checkColumns(request.columns, isReservedColumn);
    if (positionColumn !== undefined) checkColumns(columns, isReservedColumn);
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) {
      throw new AppError("validation_failed", "The size limit is not valid", {
        details: { reason: "invalid_max_bytes" },
      });
    }
    const maxRows = request.maxRows ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(maxRows) || maxRows < 0) {
      throw new AppError("validation_failed", "The row limit is not valid", {
        details: { reason: "invalid_max_rows" },
      });
    }
    signal?.throwIfAborted();
    const place = await ready(owner);
    await sweep();

    const loadName = `l_${uuidv7().replaceAll("-", "")}`;
    const staging = `${q(LOAD_SCHEMA)}.${q(loadName)}`;
    const loader = createLoader(columns);
    let created = false;
    /** The error of the check or of the ledger step goes on as is: it is the caller's. */
    let callerFailure: { readonly error: unknown } | undefined;
    const asCaller = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        callerFailure = { error };
        throw error;
      }
    };
    /** Whoever delivers the rows failed: their error goes on as is, it is not the store's. */
    let sourceFailed = false;
    const batches = batchesOf(request.rows);
    /**
     * The next batch, without ceasing to listen for cancellation even if the source does not
     * answer.
     */
    const nextBatch = async () => {
      try {
        return await untilAborted(batches.next(), signal, () => {});
      } catch (error) {
        if (!signal?.aborted) sourceFailed = true;
        throw error;
      }
    };
    try {
      let rowCount = 0;
      let bytes: number | undefined;
      /** Measures what was loaded against the cap, with its indexes and long values. */
      const measure = async () => {
        if (maxBytes === undefined) return;
        const size = await pool.query<{ bytes: string }>(
          "select pg_total_relation_size($1::regclass)::text as bytes",
          [staging],
        );
        bytes = Number(size.rows[0]?.bytes ?? 0);
        if (bytes > maxBytes) throw tooLarge(maxBytes);
      };
      const flush = async () => {
        const { sql, values, widened } = loader.take();
        if (!created) {
          await pool.query(`create table ${staging} (${loader.definition()})`);
          created = true;
        } else {
          // A column of dates and times empty until now, which turned out to be of instants.
          for (const index of widened) {
            const name = q(columns[index]?.name ?? "");
            await pool.query(
              `alter table ${staging} alter column ${name} type ${INSTANT.sourceType} using null`,
            );
          }
        }
        if (values !== undefined) await pool.query(`insert into ${staging} ${sql}`, values);
        await measure();
      };
      for (;;) {
        signal?.throwIfAborted();
        const next = await nextBatch();
        if (next.done) break;
        for (const row of next.value) {
          rowCount += 1;
          if (rowCount > maxRows) {
            throw new SourceError("limit_exceeded", "The source has more rows than allowed", {
              sourceMessage: `More than ${maxRows} rows`,
            });
          }
          loader.add(positionColumn === undefined ? row : [...row, rowCount], created);
          if (loader.full()) await flush();
        }
      }
      signal?.throwIfAborted();
      await flush();
      if (positionColumn !== undefined) {
        await pool.query(`create unique index on ${staging} (${q(positionColumn)})`);
        await measure();
      }
      await pool.query(`analyze ${staging}`);
      signal?.throwIfAborted();
      const legacyPlace = isSaved(owner) ? null : await legacyPlaceOf(owner.workspaceId);
      const swapLocks =
        isSaved(owner) || legacyPlace === null
          ? [placeLock(owner)]
          : await tableLocks(owner, legacyPlace, table);
      const loaded: ReplaceTableResult = {
        rowCount,
        columns: loader.stored().slice(0, request.columns.length),
        ...(bytes === undefined ? {} : { bytes }),
      };
      const { check } = request;
      if (check !== undefined) {
        const written = { from: staging, columns: loaded.columns, rowCount };
        const run = (table: LoadedTable) => asCaller(() => check.run(table));
        await checkLoad(place, written, { ...check, run }, signal);
        signal?.throwIfAborted();
      }
      await inTransaction(swapLocks, async (client) => {
        // The place may have been deleted while loading: the table is not put where no one would
        // remove it.
        if (await isPlaceGone(client, owner)) throw connectionGone();
        // A ledger load puts its table only if the row still names it. If another took the name
        // while this one was running, the other rules: this one does not leave a table that the row
        // does not describe, and the number each table has noted is always that of a load that was
        // the row's when putting it.
        if (loadId !== undefined && !isSaved(owner)) {
          const named = await client.query(
            "select 1 from materialization where workspace_id = $1 and table_name = $2 and connection_id = $3 and load_id = $4",
            [owner.workspaceId, table, owner.connectionId, loadId],
          );
          if ((named.rowCount ?? 0) === 0) throw superseded();
        }
        // This load replaces the table, wherever it is: also a copy in the workspace's previous
        // schema.
        if (!isSaved(owner) && legacyPlace !== null) {
          await dropLegacyCopy(client, swapLocks, owner, legacyPlace, table);
        }
        await client.query(`alter table ${staging} set schema ${q(place.schema)}`);
        await client.query(`drop table if exists ${q(place.schema)}.${q(table)}`);
        await client.query(`alter table ${q(place.schema)}.${q(loadName)} rename to ${q(table)}`);
        await client.query(`grant select on ${q(place.schema)}.${q(table)} to ${q(place.role)}`);
        if (loadId !== undefined) await noteLoad(client, place.schema, table, loadId);
        // The ledger row is up to date in this same transaction, with the same lock: both are
        // committed or neither (ADR 0069). It goes at the end, after the table swap, which is where
        // whoever reads it is waited for: the row is not held taken meanwhile.
        if (account !== undefined) {
          await asCaller(() => account(drizzle(client, { schema: accountSchema }), loaded));
        }
      });
      created = false;
      return loaded;
    } catch (error) {
      // The source is told that nothing more will be read, without waiting for it: it may not be
      // answering.
      if (!sourceFailed) batches.return?.().catch(() => {});
      if (callerFailure !== undefined && error === callerFailure.error) throw error;
      if (sourceFailed || (signal?.aborted && error === signal.reason)) throw error;
      const state = sqlStateOf(error);
      // A value the database did not accept for its type: an integer out of range, a year zero.
      if (state?.startsWith("22")) throw rejectedValue(state);
      throw toStoreError(error);
    } finally {
      if (created) {
        await pool.query(`drop table if exists ${staging}`).catch((error: unknown) => {
          logger.warn("materialization.cleanup_failed", {
            sourceMessage: error instanceof Error ? error.message : undefined,
          });
        });
      }
    }
  };

  /**
   * What is left of a workspace's previous place: whether it has its role and how many owned
   * tables.
   */
  const legacyLeft = async (
    db: Queryable,
    ws: string,
    place: StorePlace,
  ): Promise<{
    schema: boolean;
    role: boolean;
    owned: number;
    unsettled: number;
    total: number;
  }> => {
    const schema = await hasSchema(db, place.schema);
    const role = await hasRole(db, place.role);
    if (!schema) return { schema, role, owned: 0, unsettled: 0, total: 0 };
    const left = await db.query<{ owned: number; unsettled: number; total: number }>(
      LEGACY_LEFT_SQL,
      [place.schema, ws],
    );
    return {
      schema,
      role,
      owned: left.rows[0]?.owned ?? 0,
      unsettled: left.rows[0]?.unsettled ?? 0,
      total: left.rows[0]?.total ?? 0,
    };
  };

  /**
   * The workspace of a schema of the previous format (`mixto_data_` and its identifier without
   * hyphens).
   */
  const workspaceOfSchema = (name: string): string => {
    const hex = name.slice(STORE_SCHEMA_PREFIX.length);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };

  const legacy: LegacyStoreFormat = {
    async workspaces() {
      const schemas = await pool.query<{ name: string }>(
        `select nspname::text as name from pg_namespace where nspname ~ '^mixto_data_[0-9a-f]{32}$' order by 1`,
      );
      // It only reads: an installation that never used the store does not have the table, and it is
      // not created for it.
      const marks = (await hasRetiredTable(pool))
        ? await pool.query<{ id: string }>(
            `select workspace_id::text as id from ${retired} order by 1`,
          )
        : { rows: [] };
      const retiredIds = new Set(marks.rows.map((row) => row.id));
      const all = new Set<string>(retiredIds);
      for (const { name } of schemas.rows) {
        if (LEGACY_SCHEMA_PATTERN.test(name)) all.add(workspaceOfSchema(name));
      }
      const pending: string[] = [];
      for (const ws of [...all].sort()) {
        // Not retired: the queue converts and retires it.
        if (!retiredIds.has(ws)) {
          pending.push(ws);
          continue;
        }
        // Already retired: it only comes back if the previous code appeared again, so that the
        // queue says so. What was left unowned on retiring it does not bring it back.
        const seen = await traceOf(pool, await legacyPlaceOf(ws));
        if (seen.role || seen.tables > 0) pending.push(ws);
      }
      return pending;
    },

    async convert(workspaceId) {
      const ws = checkWorkspaceId(workspaceId);
      const place = await legacyPlaceOf(ws);
      if (await isRetired(pool, ws)) {
        // Nothing moves from an already retired schema. If the previous code wrote again, it is an
        // error that whoever operates has to see: neither of the two copies is touched.
        const seen = await traceOf(pool, place);
        if (seen.role || seen.tables > 0) throw reappeared(ws, seen);
        return { moved: 0, replaced: 0, unsettled: 0 };
      }
      if (!(await hasSchema(pool, place.schema))) return { moved: 0, replaced: 0, unsettled: 0 };
      const owners = await pool.query<{ id: string }>(LEGACY_OWNERS_SQL, [place.schema, ws]);
      let moved = 0;
      let replaced = 0;
      for (const { id } of owners.rows) {
        const done = await ensureConverted({ workspaceId: ws, connectionId: id }, true);
        moved += done.moved;
        replaced += done.replaced;
      }
      const { unsettled } = await legacyLeft(pool, ws, place);
      if (unsettled > 0) {
        // Two copies with the same name and nothing that says which counts: neither was touched.
        logger.warn("materialization.legacy_unsettled", { workspaceId: ws, tables: unsettled });
      }
      return { moved, replaced, unsettled };
    },

    async retire(workspaceId) {
      const ws = checkWorkspaceId(workspaceId);
      const place = await legacyPlaceOf(ws);
      const database = await currentDatabase();
      await readerPool.evictRole(place.role);
      try {
        return await inTransaction([STORE_LOCK, ws], async (client): Promise<LegacyRetirement> => {
          const left = await legacyLeft(client, ws, place);
          if (await isRetired(client, ws)) {
            const seen = await traceOf(client, place);
            if (seen.role || seen.tables > 0) throw reappeared(ws, seen);
            return { retired: true, orphans: left.total, removed: false };
          }
          // As long as there is an owned table left, or one of which it is not known which copy
          // counts, the place stays: the conversion still has something to do there.
          const pending = left.owned + left.unsettled;
          if (pending > 0) return { retired: false, pending };
          if (!left.schema && !left.role) return { retired: true, orphans: 0, removed: false };
          if (left.role) {
            // Without `drop owned`: it would delete whatever the role had in its name. Each
            // permission the previous format gave it is taken away; if it has something else, the
            // database does not let it be deleted and it is left in the log.
            if (left.schema) {
              await client.query(
                `revoke all on all tables in schema ${q(place.schema)} from ${q(place.role)}`,
              );
              await client.query(`revoke all on schema ${q(place.schema)} from ${q(place.role)}`);
            }
            await client.query(`revoke all on database ${q(database)} from ${q(place.role)}`);
            await client.query(`drop role ${q(place.role)}`);
          }
          // Without `cascade`: the schema is deleted only if it was left empty. What has no owner
          // stays, with the retirement note: whatever appears later without it was put by someone
          // else.
          if (left.schema && left.total === 0) {
            await client.query(`drop schema ${q(place.schema)}`);
          } else if (left.schema) {
            const kept = await client.query<{ name: string }>(
              `select c.relname::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = $1 and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) = current_user`,
              [place.schema],
            );
            for (const { name } of kept.rows) {
              // A fixed note: it brings nothing to escape.
              await client.query(
                `comment on table ${q(place.schema)}.${q(name)} is '${RETIRED_NOTE}'`,
              );
            }
          }
          await client.query(`insert into ${retired} (workspace_id) values ($1)`, [ws]);
          return { retired: true, orphans: left.total, removed: true };
        });
      } catch (error) {
        throw toStoreError(error);
      }
    },
  };

  const store: PostgresMaterializationStore = {
    dialect: POSTGRES_STORE_DIALECT,
    capabilities: POSTGRES_STORE_CAPABILITIES,
    placeOf,
    legacyPlaceOf,
    replaceTable,

    async dropTable(owner, table, dropOptions: DropTableOptions = {}) {
      const id = checkPlaceOwner(owner);
      checkTableName(table, isReservedTable);
      const { account } = dropOptions;
      // If the table is still in the workspace schema, it first moves to the connection's:
      // otherwise, the row would be deleted and the table would be left there, with no one to
      // remove it.
      if (!isSaved(id)) await ensureConverted(id);
      const { schema } = await placeOf(id);
      const legacyPlace = isSaved(id) ? null : await legacyPlaceOf(id.workspaceId);
      /** The ledger error goes on as is: it is the caller's, not the store's. */
      let accountFailure: { readonly error: unknown } | undefined;
      try {
        // Without preparing: removing never creates the place. If the schema no longer exists,
        // there is nothing to remove (the database says it as a notice, not as an error).
        const dropLocks =
          isSaved(id) || legacyPlace === null
            ? [placeLock(id)]
            : await tableLocks(id, legacyPlace, table);
        await inTransaction(dropLocks, async (client) => {
          // Also the copy there may be in the workspace's previous schema (one that did not move
          // because its row never loaded, or that an instance with the previous code left
          // afterwards): otherwise, it would be left there without a row, where no one removes it.
          // It goes before the ledger step, because it looks at the row.
          if (!isSaved(id) && legacyPlace !== null) {
            await dropLegacyCopy(client, dropLocks, id, legacyPlace, table);
          }
          if (isSaved(id)) await claimUnread(client, schema, table);
          await client.query(`drop table if exists ${q(schema)}.${q(table)}`);
          if (account === undefined) return;
          // The row goes with the table, in this transaction and with the connection lock, the same
          // one a load waits for to put its table (ADR 0069). It goes after removing the table,
          // which is where whoever reads it is waited for: the row is not held taken meanwhile.
          try {
            await account(drizzle(client, { schema: accountSchema }));
          } catch (error) {
            accountFailure = { error };
            throw error;
          }
        });
      } catch (error) {
        if (accountFailure !== undefined && error === accountFailure.error) throw error;
        throw toStoreError(error);
      }
    },

    dropReading,
    dropIdleReadings,
    async listReading() {
      const seen = new Map<string, ReadingRef>();
      for (const { ref } of await readingRoles())
        seen.set(`${ref.workspaceId}/${ref.datasetId}`, ref);
      return [...seen.values()];
    },

    async openSession(owner, sessionOptions: OpenSessionOptions = {}): Promise<StoreSession> {
      const { signal } = sessionOptions;
      if (isReading(owner)) return openReading(owner, signal);
      const id = checkPlaceOwner(owner);
      const place = await untilAborted(ready(id), signal, () => {});
      const connect = () => readerPool.acquire(place.role, signal, id.workspaceId);
      let acquired: AcquiredReaderClient;
      try {
        acquired = await connect();
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (!isAuthFailure(error)) throw toStoreError(error);
        // The password or the role changed from outside (another instance with another secret, a
        // database restored on another server, or the place was deleted): it is prepared again and
        // tried once more. If the place was deleted, preparing says so and creates nothing.
        await ready(id, true);
        try {
          acquired = await connect();
        } catch (again) {
          if (signal?.aborted) throw signal.reason;
          throw toStoreError(again);
        }
      }
      const session = createStoreSession(acquired.client, place.schema, acquired.release);
      // Saved datasets were born with this format: there is nothing to move to them before reading.
      if (isSaved(id)) return session;
      return {
        async introspect(request, call) {
          await convertBeforeRead(id, call.signal, CATALOG_CONVERT_TIMEOUT_MS);
          return session.introspect(request, call);
        },
        async execute(request, call) {
          await convertBeforeRead(id, call.signal, request.limits.timeoutMs);
          return session.execute(request, call);
        },
        close: () => session.close(),
      };
    },

    async dropConnection(owner) {
      const id = checkOwner(owner);
      // What is still in the workspace schema moves first to the connection's, which is deleted
      // whole.
      await ensureConverted(id, true);
      const { schema, role } = await placeOf(id);
      const database = await currentDatabase();
      prepared.delete(placeLock(id));
      converted.delete(id.connectionId);
      await readerPool.evictRole(role);
      try {
        await inTransaction([STORE_LOCK, connectionLock(id.connectionId)], async (client) => {
          await client.query(`drop schema if exists ${q(schema)} cascade`);
          if (await hasRole(client, role)) {
            await client.query(`revoke all on database ${q(database)} from ${q(role)}`);
            await client.query(`drop role ${q(role)}`);
          }
          // The mark goes with the deletion: a preparation that was waiting for this lock sees it
          // and does not create the role or the schema again.
          await client.query(
            `insert into ${gone} (connection_id) values ($1) on conflict do nothing`,
            [id.connectionId],
          );
        });
      } catch (error) {
        throw toStoreError(error);
      }
      // A session may have opened a connection between the first retirement and the deletion of the
      // role: that one must not be kept either, because the role it signed in with no longer
      // exists.
      await readerPool.evictRole(role);
    },

    legacy,

    async close() {
      closed = true;
      prepared.clear();
      converted.clear();
      await readerPool.close();
    },
  };
  return onLongDeadline(store);
}

/**
 * The store with the deadline of the long work in everything it asks of the app database (ADR
 * 0088): it waits for locks (up to `lockTimeoutMs`), loads a lot at a time and deletes whole
 * schemas, and cannot fall to the deadline meant for a short query. Whoever asks: a request or a
 * task. It also goes in the session methods, which the engine calls after opening it: before
 * reading, they convert what is left of the previous format. What the session reads goes through
 * the read pool, with its own deadlines.
 *
 * Each member is named here: a new one of the store that is not named does not compile.
 */
function onLongDeadline(store: PostgresMaterializationStore): PostgresMaterializationStore {
  const long = <T>(work: () => Promise<T>): Promise<T> => withQueryDeadline("long", work);
  const { legacy } = store;
  return {
    dialect: store.dialect,
    capabilities: store.capabilities,
    placeOf: (owner) => long(() => store.placeOf(owner)),
    legacyPlaceOf: (workspaceId) => long(() => store.legacyPlaceOf(workspaceId)),
    replaceTable: (request) => long(() => store.replaceTable(request)),
    dropTable: (owner, table, options) => long(() => store.dropTable(owner, table, options)),
    openSession: async (owner, options) => {
      const session = await long(() => store.openSession(owner, options));
      return {
        introspect: (request, call) => long(() => session.introspect(request, call)),
        execute: (request, call) => long(() => session.execute(request, call)),
        close: () => long(() => session.close()),
      };
    },
    dropConnection: (owner) => long(() => store.dropConnection(owner)),
    dropReading: (reading) => long(() => store.dropReading(reading)),
    listReading: () => long(() => store.listReading()),
    dropIdleReadings: () => long(() => store.dropIdleReadings()),
    legacy: {
      workspaces: () => long(() => legacy.workspaces()),
      convert: (workspaceId) => long(() => legacy.convert(workspaceId)),
      retire: (workspaceId) => long(() => legacy.retire(workspaceId)),
    },
    close: () => long(() => store.close()),
  };
}

/**
 * How queries over the store are written. It is a Postgres, and declares the same as the Postgres
 * connector (ADR 0066): texts repeat the quote, two statements need their semicolon, and each
 * parameter goes with the name of its type, because the store also receives the values as text.
 * That way a file dataset behaves the same as one of a database, also with formulas (ADR 0228).
 */
export const POSTGRES_STORE_DIALECT: SqlDialect = {
  name: "postgresql",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
  parameterTypes: {
    integer: "bigint",
    decimal: "numeric",
    float: "double precision",
    boolean: "boolean",
    date: "date",
    datetime: "timestamp",
    instant: "timestamptz",
    time: "time",
  },
  rowLimit: "limit",
  // The text as the server writes it (that of a `char(n)` with its spaces) and compared by its
  // bytes, whatever collation the column has (ADR 0226).
  grouping: {
    exactText: `CASE WHEN num_nulls({x}) = 0 THEN format('%s', {x}) COLLATE "C" END`,
  },
  formulas: POSTGRES_FORMULAS,
};

/**
 * What a store session knows how to do. Cancelling releases the connection and asks the database to
 * cancel what was running (ADR 0069), but it does not say `cancel` yet: adding it changes what the
 * app expects of the session, and it stays as a proposal of the ADR. Nor `estimate`.
 */
export const POSTGRES_STORE_CAPABILITIES: readonly Capability[] = [
  "catalog",
  "streaming",
  "read_only_session",
];

/**
 * Builds the inserts of a load: it gathers rows by column and sends them in a single statement,
 * with one array of texts per column as a parameter (`unnest`), which the database converts to the
 * type of each column. No value goes pasted into the statement text.
 *
 * A column of dates and times takes the form of its first non-empty value (instant or without
 * zone). As long as it has none, it is created without zone; if the first one arrives later and is
 * an instant, the column is changed (all empty until then, so nothing is lost).
 */
function createLoader(columns: readonly StoreColumn[]) {
  type Form = "instant" | "local" | undefined;
  const forms: Form[] = columns.map(() => undefined);
  const widened = new Set<number>();
  let chunk: (string | null)[][] = columns.map(() => []);
  let rows = 0;
  let bytes = 0;

  const storageOf = (index: number): StorageType => {
    const column = columns[index];
    if (column === undefined) throw new Error("Column out of range");
    if (column.type !== "datetime") return STORAGE[column.type];
    return forms[index] === "instant" ? INSTANT : LOCAL_DATETIME;
  };

  return {
    /** Adds a row. `created` says whether the table already exists with the forms there were. */
    add(row: readonly CommonValue[], created: boolean): void {
      if (!Array.isArray(row) || row.length !== columns.length) {
        throw new AppError("internal", "A row to load does not have one value per column", {
          details: { reason: "invalid_rows" },
        });
      }
      columns.forEach((column, index) => {
        const text = storageText(column.type, index, row[index]);
        if (column.type === "datetime" && text !== null) {
          const form = isInstant(text) ? "instant" : "local";
          const known = forms[index];
          if (known === undefined) {
            forms[index] = form;
            if (created && form === "instant") widened.add(index);
          } else if (known !== form) {
            throw doesNotFit(index, "mixes instants (ending in Z) with local date-times");
          }
        }
        chunk[index]?.push(text);
        bytes += text === null ? 1 : text.length + 1;
      });
      rows += 1;
    },
    full(): boolean {
      return rows >= CHUNK_ROWS || bytes >= CHUNK_BYTES;
    },
    /** The columns of the table, to create it. */
    definition(): string {
      return columns
        .map((column, index) => `${q(column.name)} ${storageOf(index).sourceType}`)
        .join(", ");
    },
    /** What has been gathered so far, ready to insert, and empties it. */
    take(): {
      sql: string;
      values: (string | null)[][] | undefined;
      widened: number[];
    } {
      const names = columns.map((column) => q(column.name)).join(", ");
      const arrays = columns.map((_, index) => `$${index + 1}::text[]`).join(", ");
      const aliases = columns.map((_, index) => `c${index}`).join(", ");
      const casts = columns.map((_, index) => storageOf(index).cast(`u.c${index}`)).join(", ");
      const sql = `(${names}) select ${casts} from unnest(${arrays}) as u(${aliases})`;
      const values = rows > 0 ? chunk : undefined;
      const changed = [...widened];
      widened.clear();
      chunk = columns.map(() => []);
      rows = 0;
      bytes = 0;
      return { sql, values, widened: changed };
    },
    stored(): StoredColumn[] {
      return columns.map((column, index) => ({
        name: column.name,
        type: column.type,
        sourceType: storageOf(index).sourceType,
      }));
    },
  };
}
