/**
 * Acceso a datos por fila y columna (tarea 25 de F1, ADR 0032), del lado de la app.
 *
 * Dos partes:
 * - Administrar: los atributos de usuario de un espacio, lo que cada persona o grupo tiene en
 *   cada uno, y la política de cada dataset (políticas de fila y clases de columna). Todo pide
 *   `data_access.manage` y deja su fila de auditoría en la misma transacción. Las rutas y las
 *   pantallas que usan esto llegan en F4 (tarea 17).
 * - Decidir: lo que el motor de consultas pregunta en cada ejecución. `datasetAccessDecision`
 *   dice qué filas y columnas de un dataset recibe quien pide, y `assertFullAccess` dice si
 *   puede correr SQL libre contra una conexión. Las reglas están en `@mixto/core`
 *   (`data-access.ts`); este archivo solo trae los hechos de la base.
 *
 * Los hechos de una decisión se leen con una sola consulta: la política y lo que la persona
 * tiene salen de la misma foto de la base. Un cambio de política a medio hacer no se mezcla
 * nunca con los valores de antes o de después.
 */
import {
  type AccessDecision,
  type AccessSubject,
  type Actor,
  AppError,
  type AttributeGrant,
  assertCan,
  type ColumnClass,
  type ConnectionGovernance,
  can,
  checkDataAccessPolicy,
  type DataAccessPolicy,
  decideAccess,
  hasFullAccess,
  isProtectedColumnClass,
  isRowPolicyOperator,
  isUserAttributeKey,
  isUserAttributeType,
  isUuid,
  mergeGrants,
  normalizeAttributeValue,
  type ProtectedColumnClass,
  type RowPolicyOperator,
  USER_ATTRIBUTE_MAX_VALUES,
  type UserAttributeType,
} from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetColumnClass,
  datasetRowPolicy,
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

/** Vuelve a leer a quien pide y comprueba que puede administrar el acceso a datos. */
async function assertManager(db: DatabaseExecutor, actor: Actor, workspaceId: string) {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "data_access.manage", { type: "workspace", workspaceId });
}

// ── Atributos de usuario ───────────────────────────────────────────────────────────────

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

/** Los atributos del espacio, por clave. */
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

/** Crea un atributo. La clave y el tipo no cambian después. */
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
 * Borra un atributo con los valores que tenga dados. Si una política de fila lo usa, no se
 * borra: primero se quita la política. La base lo impide también.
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
    // Alguien sumó una política con este atributo entre la revisión y el borrado.
    if (violatesConstraint(error, "dataset_row_policy_attribute_fk")) throw inUse(1);
    throw error;
  }
}

// ── Lo que tiene cada persona o grupo ──────────────────────────────────────────────────

/** A quién se le da un valor: a una persona del espacio o a uno de sus grupos. */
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

/** Lo que cada persona y cada grupo tienen en un atributo. */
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
 * Fija lo que una persona o un grupo tiene en un atributo, entero: el comodín, una lista de
 * valores, o nada (una lista vacía). Reemplaza lo que tenía.
 *
 * Quien administra el acceso a datos puede dar cualquier valor, también el comodín y también a
 * sí mismo: ese permiso es el de decidir quién ve qué. Queda en la auditoría.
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

    // El candado del atributo ordena dos cambios simultáneos sobre el mismo sujeto.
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

// ── La política de un dataset ──────────────────────────────────────────────────────────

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

/** La política de un dataset como se guarda y se muestra. */
export interface DatasetAccess {
  rows: DatasetRowPolicyView[];
  columns: { column: string; class: ProtectedColumnClass }[];
}

/** Lo que se manda para fijarla. Una columna con clase `normal` es una columna sin clase. */
export interface DatasetAccessInput extends DatasetAccessTarget {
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
    })
    .from(datasetRowPolicy)
    .innerJoin(userAttribute, eq(userAttribute.id, datasetRowPolicy.attributeId))
    .where(eq(datasetRowPolicy.datasetId, datasetId))
    .orderBy(asc(datasetRowPolicy.columnName), asc(userAttribute.key));
  const columns = await db
    .select({ column: datasetColumnClass.columnName, class: datasetColumnClass.class })
    .from(datasetColumnClass)
    .where(eq(datasetColumnClass.datasetId, datasetId))
    .orderBy(asc(datasetColumnClass.columnName));
  return { rows, columns };
}

/** La política de un dataset. Vacía si no tiene ninguna. */
export async function getDatasetAccess(
  deps: DataAccessDeps,
  actor: Actor,
  target: DatasetAccessTarget,
): Promise<DatasetAccess> {
  await assertManager(deps.db, actor, target.workspaceId);
  const row = await datasetRow(deps.db, target);
  return readDatasetAccess(deps.db, row.id);
}

/**
 * Fija la política de un dataset, entera: sus políticas de fila y las clases de sus columnas.
 * Reemplaza la anterior; con las dos listas vacías, el dataset queda sin política. Vale para
 * todas las versiones del dataset, las que ya existen y las que vengan.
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
    // El candado del dataset ordena dos cambios de política simultáneos.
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
    const classes = input.columns.flatMap((rule, index) => {
      if (rule.class === "normal") return [];
      if (!isProtectedColumnClass(rule.class)) {
        throw invalid(`columns[${index}].class`, "invalid", "Unknown column class");
      }
      return [{ column: rule.column, class: rule.class }];
    });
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

// ── Lo que pregunta el motor ───────────────────────────────────────────────────────────

/** Sobre qué datasets se pregunta: uno, o todos los de unas conexiones. */
type AccessScope = { datasetId: string } | { connectionIds: readonly string[] };

interface AccessFacts {
  policy: DataAccessPolicy;
  grants: Map<string, AttributeGrant>;
}

interface FactRow extends Record<string, unknown> {
  kind: "row" | "column" | "grant";
  column_name: string | null;
  attribute: string | null;
  value_type: string | null;
  detail: string | null;
  is_all: boolean | null;
  value: string | null;
}

/**
 * Los hechos de una decisión, en una sola consulta y por eso de una sola foto de la base: las
 * políticas de fila y las clases de columna de los datasets pedidos, y lo que la persona tiene
 * en cada atributo, por sí misma y por sus grupos.
 */
async function accessFacts(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  scope: AccessScope,
): Promise<AccessFacts> {
  // Un actor de otro espacio no decide nada aquí: sin esto, sus hechos saldrían vacíos y un
  // dataset con política parecería no tenerla.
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
    select 'row' as kind, p.column_name, a.key as attribute, a.value_type, p.operator as detail,
           null::boolean as is_all, null::text as value
      from dataset_row_policy p
      join scope s on s.id = p.dataset_id
      join user_attribute a on a.id = p.attribute_id
    union all
    select 'column', c.column_name, null, null, c.class, null, null
      from dataset_column_class c
      join scope s on s.id = c.dataset_id
    union all
    select 'grant', null, a.key, a.value_type, null, v.is_all, v.value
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
      // Lo que no se reconoce no se descarta: una regla rota cierra el dataset entero.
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
      });
    } else if (fact.kind === "column") {
      if (fact.column_name === null || !isProtectedColumnClass(fact.detail)) {
        throw new AppError("internal", "A stored column class is not valid");
      }
      columns.push({ column: fact.column_name, class: fact.detail });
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

/**
 * Qué recibe quien pide de este dataset: qué filas, qué columnas vacías y cuáles no llegan.
 * `null` si el dataset no tiene política: se comporta como antes de este contrato.
 *
 * `actor` es el de la petición, ya vuelto a leer de la base.
 */
export async function datasetAccessDecision(
  db: DatabaseExecutor,
  actor: Actor,
  target: DatasetAccessTarget,
): Promise<AccessDecision | null> {
  if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
  const facts = await accessFacts(db, actor, target.workspaceId, { datasetId: target.datasetId });
  const subject: AccessSubject = {
    grants: facts.grants,
    seesSensitive: can(actor, "sensitive_data.view", {
      type: "query",
      workspaceId: target.workspaceId,
      id: target.datasetId,
    }),
  };
  return decideAccess(facts.policy, subject);
}

/** Los datasets del espacio con una política de filas: en los demás no se retiene ninguna fila. */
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
 * La política de un dataset y lo que quien pide tiene concedido, sin decidir: el motor del modelo
 * decide él, porque la política de una tabla limita a las que se relacionan con ella.
 */
export async function datasetAccessFacts(
  db: DatabaseExecutor,
  actor: Actor,
  target: DatasetAccessTarget,
): Promise<{ policy: DataAccessPolicy; subject: AccessSubject }> {
  if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
  const facts = await accessFacts(db, actor, target.workspaceId, { datasetId: target.datasetId });
  return {
    policy: facts.policy,
    subject: {
      grants: facts.grants,
      seesSensitive: can(actor, "sensitive_data.view", {
        type: "query",
        workspaceId: target.workspaceId,
        id: target.datasetId,
      }),
    },
  };
}

/** Lo que una conexión le exige a quien pide. */
export interface ConnectionAccess {
  /** Cierto si algún dataset de la conexión tiene una política de fila o una clase de columna. */
  readonly governed: boolean;
  /** Cierto si quien pide ve todo lo que hay en la conexión. */
  readonly full: boolean;
}

/**
 * Qué protege una conexión y si quien pide lo ve todo. Una conexión cuyos datasets no tienen
 * política no restringe a nadie. Si no se puede saber, se responde lo más cerrado.
 */
export async function connectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
): Promise<ConnectionAccess> {
  if (!isUuid(target.connectionId)) return { governed: true, full: false };
  const facts = await accessFacts(db, actor, target.workspaceId, {
    // Solo la conexión misma: una sesión sobre ella no llega a las tablas de ninguna otra, ni
    // siquiera a las de otra conexión de archivos del espacio (ADR 0064).
    connectionIds: [target.connectionId],
  });
  const governance: ConnectionGovernance = {
    attributes: [...new Set(facts.policy.rows.map((rule) => rule.attribute))],
    protectedColumns: facts.policy.columns.length > 0,
  };
  const full = hasFullAccess(governance, {
    grants: facts.grants,
    seesSensitive: can(actor, "sensitive_data.view", {
      type: "query",
      workspaceId: target.workspaceId,
    }),
  });
  return { governed: governance.attributes.length > 0 || governance.protectedColumns, full };
}

/**
 * ¿Ve quien pide todo lo que hay en la conexión? Es lo que se exige para el SQL libre (una
 * consulta suelta, un borrador) y para publicar, mover o borrar un dataset.
 */
export async function hasFullConnectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
): Promise<boolean> {
  return (await connectionAccess(db, actor, target)).full;
}

/**
 * Lanza `forbidden` (motivo `data_access_restricted`) si quien pide no ve toda la conexión.
 * Si la ve, devuelve lo que encontró: quien llama puede necesitar saber si la conexión tiene
 * políticas (el motor no guarda el mensaje de la fuente cuando las hay).
 */
export async function assertFullConnectionAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
): Promise<ConnectionAccess> {
  const found = await connectionAccess(db, actor, target);
  if (found.full) return found;
  throw new AppError("forbidden", "Not allowed: this connection has data you cannot see in full", {
    details: { reason: "data_access_restricted" },
  });
}
