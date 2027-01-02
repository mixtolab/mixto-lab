/**
 * Data access by row and column (F1 task 25, ADR 0032), on the app side.
 *
 * Two parts:
 * - Administer: the user attributes of a workspace, what each person or group has in each one, and
 *   the policy of each dataset (row policies and column classes). Everything asks for
 *   `data_access.manage` and leaves its audit row in the same transaction. The column classes
 *   already have their route and screen (`data-access-api.ts`, ADR 0273); those of attributes and
 *   row policies arrive in F4 (task 17).
 * - Decide: what the query engine asks on each run. `datasetAccessDecision` says which rows and
 *   columns of a dataset whoever asks receives, and `assertFullAccess` says whether they can run
 *   free SQL against a connection. The rules are in `@mixto/core` (`data-access.ts`); this file
 *   only brings the facts of the database.
 *
 * The facts of a decision are read with a single query: the policy and what the person has come
 * from the same snapshot of the database. A half-done policy change is never mixed with the values
 * from before or after.
 */
import { createHash } from "node:crypto";
import {
  type AccessDecision,
  type AccessSubject,
  type Actor,
  AppError,
  type AttributeGrant,
  assertCan,
  type ColumnClass,
  type ColumnClassRule,
  type ConnectionGovernance,
  can,
  checkDataAccessPolicy,
  type DataAccessPolicy,
  type DatasetColumn,
  datasetDefinitionDocument,
  decideAccess,
  hasFullAccess,
  isPositionalColumnName,
  isProtectedColumnClass,
  isRowPolicyOperator,
  isUserAttributeKey,
  isUserAttributeType,
  isUuid,
  mergeGrants,
  normalizeAttributeValue,
  POSITIONAL_COLUMN_PATTERN,
  type ProtectedColumnClass,
  type RowPolicyOperator,
  USER_ATTRIBUTE_MAX_VALUES,
  type UserAttributeType,
} from "@mixto/core";
import { accessOverCalculated, withCalculatedFrom } from "@mixto/core/formula";
import {
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetColumnClass,
  datasetRowPolicy,
  datasetVersion,
  findActor,
  group,
  member,
  recordAudit,
  userAttribute,
  userAttributeValue,
} from "@mixto/db";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { isUniqueViolation, violatesConstraint } from "./db-errors";

export interface DataAccessDeps {
  db: Database;
}

function invalid(field: string, problem: string, message: string): AppError {
  return new AppError("validation_failed", message, {
    details: { reason: "invalid_fields", problems: [{ field, problem }] },
  });
}

/** Reads again whoever asks and checks that they can administer data access. */
async function assertManager(db: DatabaseExecutor, actor: Actor, workspaceId: string) {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "data_access.manage", { type: "workspace", workspaceId });
}

// ── User attributes ───────────────────────────────────────────────────────────────

export interface UserAttributeSummary {
  id: string;
  key: string;
  type: UserAttributeType;
}

const summaryOf = (row: typeof userAttribute.$inferSelect): UserAttributeSummary => ({
  id: row.id,
  key: row.key,
  type: row.valueType,
});

async function attributeRow(db: DatabaseExecutor, workspaceId: string, attributeId: string) {
  if (!isUuid(attributeId)) throw new AppError("not_found", "Attribute not found");
  const [row] = await db
    .select()
    .from(userAttribute)
    .where(and(eq(userAttribute.id, attributeId), eq(userAttribute.workspaceId, workspaceId)));
  if (!row) throw new AppError("not_found", "Attribute not found");
  return row;
}

/** The workspace attributes, by key. */
export async function listUserAttributes(
  deps: DataAccessDeps,
  actor: Actor,
  workspaceId: string,
): Promise<UserAttributeSummary[]> {
  await assertManager(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select()
    .from(userAttribute)
    .where(eq(userAttribute.workspaceId, workspaceId))
    .orderBy(asc(userAttribute.key));
  return rows.map(summaryOf);
}

/** Creates an attribute. The key and the type do not change afterwards. */
export async function createUserAttribute(
  deps: DataAccessDeps,
  actor: Actor,
  input: { workspaceId: string; key: string; type: UserAttributeType },
): Promise<UserAttributeSummary> {
  if (!isUserAttributeKey(input.key)) {
    throw invalid("key", "invalid", "The attribute key must be a plain lowercase name");
  }
  if (!isUserAttributeType(input.type)) {
    throw invalid("type", "invalid", "The attribute type is not known");
  }
  try {
    return await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, input.workspaceId);
      const [created] = await tx
        .insert(userAttribute)
        .values({ workspaceId: input.workspaceId, key: input.key, valueType: input.type })
        .returning();
      if (!created) throw new AppError("internal", "The attribute was not saved");
      await recordAudit(tx, {
        workspaceId: created.workspaceId,
        actorId: actor.userId,
        action: "data_access.attribute_created",
        entityType: "user_attribute",
        entityId: created.id,
        after: { key: created.key, type: created.valueType },
      });
      return summaryOf(created);
    });
  } catch (error) {
    if (isUniqueViolation(error, "user_attribute_workspace_key_idx")) {
      throw new AppError("conflict", "There is already an attribute with that key", {
        details: { reason: "key_taken" },
      });
    }
    throw error;
  }
}

/**
 * Deletes an attribute with the values it has given. If a row policy uses it, it is not deleted:
 * the policy is removed first. The database prevents it too.
 */
export async function deleteUserAttribute(
  deps: DataAccessDeps,
  actor: Actor,
  target: { workspaceId: string; attributeId: string },
): Promise<void> {
  const inUse = (datasets: number) =>
    new AppError("conflict", "A row policy uses this attribute", {
      details: { reason: "in_use", datasets },
    });
  try {
    await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, target.workspaceId);
      const row = await attributeRow(tx, target.workspaceId, target.attributeId);
      const [used] = await tx
        .select({ datasets: sql<number>`count(distinct ${datasetRowPolicy.datasetId})::int` })
        .from(datasetRowPolicy)
        .where(eq(datasetRowPolicy.attributeId, row.id));
      if ((used?.datasets ?? 0) > 0) throw inUse(used?.datasets ?? 0);
      const [given] = await tx
        .select({ values: count() })
        .from(userAttributeValue)
        .where(eq(userAttributeValue.attributeId, row.id));
      await tx.delete(userAttribute).where(eq(userAttribute.id, row.id));
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "data_access.attribute_deleted",
        entityType: "user_attribute",
        entityId: row.id,
        before: { key: row.key, type: row.valueType, values: given?.values ?? 0 },
        after: null,
      });
    });
  } catch (error) {
    // Someone added a policy with this attribute between the check and the deletion.
    if (violatesConstraint(error, "dataset_row_policy_attribute_fk")) throw inUse(1);
    throw error;
  }
}

// ── What each person or group has ──────────────────────────────────────────────────

/** To whom a value is given: to a workspace person or to one of its groups. */
export type GrantSubject = { userId: string } | { groupId: string };

const subjectFilter = (subject: GrantSubject) =>
  "userId" in subject
    ? eq(userAttributeValue.userId, subject.userId)
    : eq(userAttributeValue.groupId, subject.groupId);

function grantOf(rows: readonly { isAll: boolean; value: string | null }[]): AttributeGrant {
  return mergeGrants(
    rows.map((row) =>
      row.isAll ? { all: true } : { all: false, values: row.value === null ? [] : [row.value] },
    ),
  );
}

async function assertSubject(db: DatabaseExecutor, workspaceId: string, subject: GrantSubject) {
  const id = "userId" in subject ? subject.userId : subject.groupId;
  const missing = () => new AppError("not_found", "The person or group is not in this workspace");
  if (!isUuid(id)) throw missing();
  const rows =
    "userId" in subject
      ? await db
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, subject.userId)))
      : await db
          .select({ id: group.id })
          .from(group)
          .where(and(eq(group.workspaceId, workspaceId), eq(group.id, subject.groupId)));
  if (rows.length === 0) throw missing();
}

/** What each person and each group have in an attribute. */
export async function listAttributeGrants(
  deps: DataAccessDeps,
  actor: Actor,
  target: { workspaceId: string; attributeId: string },
): Promise<{ subject: GrantSubject; grant: AttributeGrant }[]> {
  await assertManager(deps.db, actor, target.workspaceId);
  const attribute = await attributeRow(deps.db, target.workspaceId, target.attributeId);
  const rows = await deps.db
    .select()
    .from(userAttributeValue)
    .where(eq(userAttributeValue.attributeId, attribute.id))
    .orderBy(asc(userAttributeValue.createdAt), asc(userAttributeValue.id));
  const bySubject = new Map<string, { subject: GrantSubject; rows: typeof rows }>();
  for (const row of rows) {
    const subject: GrantSubject | null =
      row.userId !== null
        ? { userId: row.userId }
        : row.groupId !== null
          ? { groupId: row.groupId }
          : null;
    if (subject === null) continue;
    const key = JSON.stringify(subject);
    const found = bySubject.get(key);
    if (found) found.rows.push(row);
    else bySubject.set(key, { subject, rows: [row] });
  }
  return [...bySubject.values()].map((entry) => ({
    subject: entry.subject,
    grant: grantOf(entry.rows),
  }));
}

/**
 * Sets what a person or a group has in an attribute, whole: the wildcard, a list of values, or
 * nothing (an empty list). It replaces what they had.
 *
 * Whoever administers data access can give any value, also the wildcard and also to themselves:
 * that permission is that of deciding who sees what. It stays in the audit.
 */
export async function setAttributeGrant(
  deps: DataAccessDeps,
  actor: Actor,
  input: {
    workspaceId: string;
    attributeId: string;
    subject: GrantSubject;
    grant: { all: true } | { all: false; values: readonly unknown[] };
  },
): Promise<AttributeGrant> {
  return deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, input.workspaceId);
    const attribute = await attributeRow(tx, input.workspaceId, input.attributeId);
    await assertSubject(tx, input.workspaceId, input.subject);

    let next: AttributeGrant;
    if (input.grant.all) next = { all: true };
    else {
      if (!Array.isArray(input.grant.values)) {
        throw invalid("values", "invalid", "The values must be a list");
      }
      if (input.grant.values.length > USER_ATTRIBUTE_MAX_VALUES) {
        throw invalid("values", "too_many", "Too many values for one attribute");
      }
      const values: string[] = [];
      input.grant.values.forEach((raw, index) => {
        const value = normalizeAttributeValue(attribute.valueType, raw);
        if (value === null) {
          throw invalid(`values[${index}]`, "invalid", "A value does not match the attribute type");
        }
        values.push(value);
      });
      next = mergeGrants([{ all: false, values }]);
    }

    // The attribute lock orders two simultaneous changes on the same subject.
    await tx
      .select({ id: userAttribute.id })
      .from(userAttribute)
      .where(eq(userAttribute.id, attribute.id))
      .for("update");
    const mine = and(
      eq(userAttributeValue.attributeId, attribute.id),
      subjectFilter(input.subject),
    );
    const before = grantOf(await tx.select().from(userAttributeValue).where(mine));
    await tx.delete(userAttributeValue).where(mine);
    const base = {
      workspaceId: attribute.workspaceId,
      attributeId: attribute.id,
      userId: "userId" in input.subject ? input.subject.userId : null,
      groupId: "groupId" in input.subject ? input.subject.groupId : null,
    };
    if (next.all) await tx.insert(userAttributeValue).values({ ...base, isAll: true });
    else if (next.values.length > 0) {
      await tx
        .insert(userAttributeValue)
        .values(next.values.map((value) => ({ ...base, isAll: false, value })));
    }
    await recordAudit(tx, {
      workspaceId: attribute.workspaceId,
      actorId: actor.userId,
      action: "data_access.grant_set",
      entityType: "user_attribute",
      entityId: attribute.id,
      before: { key: attribute.key, subject: input.subject, grant: before },
      after: { key: attribute.key, subject: input.subject, grant: next },
    });
    return next;
  });
}

// ── A dataset's policy ──────────────────────────────────────────────────────────

export interface DatasetAccessTarget {
  workspaceId: string;
  datasetId: string;
}

export interface DatasetRowPolicyView {
  column: string;
  attributeId: string;
  attribute: string;
  attributeType: UserAttributeType;
  operator: RowPolicyOperator;
}

/**
 * With which version someone confirmed a rule on a name that says a place (ADR 0349). It goes only
 * on those: a column with a name of its own has nothing to confirm.
 */
interface Confirmed {
  confirmedVersionId?: string | null;
}

/** A dataset's policy as it is saved and shown. */
export interface DatasetAccess {
  rows: (DatasetRowPolicyView & Confirmed)[];
  columns: ({ column: string; class: ProtectedColumnClass } & Confirmed)[];
}

/** What whoever saves a policy says of the columns named by their place (ADR 0349). */
interface Confirmation {
  /** Those they confirm again, with what `version` brings. A new rule needs no mention. */
  confirm?: readonly string[] | undefined;
  /** The number of the published version they were looking at. Without it, that of now. */
  version?: number | undefined;
}

/** What is sent to set it. A column with class `normal` is a column without a class. */
export interface DatasetAccessInput extends DatasetAccessTarget, Confirmation {
  rows: readonly { column: string; attributeId: string; operator?: RowPolicyOperator }[];
  columns: readonly { column: string; class: ColumnClass }[];
}

async function datasetRow(db: DatabaseExecutor, target: DatasetAccessTarget, lock = false) {
  const missing = () => new AppError("not_found", "Dataset not found");
  if (!isUuid(target.datasetId)) throw missing();
  const query = db
    .select({ id: dataset.id, workspaceId: dataset.workspaceId })
    .from(dataset)
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw missing();
  return row;
}

async function readDatasetAccess(db: DatabaseExecutor, datasetId: string): Promise<DatasetAccess> {
  const rows = await db
    .select({
      column: datasetRowPolicy.columnName,
      attributeId: datasetRowPolicy.attributeId,
      attribute: userAttribute.key,
      attributeType: userAttribute.valueType,
      operator: datasetRowPolicy.operator,
      confirmedVersionId: datasetRowPolicy.confirmedVersionId,
    })
    .from(datasetRowPolicy)
    .innerJoin(userAttribute, eq(userAttribute.id, datasetRowPolicy.attributeId))
    .where(eq(datasetRowPolicy.datasetId, datasetId))
    .orderBy(asc(datasetRowPolicy.columnName), asc(userAttribute.key));
  const columns = await db
    .select({
      column: datasetColumnClass.columnName,
      class: datasetColumnClass.class,
      confirmedVersionId: datasetColumnClass.confirmedVersionId,
    })
    .from(datasetColumnClass)
    .where(eq(datasetColumnClass.datasetId, datasetId))
    .orderBy(asc(datasetColumnClass.columnName));
  return { rows: rows.map(onlyOnPlaces), columns: columns.map(onlyOnPlaces) };
}

/** The confirmation of a column with a name of its own is not told: it does not count. */
function onlyOnPlaces<R extends { column: string } & Confirmed>(rule: R): R {
  if (isPositionalColumnName(rule.column)) return rule;
  const { confirmedVersionId: _none, ...plain } = rule;
  return plain as R;
}

/**
 * With which version each rule is left confirmed when a policy is saved. A rule there already was
 * keeps its own, so that changing another column does not confirm it on the way; a new one, or one
 * whoever saves confirms, takes the version they were looking at. If what is published is by then
 * another query, it is still unconfirmed.
 */
async function confirmations(
  tx: DatabaseExecutor,
  datasetId: string,
  before: DatasetAccess,
  { confirm = [], version }: Confirmation,
): Promise<(kind: "row" | "class", column: string) => string | null> {
  const [seen] = await tx
    .select({ id: datasetVersion.id })
    .from(datasetVersion)
    .innerJoin(dataset, eq(dataset.id, datasetVersion.datasetId))
    .where(
      and(
        eq(datasetVersion.datasetId, datasetId),
        version === undefined
          ? eq(datasetVersion.id, dataset.publishedVersionId)
          : eq(datasetVersion.number, version),
      ),
    );
  // Apart, because a column may carry a filter from one day and a class from another.
  const dates = (rules: readonly ({ column: string } & Confirmed)[]) =>
    new Map(rules.map((rule) => [rule.column, rule.confirmedVersionId ?? null]));
  const kept = { row: dates(before.rows), class: dates(before.columns) };
  return (kind, column) => {
    if (!isPositionalColumnName(column)) return null;
    const old = confirm.includes(column) ? undefined : kept[kind].get(column);
    return old === undefined ? (seen?.id ?? null) : old;
  };
}

/**
 * Of a rule (`r`) on a name that says a place, the columns it is confirmed among: those of the
 * published version, if with the one it was confirmed the query was the same and brought the same
 * columns. Empty otherwise, and if that version did not measure its columns.
 */
const confirmedAmong = sql`case when r.column_name ~ ${POSITIONAL_COLUMN_PATTERN} then (
    select jsonb_path_query_array(p.definition, '$.columns[*].name')
      from dataset d
      join dataset_version p on p.id = d.published_version_id
      join dataset_version c on c.id = r.confirmed_version_id
     where d.id = r.dataset_id
       and c.query_text = p.query_text
       and jsonb_path_query_array(p.definition, '$.columns[*].name') <> '[]'::jsonb
       and jsonb_path_query_array(c.definition, '$.columns[*].name')
           = jsonb_path_query_array(p.definition, '$.columns[*].name')
  ) end`;

/**
 * The columns the policy names by their place that nobody has confirmed for what is published.
 * While there is one, the dataset delivers nothing (ADR 0349). Without a published version nobody
 * reads it: there is nothing to confirm.
 */
export async function unconfirmedColumns(
  db: DatabaseExecutor,
  datasetId: string,
): Promise<string[]> {
  const found = await db.execute<{ column_name: string }>(sql`
    select distinct r.column_name
      from (select dataset_id, column_name, confirmed_version_id from dataset_row_policy
            union all
            select dataset_id, column_name, confirmed_version_id from dataset_column_class) r
      join dataset d on d.id = r.dataset_id and d.published_version_id is not null
     where r.dataset_id = ${datasetId}
       and r.column_name ~ ${POSITIONAL_COLUMN_PATTERN}
       and ${confirmedAmong} is null
     order by r.column_name`);
  return found.rows.map((row) => row.column_name);
}

/** The policy of a dataset. Empty if it has none. */
export async function getDatasetAccess(
  deps: DataAccessDeps,
  actor: Actor,
  target: DatasetAccessTarget,
): Promise<DatasetAccess> {
  await assertManager(deps.db, actor, target.workspaceId);
  const row = await datasetRow(deps.db, target);
  return readDatasetAccess(deps.db, row.id);
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The fingerprint of the saved policy of a dataset: two equal policies give the same, regardless of
 * the order in which they were read. Whoever changes the policy from a screen says which one they
 * saw (`expectedRevision`); if in between someone saved another, their change does not get in and
 * does not overwrite the other's.
 */
export function datasetAccessRevision(access: DatasetAccess): string {
  const seen = ({ confirmedVersionId }: Confirmed) =>
    confirmedVersionId === undefined ? [] : [confirmedVersionId];
  const rows = access.rows
    .map((rule) => JSON.stringify([rule.column, rule.attributeId, rule.operator, ...seen(rule)]))
    .sort(byCodeUnit);
  const columns = access.columns
    .map((rule) => JSON.stringify([rule.column, rule.class, ...seen(rule)]))
    .sort(byCodeUnit);
  return createHash("sha256").update(JSON.stringify({ rows, columns })).digest("base64url");
}

/** The classes that are saved: a column with class `normal` is a column without a class. */
function protectedClassRules(
  columns: readonly { column: string; class: ColumnClass }[],
): ColumnClassRule[] {
  return columns.flatMap((rule, index) => {
    if (rule.class === "normal") return [];
    if (!isProtectedColumnClass(rule.class)) {
      throw invalid(`columns[${index}].class`, "invalid", "Unknown column class");
    }
    return [{ column: rule.column, class: rule.class }];
  });
}

/** What is sent to set only the column classes. */
export interface DatasetColumnClassesInput extends DatasetAccessTarget, Confirmation {
  /**
   * All the columns with a class. One that does not come, or comes `normal`, is left without a
   * class.
   */
  columns: readonly { column: string; class: ColumnClass }[];
  /** The fingerprint of the policy whoever sends the change saw (`datasetAccessRevision`). */
  expectedRevision: string;
}

/**
 * Sets the column classes of a dataset and leaves its row policies as they are: it reads them
 * inside the same transaction, with the dataset lock, so a change of classes never takes away a row
 * policy another person just saved.
 *
 * The change gets in only if the saved policy is the one whoever sends it saw. If another person
 * changed it in between it answers `conflict` (reason `stale_access`) and writes nothing: without
 * this, whoever saves with an old list would remove the mark from a column the other just marked. A
 * change that leaves everything the same neither writes nor notes anything.
 */
export async function setDatasetColumnClasses(
  deps: DataAccessDeps,
  actor: Actor,
  input: DatasetColumnClassesInput,
): Promise<DatasetAccess> {
  if (!Array.isArray(input.columns)) {
    throw invalid("columns", "invalid", "The column classes must be a list");
  }
  return deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, input.workspaceId);
    const row = await datasetRow(tx, input, true);
    const before = await readDatasetAccess(tx, row.id);
    if (datasetAccessRevision(before) !== input.expectedRevision) {
      throw new AppError("conflict", "The access policy changed since it was read", {
        details: { reason: "stale_access" },
      });
    }

    // A column named twice does not say which of the two classes holds, even if one is normal.
    const named = new Set<string>();
    input.columns.forEach((rule, index) => {
      if (named.has(rule.column)) {
        throw new AppError("validation_failed", "The access policy is not valid", {
          details: {
            reason: "invalid_access_policy",
            problems: [{ path: `columns[${index}].column`, problem: "duplicate" }],
          },
        });
      }
      named.add(rule.column);
    });
    const classes = protectedClassRules(input.columns);
    // Only what changes is checked: the row policies stay as saved.
    const problems = checkDataAccessPolicy({ rows: [], columns: classes });
    if (problems.length > 0) {
      throw new AppError("validation_failed", "The access policy is not valid", {
        details: { reason: "invalid_access_policy", problems },
      });
    }

    const confirmed = await confirmations(tx, row.id, before, input);
    const next: DatasetAccess = {
      rows: before.rows.map((rule) =>
        onlyOnPlaces({ ...rule, confirmedVersionId: confirmed("row", rule.column) }),
      ),
      columns: classes.map((rule) =>
        onlyOnPlaces({ ...rule, confirmedVersionId: confirmed("class", rule.column) }),
      ),
    };
    if (datasetAccessRevision(next) === datasetAccessRevision(before)) return before;

    for (const column of new Set(input.confirm)) {
      await tx
        .update(datasetRowPolicy)
        .set({ confirmedVersionId: confirmed("row", column) })
        .where(
          and(eq(datasetRowPolicy.datasetId, row.id), eq(datasetRowPolicy.columnName, column)),
        );
    }

    await tx.delete(datasetColumnClass).where(eq(datasetColumnClass.datasetId, row.id));
    if (classes.length > 0) {
      await tx.insert(datasetColumnClass).values(
        classes.map((rule) => ({
          workspaceId: row.workspaceId,
          datasetId: row.id,
          columnName: rule.column,
          class: rule.class,
          confirmedVersionId: confirmed("class", rule.column),
        })),
      );
    }
    const after = await readDatasetAccess(tx, row.id);
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_access.policy_set",
      entityType: "dataset",
      entityId: row.id,
      before,
      after,
    });
    return after;
  });
}

/** From where a page of `listOpenDatasets` goes on: the last one the previous one brought. */
export interface OpenDatasetsCursor {
  /** The name as the database orders it (`lower(name)`). */
  key: string;
  id: string;
}

/** A page of the published datasets of a connection that have no policy. */
export interface OpenDatasets {
  /** How many there are in total, not only those of this page. */
  total: number;
  /** Those of this page, by name. */
  datasets: { id: string; name: string }[];
  /** With what to ask for the next page. `null` if there are no more. */
  next: OpenDatasetsCursor | null;
}

interface OpenDatasetsRow extends Record<string, unknown> {
  found: number;
  total: number;
  page: { id: string; name: string; key: string }[];
}

/**
 * The other published datasets of a dataset's connection that have neither a row policy nor a
 * column class. They keep delivering everything they read to whoever can see them, also if they
 * read the same table as a protected dataset (ADR 0032, "What this contract does not cover"): whoever
 * administers access sees them before considering a piece of data protected. Asks for
 * `data_access.manage`.
 *
 * They go by pages, in name order, and each page says from where the other goes on: the list can be
 * read whole however long it is. The count and the page come from a single query.
 */
export async function listOpenDatasets(
  deps: DataAccessDeps,
  actor: Actor,
  target: DatasetAccessTarget & { limit: number; after?: OpenDatasetsCursor | undefined },
): Promise<OpenDatasets> {
  await assertManager(deps.db, actor, target.workspaceId);
  const missing = () => new AppError("not_found", "Dataset not found");
  if (!isUuid(target.datasetId)) throw missing();
  if (!Number.isInteger(target.limit) || target.limit < 1) {
    throw invalid("limit", "invalid", "The page size must be a positive whole number");
  }
  if (target.after !== undefined && !isUuid(target.after.id)) {
    throw invalid("after", "invalid", "The page cursor is not valid");
  }
  const from =
    target.after === undefined
      ? sql``
      : sql`where (o.key, o.id) > (${target.after.key}::text, ${target.after.id}::uuid)`;
  const found = await deps.db.execute<OpenDatasetsRow>(sql`
    with target as (
      select t.connection_id
        from dataset t
       where t.id = ${target.datasetId} and t.workspace_id = ${target.workspaceId}
    ),
    open as (
      select d.id, d.name, lower(d.name) as key
        from dataset d
        join target on target.connection_id = d.connection_id
       where d.workspace_id = ${target.workspaceId}
         and d.id <> ${target.datasetId}
         and d.published_version_id is not null
         and not exists (select 1 from dataset_row_policy p where p.dataset_id = d.id)
         and not exists (select 1 from dataset_column_class c where c.dataset_id = d.id)
    ),
    page as (
      select o.id, o.name, o.key from open o ${from} order by o.key, o.id limit ${target.limit + 1}
    )
    select (select count(*) from target)::int as found,
           (select count(*) from open)::int as total,
           (select coalesce(
                     json_agg(json_build_object('id', page.id, 'name', page.name, 'key', page.key)
                              order by page.key, page.id),
                     '[]'::json)
              from page) as page
  `);
  const row = found.rows[0];
  if (!row || row.found === 0) throw missing();
  const shown = row.page.slice(0, target.limit);
  const last = shown.at(-1);
  return {
    total: row.total,
    datasets: shown.map(({ id, name }) => ({ id, name })),
    next: row.page.length > target.limit && last ? { key: last.key, id: last.id } : null,
  };
}

/**
 * Sets the policy of a dataset, whole: its row policies and its column classes. It replaces the
 * previous one; with both lists empty, the dataset is left without a policy. It holds for all
 * versions of the dataset, those that already exist and those to come.
 */
export async function setDatasetAccess(
  deps: DataAccessDeps,
  actor: Actor,
  input: DatasetAccessInput,
): Promise<DatasetAccess> {
  if (!Array.isArray(input.rows) || !Array.isArray(input.columns)) {
    throw invalid("rows", "invalid", "The policy needs its two lists");
  }
  return deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, input.workspaceId);
    // The dataset lock orders two simultaneous policy changes.
    const row = await datasetRow(tx, input, true);

    const ids = [...new Set(input.rows.map((rule) => rule.attributeId))];
    if (!ids.every(isUuid)) throw invalid("rows", "unknown_attribute", "Unknown attribute");
    const attributes =
      ids.length === 0
        ? []
        : await tx
            .select()
            .from(userAttribute)
            .where(
              and(eq(userAttribute.workspaceId, row.workspaceId), inArray(userAttribute.id, ids)),
            );
    const byId = new Map(attributes.map((attribute) => [attribute.id, attribute]));

    const rules = input.rows.map((rule, index) => {
      const attribute = byId.get(rule.attributeId);
      if (!attribute) {
        throw invalid(`rows[${index}].attributeId`, "unknown_attribute", "Unknown attribute");
      }
      const operator = rule.operator ?? "in";
      if (!isRowPolicyOperator(operator)) {
        throw invalid(`rows[${index}].operator`, "invalid", "Unknown operator");
      }
      return { column: rule.column, attribute, operator };
    });
    const classes = protectedClassRules(input.columns);
    const policy: DataAccessPolicy = {
      rows: rules.map((rule) => ({
        column: rule.column,
        attribute: rule.attribute.key,
        attributeType: rule.attribute.valueType,
        operator: rule.operator,
      })),
      columns: classes,
    };
    const problems = checkDataAccessPolicy(policy);
    if (problems.length > 0) {
      throw new AppError("validation_failed", "The access policy is not valid", {
        details: { reason: "invalid_access_policy", problems },
      });
    }

    const before = await readDatasetAccess(tx, row.id);
    const confirmed = await confirmations(tx, row.id, before, input);
    await tx.delete(datasetRowPolicy).where(eq(datasetRowPolicy.datasetId, row.id));
    await tx.delete(datasetColumnClass).where(eq(datasetColumnClass.datasetId, row.id));
    if (rules.length > 0) {
      await tx.insert(datasetRowPolicy).values(
        rules.map((rule) => ({
          workspaceId: row.workspaceId,
          datasetId: row.id,
          columnName: rule.column,
          attributeId: rule.attribute.id,
          operator: rule.operator,
          confirmedVersionId: confirmed("row", rule.column),
        })),
      );
    }
    if (classes.length > 0) {
      await tx.insert(datasetColumnClass).values(
        classes.map((rule) => ({
          workspaceId: row.workspaceId,
          datasetId: row.id,
          columnName: rule.column,
          class: rule.class,
          confirmedVersionId: confirmed("class", rule.column),
        })),
      );
    }
    const after = await readDatasetAccess(tx, row.id);
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_access.policy_set",
      entityType: "dataset",
      entityId: row.id,
      before,
      after,
    });
    return after;
  });
}

// ── What the engine asks ───────────────────────────────────────────────────────────

/**
 * Who is going to read what is decided: the person, or an agent with their permissions (ADR 0271).
 * To an agent the sensitive columns always arrive empty, even if the person sees them: what it
 * reads leaves the app towards a model.
 */
export type DataReader = "person" | "agent";

const seesSensitive = (
  actor: Actor,
  reader: DataReader,
  resource: { workspaceId: string; id?: string },
): boolean =>
  reader === "person" && can(actor, "sensitive_data.view", { type: "query", ...resource });

/** About which datasets it is asked: one, or all those of some connections. */
type AccessScope = { datasetId: string } | { connectionIds: readonly string[] };

interface AccessFacts {
  policy: DataAccessPolicy;
  grants: Map<string, AttributeGrant>;
}

const amongOf = (column: string, among: string[] | null) =>
  isPositionalColumnName(column) ? { confirmedAmong: among } : {};

interface FactRow extends Record<string, unknown> {
  kind: "row" | "column" | "grant";
  column_name: string | null;
  attribute: string | null;
  value_type: string | null;
  detail: string | null;
  is_all: boolean | null;
  value: string | null;
  among: string[] | null;
}

/**
 * The facts of a decision, in a single query and therefore from a single snapshot of the database:
 * the row policies and column classes of the requested datasets, and what the person has in each
 * attribute, on their own and through their groups.
 */
async function accessFacts(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  scope: AccessScope,
): Promise<AccessFacts> {
  // An actor from another workspace decides nothing here: without this, their facts would come out
  // empty and a dataset with a policy would seem not to have one.
  if (actor.workspaceId !== workspaceId || !isUuid(actor.userId) || !isUuid(workspaceId)) {
    throw new AppError("forbidden", "Not a member of this workspace", {
      details: { reason: "other_workspace" },
    });
  }
  const who = { workspaceId, userId: actor.userId };
  const inScope =
    "datasetId" in scope
      ? sql`d.id = ${scope.datasetId}`
      : sql`d.connection_id in (${sql.join(
          scope.connectionIds.map((id) => sql`${id}`),
          sql`, `,
        )})`;
  const result = await db.execute<FactRow>(sql`
    with scope as (
      select d.id from dataset d where d.workspace_id = ${who.workspaceId} and ${inScope}
    )
    select 'row' as kind, r.column_name, a.key as attribute, a.value_type, r.operator as detail,
           null::boolean as is_all, null::text as value, ${confirmedAmong} as among
      from dataset_row_policy r
      join scope s on s.id = r.dataset_id
      join user_attribute a on a.id = r.attribute_id
    union all
    select 'column', r.column_name, null, null, r.class, null, null, ${confirmedAmong}
      from dataset_column_class r
      join scope s on s.id = r.dataset_id
    union all
    select 'grant', null, a.key, a.value_type, null, v.is_all, v.value, null
      from user_attribute_value v
      join user_attribute a on a.id = v.attribute_id
     where v.workspace_id = ${who.workspaceId}
       and (v.user_id = ${who.userId}
            or v.group_id in (
              select gm.group_id from group_member gm
               where gm.workspace_id = ${who.workspaceId} and gm.user_id = ${who.userId}))
  `);

  const rows: DataAccessPolicy["rows"][number][] = [];
  const columns: DataAccessPolicy["columns"][number][] = [];
  const given = new Map<string, AttributeGrant[]>();
  for (const fact of result.rows) {
    if (fact.kind === "row") {
      // What is not recognized is not discarded: a broken rule closes the whole dataset.
      if (
        fact.column_name === null ||
        fact.attribute === null ||
        !isUserAttributeType(fact.value_type) ||
        !isRowPolicyOperator(fact.detail)
      ) {
        throw new AppError("internal", "A stored row policy is not valid");
      }
      rows.push({
        column: fact.column_name,
        attribute: fact.attribute,
        attributeType: fact.value_type,
        operator: fact.detail,
        ...amongOf(fact.column_name, fact.among),
      });
    } else if (fact.kind === "column") {
      if (fact.column_name === null || !isProtectedColumnClass(fact.detail)) {
        throw new AppError("internal", "A stored column class is not valid");
      }
      columns.push({
        column: fact.column_name,
        class: fact.detail,
        ...amongOf(fact.column_name, fact.among),
      });
    } else if (fact.attribute !== null) {
      const grant: AttributeGrant =
        fact.is_all === true
          ? { all: true }
          : { all: false, values: fact.value === null ? [] : [fact.value] };
      const list = given.get(fact.attribute);
      if (list) list.push(grant);
      else given.set(fact.attribute, [grant]);
    }
  }
  const grants = new Map<string, AttributeGrant>();
  for (const [key, list] of given) grants.set(key, mergeGrants(list));
  return { policy: { rows, columns }, grants };
}

/** The columns of the published version, or none if it is not published. */
async function publishedColumns(
  db: DatabaseExecutor,
  { workspaceId, datasetId }: DatasetAccessTarget,
): Promise<readonly DatasetColumn[]> {
  const [row] = await db
    .select({ definition: datasetVersion.definition })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)));
  return row === undefined ? [] : datasetDefinitionDocument.parse(row.definition).value.columns;
}

/**
 * What whoever asks receives of this dataset: which rows, which columns empty and which do not
 * arrive. `null` if the dataset has no policy: it behaves as before this contract.
 *
 * A calculated column is as closed as the most closed of those it comes from (ADR 0520), so it is decided with the
 * columns that are going to be read: `columns`, if whoever asks already has them, or those of the published
 * version.
 *
 * `actor` is that of the request, already read again from the database.
 */
export async function datasetAccessDecision(
  db: DatabaseExecutor,
  actor: Actor,
  target: DatasetAccessTarget & { readonly columns: readonly DatasetColumn[] | "published" },
  reader: DataReader = "person",
): Promise<AccessDecision | null> {
  if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
  const facts = await accessFacts(db, actor, target.workspaceId, { datasetId: target.datasetId });
  const subject: AccessSubject = {
    grants: facts.grants,
    seesSensitive: seesSensitive(actor, reader, {
      workspaceId: target.workspaceId,
      id: target.datasetId,
    }),
  };
  const decision = decideAccess(facts.policy, subject);
  // Nothing closed by column: there is nothing a calculation could take out.
  if (decision === null || (decision.masked.length === 0 && decision.hidden.length === 0)) {
    return decision;
  }
  const columns =
    target.columns === "published" ? await publishedColumns(db, target) : target.columns;
  return accessOverCalculated(decision, columns);
}

/**
 * Says which columns of a dataset the workspace keeps from everyone (ADR 0032), also those calculated with one
 * of them. `columns`: all those the dataset has.
 */
export async function keptColumns(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<(dataset: string, columns: readonly DatasetColumn[]) => ReadonlySet<string>> {
  const rows = await db
    .select({ dataset: datasetColumnClass.datasetId, column: datasetColumnClass.columnName })
    .from(datasetColumnClass)
    .where(
      and(eq(datasetColumnClass.workspaceId, workspaceId), eq(datasetColumnClass.class, "hidden")),
    );
  const kept = new Map<string, string[]>();
  for (const one of rows) {
    const id = one.dataset.toLowerCase();
    kept.set(id, [...(kept.get(id) ?? []), one.column]);
  }
  return (dataset, columns) => withCalculatedFrom(kept.get(dataset.toLowerCase()) ?? [], columns);
}

/** The workspace datasets with a row policy: in the others no row is withheld. */
export async function datasetsWithRowPolicy(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ datasetId: datasetRowPolicy.datasetId })
    .from(datasetRowPolicy)
    .innerJoin(dataset, eq(dataset.id, datasetRowPolicy.datasetId))
    .where(eq(dataset.workspaceId, workspaceId));
  return rows.map((row) => row.datasetId);
}

/**
 * A dataset's policy and what whoever asks has been granted, without deciding: the model engine
 * decides it itself, because a table's policy limits those related to it.
 */
export async function datasetAccessFacts(
  db: DatabaseExecutor,
  actor: Actor,
  target: DatasetAccessTarget,
  reader: DataReader = "person",
): Promise<{ policy: DataAccessPolicy; subject: AccessSubject }> {
  if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
  const facts = await accessFacts(db, actor, target.workspaceId, { datasetId: target.datasetId });
  return {
    policy: facts.policy,
    subject: {
      grants: facts.grants,
      seesSensitive: seesSensitive(actor, reader, {
        workspaceId: target.workspaceId,
        id: target.datasetId,
      }),
    },
  };
}

/** What a connection demands of whoever asks. */
export interface ConnectionAccess {
  /** True if some dataset of the connection has a row policy or a column class. */
  readonly governed: boolean;
  /** True if whoever asks sees everything there is in the connection. */
  readonly full: boolean;
}

/**
 * What protects a connection and whether whoever asks sees it all. A connection whose datasets have
 * no policy restricts nobody. If it cannot be known, the most closed is answered.
 */
export async function connectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
  reader: DataReader = "person",
): Promise<ConnectionAccess> {
  if (!isUuid(target.connectionId)) return { governed: true, full: false };
  const facts = await accessFacts(db, actor, target.workspaceId, {
    // Only the connection itself: a session over it reaches no tables of any other, not even those
    // of another file connection of the workspace (ADR 0064).
    connectionIds: [target.connectionId],
  });
  const governance: ConnectionGovernance = {
    attributes: [...new Set(facts.policy.rows.map((rule) => rule.attribute))],
    protectedColumns: facts.policy.columns.length > 0,
  };
  const full = hasFullAccess(governance, {
    grants: facts.grants,
    seesSensitive: seesSensitive(actor, reader, { workspaceId: target.workspaceId }),
  });
  return { governed: governance.attributes.length > 0 || governance.protectedColumns, full };
}

/**
 * Does whoever asks see everything there is in the connection? It is what is demanded for free SQL
 * (a loose query, a draft) and to publish, move or delete a dataset.
 */
export async function hasFullConnectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
  reader: DataReader = "person",
): Promise<boolean> {
  return (await connectionAccess(db, actor, target, reader)).full;
}

/**
 * Throws `forbidden` (reason `data_access_restricted`) if whoever asks does not see the whole
 * connection. If they see it, it returns what it found: the caller may need to know whether the
 * connection has policies (the engine does not save the source's message when there are any).
 */
export async function assertFullConnectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
  reader: DataReader = "person",
): Promise<ConnectionAccess> {
  const found = await connectionAccess(db, actor, target, reader);
  if (found.full) return found;
  throw new AppError("forbidden", "Not allowed: this connection has data you cannot see in full", {
    details: { reason: "data_access_restricted" },
  });
}
