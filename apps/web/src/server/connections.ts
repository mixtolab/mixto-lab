/**
 * Connections to data sources: create, see, change, delete and test. It is what the connection routes and
 * screens use (F1 task 6).
 *
 * Nothing it returns brings a secret:
 * - The readable data goes in `connection.config`; the secrets, sealed one per field in `connection_secret`
 *   (see `connection-vault.ts`, the only thing that opens them).
 * - Of a secret only that it is saved is said (`storedSecrets`), never its value.
 * - On changing a connection, a secret that is not typed is kept: the screen does not need to have it to show
 *   it or to save it again. But only while no readable data changes: if where or how it connects changes, its
 *   secrets have to be typed again. If not, whoever administers connections could point someone else's
 *   connection at a server of theirs and receive there the saved password, which the app never shows them.
 * - The connector is called wrapped (`guardConnector`): its diagnosis, its errors and what it writes to the
 *   log come out without the connection's secrets.
 *
 * Creating a connection and changing its target or its secrets count towards the test limit (ADR 0244). With
 * what was typed the source can be reached through the catalog, a load or a query, so the limit is charged on
 * typing it and not on each way that opens it.
 *
 * Everything asks for `connection.manage`. Each change leaves its audit row in the same transaction, with the
 * names of the encrypted fields and never their values.
 */

import {
  type AnyConnector,
  assertTypedValues,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type FieldValue,
  type FieldValues,
  guardConnector,
  hasControlCharacters,
  misshapenAddresses,
  refusesQueries,
  SourceError,
  secretKeysOf,
  splitSecrets,
} from "@mixto/connectors";
import {
  type Actor,
  type AgentOutputLevel,
  type AgentSummaryRule,
  AppError,
  assertCan,
  isAppError,
  isUuid,
  type Logger,
  type SecretBox,
} from "@mixto/core";
import {
  CONNECTION_NAME_MAX_LENGTH,
  type ConnectionDeletionFailure,
  connection,
  type Database,
  type DatabaseExecutor,
  dataset,
  fileUpload,
  findActor,
  materialization,
  recordAudit,
} from "@mixto/db";
import {
  type FileStore,
  MATERIALIZATION_STALE_LOAD_MS,
  type MaterializationStore,
} from "@mixto/platform";
import { and, asc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { ConnectionTestReport } from "@/lib/connector-form";
import type { ConnectionTestGuard } from "./connection-test-limit";
import {
  type ConnectionProblem,
  type OpenedConfig,
  openStoredConfig,
  replaceSecrets,
  storedPlain,
  storedSecretFields,
} from "./connection-vault";
import { isUniqueViolation } from "./db-errors";
import { removeConnectionFiles } from "./files";

export type { ConnectionProblem } from "./connection-vault";

/** How long a connection test may last before being cut. */
export const CONNECTION_TEST_TIMEOUT_MS = 30_000;

export interface ConnectionDeps {
  db: Database;
  /** The box of the saved secrets (`getSecretBox`). */
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /**
   * Where the uploaded files and the rows copied from sources without SQL live. They are needed to
   * delete a connection that has them: they are removed before it.
   */
  files?: FileStore;
  store?: MaterializationStore;
  /** Deadline of a connection test. Without it, `CONNECTION_TEST_TIMEOUT_MS`. */
  testTimeoutMs?: number;
}

/**
 * What connection tests, creating one and changing it ask for: the usual and the test limit (ADR
 * 0125 and 0244). The limit is mandatory: forgetting it would be opening the network to the source
 * without a cap.
 */
export interface ConnectionTestDeps extends ConnectionDeps {
  testGuard: ConnectionTestGuard;
}

export interface ConnectionSummary {
  id: string;
  name: string;
  connectorId: string;
  /** The connector is installed. If not, the connection can neither be tested nor used. */
  installed: boolean;
  /** The fields that have a saved secret. Never their value. */
  storedSecrets: string[];
  lastTest: { at: Date; ok: boolean } | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * What a connection lowers of the installation limits (F1 task 11). Each one, empty, leaves the
 * installation ceiling; it never raises it.
 */
export interface ConnectionQueryLimits {
  maxRows: number | null;
  /** Seconds of a query that waits for the answer. */
  timeoutSeconds: number | null;
  maxResultMb: number | null;
  maxReadGb: number | null;
  /** Queries at once against this connection, across all instances. */
  maxConcurrent: number | null;
  /**
   * From how many megabytes read (estimated) the engine asks to confirm before running. It is not a
   * limit: with confirmation, the query runs. Empty: it does not ask (ADR 0090).
   */
  confirmReadMb: number | null;
}

export interface ConnectionDetail extends ConnectionSummary {
  /** The version of what is saved that the connection has. */
  settingsVersion: number;
  queryLimits: ConnectionQueryLimits;
  /** What an agent receives of its data (ADR 0271). `null`: what the installation sets. */
  agentOutput: AgentOutputLevel | null;
  /** With «solo cifras resumidas», what counts as summarized. */
  agentSummary: AgentSummaryRule;
  /**
   * The readable data, in today's version of the connector. If it could not be read (`problem`),
   * what is saved as is.
   */
  config: FieldValues;
  problem: ConnectionProblem | null;
}

interface Target {
  workspaceId: string;
  connectionId: string;
}

export interface NewConnection {
  workspaceId: string;
  name: string;
  connectorId: string;
  /** The values of the connector fields, secrets included. */
  config: Readonly<Record<string, unknown>>;
}

export interface ConnectionChange extends Target {
  name?: string;
  /**
   * The values of the fields that are not secrets, complete, and the secrets that change. A secret
   * that is missing or comes empty keeps the saved one, as long as the other data stays the same as
   * the saved. If any changes, each saved secret is typed again or deleted with `clearSecrets`; if
   * not, it fails with `secrets_required` and names those missing.
   */
  config?: Readonly<Record<string, unknown>>;
  /** Optional secrets that are deleted. */
  clearSecrets?: readonly string[];
  /** The limits that change; `null` removes the connection's. Those missing do not change. */
  queryLimits?: { [K in keyof ConnectionQueryLimits]?: ConnectionQueryLimits[K] | undefined };
  /** What an agent receives of its data; `null` goes back to what the installation sets. */
  agentOutput?: AgentOutputLevel | null | undefined;
  agentSummary?: AgentSummaryRule | undefined;
}

export interface DraftTest {
  workspaceId: string;
  connectorId: string;
  config: Readonly<Record<string, unknown>>;
  /**
   * On testing a saved connection with another secret: the other saved secrets complete what is
   * missing, with the same rule as on changing it (only if the readable data does not change).
   */
  connectionId?: string;
  /**
   * With `connectionId`: saved optional secrets the test does not use, as if they had already been
   * deleted. That way the same thing that is going to be saved with `clearSecrets` is tested.
   */
  clearSecrets?: readonly string[];
  signal?: AbortSignal;
}

type Row = typeof connection.$inferSelect;

const notFound = () => new AppError("not_found", "Connection not found");

function cleanName(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed === "") {
    throw new AppError("validation_failed", "The connection needs a name", {
      details: { reason: "invalid_fields", problems: [{ field: "name", problem: "required" }] },
    });
  }
  if (trimmed.length > CONNECTION_NAME_MAX_LENGTH || hasControlCharacters(trimmed)) {
    const problem = hasControlCharacters(trimmed) ? "invalid_characters" : "too_long";
    throw new AppError("validation_failed", "The connection name is not valid", {
      details: { reason: "invalid_fields", problems: [{ field: "name", problem }] },
    });
  }
  return trimmed;
}

function nameTaken(error: unknown): unknown {
  return isUniqueViolation(error, "connection_workspace_name_idx")
    ? new AppError("conflict", "A connection with that name already exists", {
        details: { reason: "name_taken" },
      })
    : error;
}

/** Reads again whoever asks and checks that they can administer connections. */
export async function assertManager(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  connectionId?: string,
): Promise<void> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "connection.manage", {
    type: "connection",
    workspaceId,
    ...(connectionId === undefined ? {} : { id: connectionId }),
  });
}

/**
 * The workspace connection, optionally with a lock until the end of the transaction. A connection
 * being removed (`deleting_at`, ADR 0056) no longer exists for anyone: it gives "not found", except
 * to whoever is finishing removing it (`deleting: "allow"`).
 */
async function findRow(
  db: DatabaseExecutor,
  target: Target,
  lock = false,
  deleting: "hide" | "allow" = "hide",
): Promise<Row> {
  if (!isUuid(target.connectionId)) throw notFound();
  const where = and(
    eq(connection.id, target.connectionId),
    eq(connection.workspaceId, target.workspaceId),
    deleting === "hide" ? isNull(connection.deletingAt) : undefined,
  );
  const [row] = lock
    ? await db.select().from(connection).where(where).for("update")
    : await db.select().from(connection).where(where);
  if (!row) throw notFound();
  return row;
}

function summaryOf(row: Row, installed: boolean, storedSecrets: string[]): ConnectionSummary {
  return {
    id: row.id,
    name: row.name,
    connectorId: row.connectorId,
    installed,
    storedSecrets,
    lastTest:
      row.lastTestedAt !== null && row.lastTestOk !== null
        ? { at: row.lastTestedAt, ok: row.lastTestOk }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function queryLimitsOf(row: Row): ConnectionQueryLimits {
  return {
    maxRows: row.queryMaxRows,
    timeoutSeconds: row.queryTimeoutSeconds,
    maxResultMb: row.queryMaxResultMb,
    maxReadGb: row.queryMaxReadGb,
    maxConcurrent: row.queryMaxConcurrent,
    confirmReadMb: row.queryConfirmReadMb,
  };
}

/** The table columns a change of limits setting touches. */
function queryLimitColumns(change: NonNullable<ConnectionChange["queryLimits"]>) {
  return {
    ...(change.maxRows === undefined ? {} : { queryMaxRows: change.maxRows }),
    ...(change.timeoutSeconds === undefined ? {} : { queryTimeoutSeconds: change.timeoutSeconds }),
    ...(change.maxResultMb === undefined ? {} : { queryMaxResultMb: change.maxResultMb }),
    ...(change.maxReadGb === undefined ? {} : { queryMaxReadGb: change.maxReadGb }),
    ...(change.maxConcurrent === undefined ? {} : { queryMaxConcurrent: change.maxConcurrent }),
    ...(change.confirmReadMb === undefined ? {} : { queryConfirmReadMb: change.confirmReadMb }),
  };
}

/** The connection as it is shown: today's readable data, without a single secret. */
async function detailOf(deps: ConnectionDeps, db: DatabaseExecutor, row: Row) {
  const fields = (await storedSecretFields(db, [row.id])).get(row.id) ?? [];
  const installed = deps.registry.get(row.connectorId);
  if (!installed) {
    return {
      ...summaryOf(row, false, fields),
      settingsVersion: row.settingsVersion,
      queryLimits: queryLimitsOf(row),
      agentOutput: row.agentOutput,
      agentSummary: { minRows: row.agentMinRows, extremes: row.agentExtremes },
      config: withoutKeys(storedPlain(row.config), fields),
      problem: "unknown_connector",
    } satisfies ConnectionDetail;
  }
  const opened = await openStoredConfig(db, deps.box, installed, row);
  // What was already saved readable is shown as is, even if it equals a secret (a user equal to
  // their password): covering it would say they are equal and, on saving back what was shown, would
  // leave the placeholder as data. What a conversion built does go through the redactor, in case it
  // left a secret in a readable field.
  const already = new Set(Object.values(storedPlain(row.config)));
  const config: Record<string, FieldValue> = {};
  // An address without the form its field declares is not shown: nobody knows what it carries. The
  // audit log takes its copy from here, so it does not keep it either.
  const legible = legibleOf(installed, opened);
  const hidden = misshapenAddresses(installed.manifest.config.fields, legible);
  const shown = withoutKeys(
    legible,
    hidden.map(({ field }) => field),
  );
  for (const [key, value] of Object.entries(shown)) {
    config[key] =
      typeof value !== "string" || already.has(value) ? value : opened.redactor.text(value);
  }
  return {
    ...summaryOf(row, true, fields),
    settingsVersion: row.settingsVersion,
    queryLimits: queryLimitsOf(row),
    agentOutput: row.agentOutput,
    agentSummary: { minRows: row.agentMinRows, extremes: row.agentExtremes },
    config,
    problem: opened.problem,
  } satisfies ConnectionDetail;
}

/** The readable data of what is saved: without today's secret fields or those that were saved. */
function legibleOf(connector: AnyConnector, opened: OpenedConfig): FieldValues {
  const hidden = [...secretKeysOf(connector.manifest.config.fields), ...opened.stored];
  return withoutKeys(opened.values, hidden);
}

function withoutKeys(values: FieldValues, keys: readonly string[]): FieldValues {
  const hidden = new Set(keys);
  const out: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(values)) if (!hidden.has(key)) out[key] = value;
  return out;
}

function encryptedFields(connector: AnyConnector, values: FieldValues): string[] {
  return Object.keys(splitSecrets(connector.manifest, values).secrets).sort();
}

export async function listConnections(
  deps: Pick<ConnectionDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<ConnectionSummary[]> {
  await assertManager(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select()
    .from(connection)
    .where(and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)))
    .orderBy(asc(sql`lower(${connection.name})`), asc(connection.id));
  const secrets = await storedSecretFields(
    deps.db,
    rows.map((row) => row.id),
  );
  return rows.map((row) =>
    summaryOf(row, deps.registry.get(row.connectorId) !== undefined, secrets.get(row.id) ?? []),
  );
}

/** A connection marked for deletion whose data is not all gone yet (ADR 0056). */
export interface DeletingConnection {
  id: string;
  name: string;
  connectorId: string;
  deletingAt: Date;
  /** What the last failed pass could not remove. Empty while no pass has failed. */
  failure: ConnectionDeletionFailure | null;
}

/**
 * The connections still being deleted, for whoever manages them to see and retry. They are apart
 * from `listConnections` on purpose: nothing can be read or used on them (ADR 0379).
 */
export async function listDeletingConnections(
  deps: Pick<ConnectionDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<DeletingConnection[]> {
  await assertManager(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select({
      id: connection.id,
      name: connection.name,
      connectorId: connection.connectorId,
      deletingAt: connection.deletingAt,
      failure: connection.deletionFailure,
    })
    .from(connection)
    .where(and(eq(connection.workspaceId, workspaceId), isNotNull(connection.deletingAt)))
    .orderBy(asc(connection.deletingAt), asc(connection.id));
  return rows.flatMap(({ deletingAt, ...row }) =>
    deletingAt === null ? [] : [{ ...row, deletingAt }],
  );
}

export async function getConnection(
  deps: ConnectionDeps,
  actor: Actor,
  target: Target,
): Promise<ConnectionDetail> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  return detailOf(deps, deps.db, await findRow(deps.db, target));
}

export async function createConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  input: NewConnection,
): Promise<ConnectionDetail> {
  const name = cleanName(input.name);
  // Before counting: whoever does not administer spends no quota, nor does a badly filled form.
  await assertManager(deps.db, actor, input.workspaceId);
  const connector = deps.registry.require(input.connectorId);
  const values = assertTypedValues(connector.manifest.config.fields, input.config);
  // A connector without a single configuration field has no target or password to test.
  if (connector.manifest.config.fields.length > 0) {
    await deps.testGuard.admitCreate(actor, { workspaceId: input.workspaceId });
  }
  try {
    return await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, input.workspaceId);
      const { plain, secrets } = splitSecrets(connector.manifest, values);
      const [row] = await tx
        .insert(connection)
        .values({
          workspaceId: input.workspaceId,
          name,
          connectorId: connector.manifest.id,
          settingsVersion: connector.manifest.settingsVersion,
          config: plain,
          createdBy: actor.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The connection was not saved");
      await replaceSecrets(
        tx,
        deps.box,
        { workspaceId: row.workspaceId, connectionId: row.id },
        secrets,
      );
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "connection.created",
        entityType: "connection",
        entityId: row.id,
        after: {
          name,
          connectorId: row.connectorId,
          config: plain,
          encrypted: encryptedFields(connector, values),
        },
      });
      return detailOf(deps, tx, row);
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

function sameValues(a: FieldValues, b: FieldValues): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}

/**
 * The new values of a connection: the readable ones as they come, and each secret, the one typed
 * or, if not typed, the saved one (unless asked to delete it).
 *
 * A saved secret is used again only if what is saved could be read whole and the readable data
 * stays the same. If not, each saved secret has to be typed again or asked to be deleted: none is
 * used against another target or lost without anyone asking.
 */
function mergeConfig(
  connector: AnyConnector,
  opened: OpenedConfig,
  input: Readonly<Record<string, unknown>>,
  clear: ReadonlySet<string>,
): { values: FieldValues; changed: string[] } {
  const { fields } = connector.manifest.config;
  const secretKeys = new Set(secretKeysOf(fields));
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) if (!secretKeys.has(key)) merged[key] = value;
  const changed: string[] = [];
  const kept: string[] = [];
  const unwritten: string[] = [];
  for (const key of secretKeys) {
    const typed = Object.hasOwn(input, key) ? input[key] : undefined;
    const stored = Object.hasOwn(opened.values, key) ? opened.values[key] : undefined;
    const isStored = opened.stored.includes(key);
    if (typed !== undefined && typed !== null && typed !== "") {
      merged[key] = typed;
      if (typed !== stored) changed.push(key);
    } else if (clear.has(key)) {
      if (isStored) changed.push(key);
    } else if (opened.problem !== null) {
      if (isStored) unwritten.push(key);
    } else if (stored !== undefined) {
      merged[key] = stored;
      kept.push(key);
    }
  }
  // What is saved was not read whole: first of all, let no secret be left undecided.
  if (unwritten.length > 0) throw secretsRequired(unwritten);
  const values = assertTypedValues(fields, merged, opened.values);
  const reused = kept.filter((key) => Object.hasOwn(values, key));
  const legible = splitSecrets(connector.manifest, values).plain;
  if (reused.length > 0 && !sameValues(legible, legibleOf(connector, opened))) {
    throw secretsRequired(reused);
  }
  return { values, changed: changed.sort() };
}

function secretsRequired(fields: string[]): AppError {
  return new AppError(
    "validation_failed",
    "The stored secrets must be written again to change these connection settings",
    {
      details: {
        reason: "secrets_required",
        problems: fields.sort().map((field) => ({ field, problem: "required" })),
      },
    },
  );
}

function assertClearable(connector: AnyConnector, clear: readonly string[]): Set<string> {
  const secretKeys = new Set(secretKeysOf(connector.manifest.config.fields));
  const problems = clear
    .filter((key) => !secretKeys.has(key))
    .map((field) => ({ field, problem: "unknown_field" }));
  if (problems.length > 0) {
    throw new AppError("validation_failed", "Only secret fields can be cleared", {
      details: { reason: "invalid_fields", problems },
    });
  }
  return new Set(clear);
}

/**
 * Whether the change writes the target or some secret. It is decided by what comes typed and by the
 * saved readable data, never by comparing a secret with the saved one: if typing the correct
 * password did not count, with the quota exhausted it would be known which it is by which write
 * passes.
 */
function writesAccess(registry: ConnectorRegistry, row: Row, change: ConnectionChange): boolean {
  if ((change.clearSecrets ?? []).length > 0) return true;
  const input = change.config;
  if (input === undefined) return false;
  const connector = registry.get(row.connectorId);
  if (!connector || row.settingsVersion !== connector.manifest.settingsVersion) return true;
  const secretKeys = new Set(secretKeysOf(connector.manifest.config.fields));
  const written = (value: unknown) => value !== undefined && value !== null && value !== "";
  const stored: Readonly<Record<string, unknown>> = storedPlain(row.config);
  return [...new Set([...Object.keys(input), ...Object.keys(stored)])].some((key) => {
    if (secretKeys.has(key)) return written(input[key]);
    if (!written(input[key]) && !written(stored[key])) return false;
    return input[key] !== stored[key];
  });
}

export async function updateConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  change: ConnectionChange,
): Promise<ConnectionDetail> {
  const name = change.name === undefined ? undefined : cleanName(change.name);
  // It is decided with the row taken, and counted without an open transaction: the first turn that
  // sees it has to count writes nothing, counts and starts over. What is written is always what was
  // counted, even if another person changes the connection in between.
  let admitted = false;
  for (;;) {
    const changed = await applyChange(deps, actor, change, name, admitted);
    if (changed !== null) return changed;
    await deps.testGuard.admitChange(actor, {
      workspaceId: change.workspaceId,
      connectionId: change.connectionId,
    });
    admitted = true;
  }
}

/** One turn of `updateConnection`. `null`: it has to be counted first, and nothing was written. */
async function applyChange(
  deps: ConnectionDeps,
  actor: Actor,
  change: ConnectionChange,
  name: string | undefined,
  admitted: boolean,
): Promise<ConnectionDetail | null> {
  try {
    return await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, change.workspaceId, change.connectionId);
      const row = await findRow(tx, change, true);
      if (!admitted && writesAccess(deps.registry, row, change)) return null;
      const before = await detailOf(deps, tx, row);
      const rewrite = change.config !== undefined || (change.clearSecrets ?? []).length > 0;
      let updated: Row | undefined = row;
      let encryptedChanged: string[] = [];
      if (rewrite) {
        const connector = deps.registry.require(row.connectorId);
        const clear = assertClearable(connector, change.clearSecrets ?? []);
        const opened = await openStoredConfig(tx, deps.box, connector, row);
        if (opened.problem === "newer_version") {
          // A newer version of the connector wrote it: it is not saved over (ADR 0022).
          throw new AppError("validation_failed", "The stored connection settings are newer", {
            details: { reason: "newer_version" },
          });
        }
        // Without new data it starts from the truly saved ones, not from those shown.
        const input = change.config ?? legibleOf(connector, opened);
        const merged = mergeConfig(connector, opened, input, clear);
        encryptedChanged = merged.changed;
        const { plain, secrets } = splitSecrets(connector.manifest, merged.values);
        [updated] = await tx
          .update(connection)
          .set({
            ...(name === undefined ? {} : { name }),
            config: plain,
            settingsVersion: connector.manifest.settingsVersion,
          })
          .where(eq(connection.id, row.id))
          .returning();
        await replaceSecrets(tx, deps.box, change, secrets);
      } else if (name !== undefined && name !== row.name) {
        [updated] = await tx
          .update(connection)
          .set({ name })
          .where(eq(connection.id, row.id))
          .returning();
      }
      if (change.queryLimits !== undefined) {
        const columns = queryLimitColumns(change.queryLimits);
        if (Object.keys(columns).length > 0) {
          [updated] = await tx
            .update(connection)
            .set(columns)
            .where(eq(connection.id, row.id))
            .returning();
        }
      }
      const agents = {
        agentOutput: change.agentOutput === undefined ? row.agentOutput : change.agentOutput,
        agentMinRows: change.agentSummary?.minRows ?? row.agentMinRows,
        agentExtremes: change.agentSummary?.extremes ?? row.agentExtremes,
      };
      if (
        agents.agentOutput !== row.agentOutput ||
        agents.agentMinRows !== row.agentMinRows ||
        agents.agentExtremes !== row.agentExtremes
      ) {
        [updated] = await tx
          .update(connection)
          .set(agents)
          .where(eq(connection.id, row.id))
          .returning();
      }
      if (!updated) throw notFound();
      const after = await detailOf(deps, tx, updated);
      if (updated !== row) {
        await recordAudit(tx, {
          workspaceId: row.workspaceId,
          actorId: actor.userId,
          action: "connection.updated",
          entityType: "connection",
          entityId: row.id,
          before: {
            name: before.name,
            config: before.config,
            encrypted: before.storedSecrets,
            queryLimits: before.queryLimits,
            agentOutput: before.agentOutput,
            agentSummary: before.agentSummary,
          },
          after: {
            name: after.name,
            config: after.config,
            queryLimits: after.queryLimits,
            agentOutput: after.agentOutput,
            agentSummary: after.agentSummary,
            encrypted: after.storedSecrets,
            encryptedChanged,
          },
        });
      }
      return after;
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

/**
 * Checks that the connection can start being deleted: no dataset uses it and none of its tables is
 * loading. It runs with the connection row taken (`for update`): a dataset being created on it
 * waits, and one that already got in is counted here.
 */
async function assertDeletable(tx: DatabaseExecutor, row: Row, now: Date): Promise<void> {
  // A connection with datasets is not deleted: first they are moved to another or deleted (ADR
  // 0028).
  const [used] = await tx
    .select({ datasets: sql<number>`count(*)::int` })
    .from(dataset)
    .where(eq(dataset.connectionId, row.id));
  if (used && used.datasets > 0) throw connectionInUse(used.datasets);
  // A load in course would write to a table that would no longer have an owner.
  const [loading] = await tx
    .select({ tables: sql<number>`count(*)::int` })
    .from(materialization)
    .where(
      and(
        eq(materialization.connectionId, row.id),
        eq(materialization.status, "loading"),
        gt(materialization.loadStartedAt, new Date(now.getTime() - MATERIALIZATION_STALE_LOAD_MS)),
      ),
    );
  if (loading && loading.tables > 0) {
    throw new AppError("conflict", "A table of this connection is being loaded", {
      details: { reason: "loading" },
    });
  }
}

/** How much a connection has left in the store: its tables and its uploaded files. */
async function leftovers(db: DatabaseExecutor, connectionId: string): Promise<number> {
  const [tables] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(materialization)
    .where(eq(materialization.connectionId, connectionId));
  const [uploads] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(fileUpload)
    .where(eq(fileUpload.connectionId, connectionId));
  return (tables?.n ?? 0) + (uploads?.n ?? 0);
}

type DeletionDeps = Pick<ConnectionDeps, "db" | "registry"> &
  Partial<Pick<ConnectionDeps, "files" | "store" | "logger">>;

/**
 * Whether the connection may have its slot in the materialization store (its schema and its role,
 * ADR 0064): that of a connector that is not of the SQL family, or that of one no longer installed,
 * of which it is not known. That slot is removed on deleting it even if no table is left: opening a
 * session prepares it without loading anything.
 */
function mayLiveInStore(registry: ConnectorRegistry, connectorId: string): boolean {
  const connector = registry.get(connectorId);
  return connector === undefined || connector.manifest.family !== "sql";
}

function cannotRemoveHere(): AppError {
  return new AppError("internal", "The files of this connection cannot be removed here");
}

/**
 * The isolation of the two transactions of the deletion (the mark and the row). It is set here and
 * not left to the session default: checking with the row taken only serves if what is counted after
 * waiting for the lock is what there is at that moment. With an earlier snapshot (REPEATABLE READ or
 * SERIALIZABLE, if the installation sets them by default in its database or its role), a dataset
 * committed while waiting would not be seen, and the connection would be marked with the dataset
 * already created.
 */
const DELETION_TX = { isolationLevel: "read committed" } as const;

/**
 * Deletes a connection without ever leaving a connection or a dataset without its data (ADR 0056).
 * In three stages, and none talks to the store inside a transaction:
 *
 * 1. **Mark** (short transaction, with the connection row taken): checks that no dataset uses it
 *    and no table is loading, and marks it "being deleted". From the moment that transaction ends,
 *    the database rejects a new dataset, upload or table on it; and the connection stops being seen
 *    and used. Checking and marking are a single thing: a dataset that slips in between does not
 *    exist.
 * 2. **Data** (without a transaction): removes its tables and its files and, if it can have one,
 *    its slot in the store: its schema and its role (ADR 0064). It can be repeated.
 * 3. **Row** (short transaction): checks that nothing is left and deletes the connection with its
 *    audit.
 *
 * If the process crashes in stage 2, the connection stays marked and the queue finishes it
 * (`sweepDeletingConnections`); asking for the deletion again does too. Deleting a connection that
 * already finished being deleted gives "not found", like any connection that does not exist.
 */
export async function deleteConnection(
  deps: DeletionDeps,
  actor: Actor,
  target: Target,
): Promise<void> {
  const now = new Date();
  const marked = await deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, target.workspaceId, target.connectionId);
    const row = await findRow(tx, target, true, "allow");
    // An earlier pass already marked it (and was cut): there is nothing to check, only to finish.
    if (row.deletingAt !== null) return row;
    await assertDeletable(tx, row, now);
    // What is removed from the store is removed afterwards, without a transaction: without
    // something to remove it with, it is not even marked.
    if (mayLiveInStore(deps.registry, row.connectorId) && !deps.store) throw cannotRemoveHere();
    if ((await leftovers(tx, row.id)) > 0 && (!deps.files || !deps.store || !deps.logger)) {
      throw cannotRemoveHere();
    }
    const [updated] = await tx
      .update(connection)
      .set({ deletingAt: now, deletingBy: actor.userId })
      .where(eq(connection.id, row.id))
      .returning();
    // Its uploads stop accepting chunks, previews and loads: they are being discarded.
    await tx
      .update(fileUpload)
      .set({ discardingAt: now })
      .where(and(eq(fileUpload.connectionId, row.id), isNull(fileUpload.discardingAt)));
    return updated ?? row;
  }, DELETION_TX);
  await finishDeletion(deps, marked);
}

/**
 * Stages 2 and 3 of the deletion, for an already marked connection. The caller may be the person
 * who asked for the deletion or the queue. Repeating it is not an error. A pass that fails leaves
 * noted what it could not remove; one that only met another pass did not fail.
 */
async function finishDeletion(deps: DeletionDeps, row: Row): Promise<void> {
  try {
    await removeDataAndRow(deps, row);
  } catch (error) {
    if (!isAppError(error) || error.details.reason !== "in_progress") {
      // If the database is what failed, this cannot be noted either: the first error is the one
      // that counts.
      await noteDeletionFailure(deps.db, row.id).catch(() => {});
    }
    throw error;
  }
}

/**
 * Tables are removed before files (`removeConnectionFiles`), and the place in the table store
 * last: if only uploads are left, it was the file storage.
 */
async function noteDeletionFailure(db: Database, connectionId: string): Promise<void> {
  const [tables] = await db
    .select({ id: materialization.id })
    .from(materialization)
    .where(eq(materialization.connectionId, connectionId))
    .limit(1);
  const [upload] = await db
    .select({ id: fileUpload.id })
    .from(fileUpload)
    .where(eq(fileUpload.connectionId, connectionId))
    .limit(1);
  await db
    .update(connection)
    .set({ deletionFailure: tables === undefined && upload !== undefined ? "files" : "tables" })
    .where(and(eq(connection.id, connectionId), isNotNull(connection.deletingAt)));
}

async function removeDataAndRow(deps: DeletionDeps, row: Row): Promise<void> {
  if ((await leftovers(deps.db, row.id)) > 0) {
    if (!deps.files || !deps.store || !deps.logger) throw cannotRemoveHere();
    await removeConnectionFiles(
      { db: deps.db, files: deps.files, store: deps.store, logger: deps.logger },
      { workspaceId: row.workspaceId, connectionId: row.id, actorId: row.deletingBy },
    );
  }
  if (mayLiveInStore(deps.registry, row.connectorId)) {
    if (!deps.store) throw cannotRemoveHere();
    // Its schema and its role, with whatever is still inside (ADR 0064). It can be repeated, and
    // from here on nothing creates them again: if the process crashes before deleting the row, the
    // queue goes through here again.
    await deps.store.dropConnection({ workspaceId: row.workspaceId, connectionId: row.id });
  }
  await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(connection)
      .where(and(eq(connection.id, row.id), eq(connection.workspaceId, row.workspaceId)))
      .for("update");
    // Another pass already finished it.
    if (!current || current.deletingAt === null) return;
    // Nothing new can have been hung on it (the database prevents it), but another pass may still
    // be removing an upload or a table: a connection with data nobody would remove again is not
    // deleted. The other pass, or the queue, finishes the work.
    if ((await leftovers(tx, current.id)) > 0) throw inProgress();
    // Its secrets go with it (cascade delete).
    await tx.delete(connection).where(eq(connection.id, current.id));
    await recordAudit(tx, {
      workspaceId: current.workspaceId,
      actorId: current.deletingBy,
      action: "connection.deleted",
      entityType: "connection",
      entityId: current.id,
      before: { name: current.name, connectorId: current.connectorId },
      after: null,
    });
  }, DELETION_TX);
}

/**
 * Another pass of the deletion is still removing data of the connection: it is not a failure, it
 * finishes on its own.
 */
function inProgress(): AppError {
  return new AppError("conflict", "The connection is still being removed", {
    details: { reason: "in_progress" },
  });
}

/** How many connections being deleted the queue finishes on each turn. */
export const CONNECTION_DELETE_BATCH = 20;

export interface DeletionSweep {
  /** Those left deleted for good. */
  finished: number;
  /** Those another pass was removing at the same time: the next turn looks at them again. */
  busy: number;
  /** Those that failed: they stay marked and the next turn tries them again. */
  failed: number;
}

/**
 * The queue finishes the deletion of the connections left "being deleted" (the process crashed, or
 * the store failed). It goes by turns: the one that has gone longest without being tried passes
 * first, and the attempt is noted before starting, so one that always fails does not cover the
 * others. Each one finishes on its own: the failure of one does not cut the walk.
 */
export async function sweepDeletingConnections(
  deps: DeletionDeps & { logger: Logger },
  options: { now?: Date; signal?: AbortSignal; limit?: number } = {},
): Promise<DeletionSweep> {
  const now = options.now ?? new Date();
  const due = await deps.db
    .select()
    .from(connection)
    .where(isNotNull(connection.deletingAt))
    .orderBy(
      sql`${connection.deletionTriedAt} asc nulls first`,
      asc(connection.deletingAt),
      asc(connection.id),
    )
    .limit(options.limit ?? CONNECTION_DELETE_BATCH);
  const result: DeletionSweep = { finished: 0, busy: 0, failed: 0 };
  for (const row of due) {
    if (options.signal?.aborted) break;
    try {
      await deps.db
        .update(connection)
        .set({ deletionTriedAt: now })
        .where(eq(connection.id, row.id));
      await finishDeletion(deps, row);
      result.finished += 1;
    } catch (error) {
      if (isAppError(error) && error.details.reason === "in_progress") {
        result.busy += 1;
        continue;
      }
      result.failed += 1;
      deps.logger.error("connection.delete_failed", {
        connectionId: row.id,
        workspaceId: row.workspaceId,
        error,
      });
    }
  }
  return result;
}

/** `datasets` is how many use it, or `null` if it did not get to be counted. */
function connectionInUse(datasets: number | null): AppError {
  return new AppError("conflict", "The connection is used by datasets", {
    details: { reason: "in_use", datasets },
  });
}

/**
 * Runs the test with its deadline. The deadline holds even if the connector does not look at the
 * signal: on expiring, or if whoever asked for the test cancels it, the connector is no longer
 * waited for.
 */
async function runTest(
  deps: ConnectionDeps,
  installed: AnyConnector,
  values: FieldValues,
  bindings: Record<string, string>,
  given: AbortSignal | undefined,
  /** The saved secrets that were opened for this test (`OpenedConfig.secrets`). */
  known: readonly string[] = [],
): Promise<ConnectionTestReport> {
  const timeout = AbortSignal.timeout(deps.testTimeoutMs ?? CONNECTION_TEST_TIMEOUT_MS);
  const signal = given === undefined ? timeout : AbortSignal.any([given, timeout]);
  // If the deadline expired, it is a source error of class `timeout`. If whoever asked for the test
  // cancelled, their own reason comes out.
  const stopped = (): unknown =>
    timeout.aborted
      ? new SourceError("timeout", "The connection test took too long")
      : (given?.reason ?? new DOMException("The connection test was cancelled", "AbortError"));
  if (signal.aborted) throw stopped();
  const test = guardConnector(installed, known).test(values, {
    signal,
    network: deps.network,
    log: deps.logger.child({ connector: installed.manifest.id, ...bindings }),
  });
  let onAbort = () => {};
  const gaveUp = new Promise<never>((_, reject) => {
    onAbort = () => reject(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const report = await Promise.race([test, gaveUp]);
    return refusesQueries(installed.manifest, report)
      ? { ...report, queriesRefused: true }
      : report;
  } finally {
    signal.removeEventListener("abort", onAbort);
    // If it stopped being waited for, what the connector says afterwards no longer matters to
    // anyone.
    test.catch(() => {});
  }
}

/**
 * Tests a saved connection and notes the result. The diagnosis brings the original message of the
 * source in each step that failed: it is for whoever administers the connection.
 */
export async function testConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  target: Target & { signal?: AbortSignal },
): Promise<ConnectionTestReport> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  // First that the connection belongs to this workspace: its limit keys carry its number, and a
  // person from another workspace cannot spend the quota of someone else's connection by typing its
  // number.
  const row = await findRow(deps.db, target);
  // Before opening its secrets or touching the source (ADR 0125). A rejection leaves no
  // `connection.tested` row or changes the date of the last test: nothing was tested.
  await deps.testGuard.admitSaved(actor, { workspaceId: row.workspaceId, connectionId: row.id });
  const installed = deps.registry.require(row.connectorId);
  const opened = await openStoredConfig(deps.db, deps.box, installed, row);
  if (opened.problem !== null) {
    throw new AppError("validation_failed", "The stored connection settings cannot be read", {
      details: { reason: opened.problem },
    });
  }
  // Testing is not changing: the time of the last change stays as it was. Each test leaves its
  // audit row, with the result and nothing else (ADR 0043).
  const record = (ok: boolean) =>
    deps.db.transaction(async (tx) => {
      await tx
        .update(connection)
        .set({ lastTestedAt: new Date(), lastTestOk: ok, updatedAt: sql`${connection.updatedAt}` })
        .where(eq(connection.id, row.id));
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "connection.tested",
        entityType: "connection",
        entityId: row.id,
        after: { ok },
      });
    });
  let report: ConnectionTestReport;
  try {
    report = await runTest(
      deps,
      installed,
      opened.values,
      { connection: row.id },
      target.signal,
      opened.secrets,
    );
  } catch (error) {
    await record(false);
    throw error;
  }
  // Reaching the source is not enough: if it is not going to be queried with that credential, it
  // did not work.
  await record(report.ok && report.queriesRefused !== true);
  return report;
}

/**
 * Tests data that is not saved yet: that of a new connection, or a saved one with another secret
 * (the other saved ones complete what was not typed). It notes nothing: that is why a saved secret
 * is never tested here against readable data different from the saved.
 */
export async function testConnectionDraft(
  deps: ConnectionTestDeps,
  actor: Actor,
  draft: DraftTest,
): Promise<ConnectionTestReport> {
  await assertManager(deps.db, actor, draft.workspaceId, draft.connectionId);
  // Before resolving anything or opening the network: it is the probing way (ADR 0125).
  await deps.testGuard.admitDraft(actor, draft);
  const installed = deps.registry.require(draft.connectorId);
  let values: FieldValues;
  let known: readonly string[] = [];
  const clear = assertClearable(installed, draft.clearSecrets ?? []);
  if (draft.connectionId === undefined) {
    values = assertTypedValues(installed.manifest.config.fields, draft.config);
  } else {
    const row = await findRow(deps.db, {
      workspaceId: draft.workspaceId,
      connectionId: draft.connectionId,
    });
    if (row.connectorId !== installed.manifest.id) {
      throw new AppError("validation_failed", "The connection uses another connector", {
        details: { reason: "other_connector" },
      });
    }
    const opened = await openStoredConfig(deps.db, deps.box, installed, row);
    values = mergeConfig(installed, opened, draft.config, clear).values;
    known = opened.secrets;
  }
  return runTest(deps, installed, values, {}, draft.signal, known);
}
