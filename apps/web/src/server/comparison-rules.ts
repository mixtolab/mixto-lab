/**
 * Las reglas de comparación con nombre de un espacio (tarea 7 de F2, ADR 0162): crear, listar,
 * cambiar y borrar.
 *
 * - Todo pide `page.edit`: las reglas son de quien arma páginas. Quien mira no las lee; el
 *   servidor las aplica por él.
 * - El nombre es la llave con que una página nombra la regla: no cambia.
 * - Una regla de calendario se guarda solo si su dataset está publicado en el espacio y trae las
 *   dos columnas como fechas. Si después se borra o cambia, la regla queda y comparar con ella da
 *   un error con su ruta.
 *
 * Dos cambios a la vez: crear toma la fila del espacio (así el tope se cuenta de a uno); cambiar y
 * borrar toman la fila de la regla, que publicar una página toma con `for share`. Guardar una regla
 * de calendario toma su dataset con `for share`: borrarlo espera y entonces la ve entre sus usos.
 * La espera de un candado la corta el plazo de cada sentencia del pool de la app (ADR 0088).
 */
import {
  type Actor,
  AppError,
  assertCan,
  type CalendarAlignmentRule,
  COMPARISON_RULES_MAX,
  type ComparisonAlignment,
  type ComparisonRule,
  can,
  comparisonRuleDocument,
  type DatasetDefinition,
  datasetDefinitionDocument,
  isUuid,
  PAGE_NAME_PATTERN,
} from "@mixto/core";
import {
  comparisonRule,
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetVersion,
  findActor,
  page,
  pageVersion,
  recordAudit,
  workspace,
} from "@mixto/db";
import { and, asc, count, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { type CalendarProblem, calendarDatasetProblems } from "./comparison-calendar";
import type { DatasetUsage, DatasetUsageProvider } from "./datasets";
import { isUniqueViolation } from "./db-errors";

export interface ComparisonRuleDeps {
  db: Database;
}

export interface ComparisonRuleTarget {
  workspaceId: string;
  ruleId: string;
}

export interface StoredComparisonRule {
  id: string;
  name: string;
  alignment: ComparisonAlignment;
  /** Sube con cada cambio. Quien cambia la regla dice cuál vio. */
  revision: number;
  updatedAt: Date;
}

type Row = typeof comparisonRule.$inferSelect;

const notFound = () => new AppError("not_found", "Comparison rule not found");

async function assertRules(db: DatabaseExecutor, actor: Actor, workspaceId: string): Promise<void> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "page.edit", { type: "page", workspaceId });
}

/** Lo guardado, en la versión de esquema de hoy. Una más nueva que la app se rechaza. */
const storedOf = (row: Row): StoredComparisonRule => ({
  id: row.id,
  name: row.name,
  alignment: comparisonRuleDocument.parse(row.document).value.alignment,
  revision: row.revision,
  updatedAt: row.updatedAt,
});

async function findRow(
  db: DatabaseExecutor,
  target: ComparisonRuleTarget,
  lock: boolean,
): Promise<Row> {
  if (!isUuid(target.ruleId)) throw notFound();
  const where = and(
    eq(comparisonRule.id, target.ruleId),
    eq(comparisonRule.workspaceId, target.workspaceId),
  );
  const [row] = lock
    ? await db.select().from(comparisonRule).where(where).for("update")
    : await db.select().from(comparisonRule).where(where);
  if (!row) throw notFound();
  return row;
}

/**
 * Las reglas del espacio con esos nombres. Las que no existen no vienen. Con `lock` (al publicar)
 * quedan tomadas con `for share`, en orden de id.
 */
export async function loadComparisonRules(
  db: DatabaseExecutor,
  workspaceId: string,
  names: readonly string[],
  lock = false,
): Promise<ReadonlyMap<string, ComparisonRule>> {
  if (names.length === 0) return new Map();
  const query = db
    .select()
    .from(comparisonRule)
    .where(
      and(eq(comparisonRule.workspaceId, workspaceId), inArray(comparisonRule.name, [...names])),
    )
    .orderBy(asc(comparisonRule.id));
  const rows = lock ? await query.for("share") : await query;
  return new Map(rows.map((row) => [row.name, comparisonRuleDocument.parse(row.document).value]));
}

// ── Las páginas que nombran una regla ──────────────────────────────────────────────────

/**
 * Dice si una versión de página nombra alguna de esas reglas. Mira los mismos tres lugares que
 * `pageComparisonRuleNames` (`@mixto/core`); una prueba compara los dos.
 */
export function versionNamesRule(names: readonly string[]): SQL {
  const document = pageVersion.document;
  const list = sql.join(
    names.map((name) => sql`${name}`),
    sql`, `,
  );
  return sql`exists (
    select 1 from (
      select jsonb_path_query(${document}, '$.widgets[*].data.compare.against ? (@.kind == "rule").name') as v
      union all
      select jsonb_path_query(${document}, '$.widgets[*].data.extra.*.compare.against ? (@.kind == "rule").name')
      union all
      select jsonb_path_query(${document}, '$.variables.* ? (@.type == "comparison").default ? (@.kind == "rule").name')
    ) as named
    where named.v #>> '{}' in (${list})
  )`;
}

/** Las páginas cuya versión publicada o última versión nombran la regla (ADR 0159, punto 6). */
async function pagesUsingRule(
  db: DatabaseExecutor,
  workspaceId: string,
  name: string,
): Promise<{ id: string; name: string }[]> {
  const latest = sql`${pageVersion.number} = (select max(v.number) from page_version v where v.page_id = ${page.id})`;
  return db
    .selectDistinct({ id: page.id, name: page.name })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.pageId, page.id))
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        or(eq(pageVersion.id, page.publishedVersionId), latest),
        versionNamesRule([name]),
      ),
    )
    .orderBy(asc(page.name), asc(page.id))
    .limit(COMPARISON_RULES_MAX);
}

/** Las reglas de calendario que leen ese dataset. */
export async function calendarRuleNames(
  db: DatabaseExecutor,
  workspaceId: string,
  datasetId: string,
): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: comparisonRule.id, name: comparisonRule.name })
    .from(comparisonRule)
    .where(
      and(
        eq(comparisonRule.workspaceId, workspaceId),
        sql`${comparisonRule.document} -> 'alignment' ->> 'datasetId' = ${datasetId.toLowerCase()}`,
      ),
    )
    .orderBy(asc(comparisonRule.name))
    .limit(COMPARISON_RULES_MAX);
}

/** Una regla de calendario usa su dataset. Sin `page.edit` se sabe que hay un uso, sin nombre. */
export const comparisonRuleDatasetUsages: DatasetUsageProvider = async (
  db,
  target,
): Promise<DatasetUsage[]> => {
  const rules = await calendarRuleNames(db, target.workspaceId, target.datasetId);
  const edits = can(target.actor, "page.edit", { type: "page", workspaceId: target.workspaceId });
  return rules.map((rule) => ({
    kind: "comparison_rule",
    id: edits ? rule.id : "",
    name: edits ? rule.name : "",
  }));
};

// ── Crear, listar, cambiar y borrar ────────────────────────────────────────────────────

export async function listComparisonRules(
  deps: ComparisonRuleDeps,
  actor: Actor,
  workspaceId: string,
): Promise<StoredComparisonRule[]> {
  await assertRules(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select()
    .from(comparisonRule)
    .where(eq(comparisonRule.workspaceId, workspaceId))
    .orderBy(asc(comparisonRule.name))
    .limit(COMPARISON_RULES_MAX);
  return rows.map(storedOf);
}

export async function getComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  target: ComparisonRuleTarget,
): Promise<StoredComparisonRule> {
  await assertRules(deps.db, actor, target.workspaceId);
  return storedOf(await findRow(deps.db, target, false));
}

function invalidCalendar(problems: readonly CalendarProblem[]): AppError {
  return new AppError("validation_failed", "The calendar of the rule cannot be used", {
    details: { reason: "invalid_calendar", problems },
  });
}

/** El calendario tiene que servir hoy. Toma su dataset con `for share`. */
async function checkCalendarAlignment(
  db: DatabaseExecutor,
  workspaceId: string,
  alignment: CalendarAlignmentRule,
): Promise<void> {
  const [row] = await db
    .select({ publishedVersionId: dataset.publishedVersionId })
    .from(dataset)
    .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.id, alignment.datasetId)))
    .for("share");
  let published: DatasetDefinition | null = null;
  if (row?.publishedVersionId) {
    const [version] = await db
      .select({ definition: datasetVersion.definition })
      .from(datasetVersion)
      .where(eq(datasetVersion.id, row.publishedVersionId));
    if (version) published = datasetDefinitionDocument.parse(version.definition).value;
  }
  const problems = calendarDatasetProblems(
    alignment,
    row === undefined ? undefined : { published },
  );
  if (problems.length > 0) throw invalidCalendar(problems);
}

/** El documento que se guarda. Valida la alineación y le pone su versión de esquema. */
function documentOf(alignment: ComparisonAlignment) {
  const stored = comparisonRuleDocument.serialize({ alignment });
  return { stored, schemaVersion: Number(stored.schemaVersion) };
}

export async function createComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  input: { workspaceId: string; name: string; alignment: ComparisonAlignment },
): Promise<StoredComparisonRule> {
  if (!PAGE_NAME_PATTERN.test(input.name)) {
    throw new AppError("validation_failed", "The rule name is not valid", {
      details: { reason: "invalid_fields", problems: [{ field: "name", problem: "invalid" }] },
    });
  }
  const { stored, schemaVersion } = documentOf(input.alignment);
  try {
    return await deps.db.transaction(async (tx) => {
      await assertRules(tx, actor, input.workspaceId);
      // `no key update` no estorba a quien inserta filas del espacio: solo a otro que cree reglas
      // o cambie el espacio.
      await tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, input.workspaceId))
        .for("no key update");
      const [existing] = await tx
        .select({ total: count() })
        .from(comparisonRule)
        .where(eq(comparisonRule.workspaceId, input.workspaceId));
      if ((existing?.total ?? 0) >= COMPARISON_RULES_MAX) {
        throw new AppError("conflict", "The workspace has too many comparison rules", {
          details: { reason: "too_many_comparison_rules", max: COMPARISON_RULES_MAX },
        });
      }
      if (input.alignment.kind === "calendar") {
        await checkCalendarAlignment(tx, input.workspaceId, input.alignment);
      }
      const [row] = await tx
        .insert(comparisonRule)
        .values({
          workspaceId: input.workspaceId,
          name: input.name,
          schemaVersion,
          document: stored,
          createdBy: actor.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The rule was not saved");
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "comparison_rule.created",
        entityType: "comparison_rule",
        entityId: row.id,
        after: { name: row.name, alignment: input.alignment },
      });
      return storedOf(row);
    });
  } catch (error) {
    if (isUniqueViolation(error, "comparison_rule_workspace_name_unique")) {
      throw new AppError("conflict", "Another rule already uses that name", {
        details: { reason: "name_taken" },
      });
    }
    throw error;
  }
}

/** Cambia cómo alinea. Rige desde ya en toda página que la nombra, publicadas incluidas. */
export async function updateComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  input: ComparisonRuleTarget & { alignment: ComparisonAlignment; baseRevision: number },
): Promise<StoredComparisonRule> {
  const { stored, schemaVersion } = documentOf(input.alignment);
  return deps.db.transaction(async (tx) => {
    await assertRules(tx, actor, input.workspaceId);
    const row = await findRow(tx, input, true);
    if (row.revision !== input.baseRevision) {
      throw new AppError("conflict", "The rule changed since it was loaded", {
        details: { reason: "stale_rule", revision: row.revision },
      });
    }
    if (input.alignment.kind === "calendar") {
      await checkCalendarAlignment(tx, input.workspaceId, input.alignment);
    }
    const [saved] = await tx
      .update(comparisonRule)
      .set({ document: stored, schemaVersion, revision: row.revision + 1, updatedAt: new Date() })
      .where(eq(comparisonRule.id, row.id))
      .returning();
    if (!saved) throw new AppError("internal", "The rule was not saved");
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "comparison_rule.updated",
      entityType: "comparison_rule",
      entityId: row.id,
      before: { name: row.name, alignment: storedOf(row).alignment },
      after: { name: row.name, alignment: input.alignment },
    });
    return storedOf(saved);
  });
}

/** Borra la regla. Si una página la nombra, hay que confirmar. */
export async function deleteComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  input: ComparisonRuleTarget & { confirm?: boolean },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertRules(tx, actor, input.workspaceId);
    // Con la fila tomada: una publicación que la nombra o ya terminó, y aquí se ve, o espera.
    const row = await findRow(tx, input, true);
    if (input.confirm !== true) {
      const usages = await pagesUsingRule(tx, row.workspaceId, row.name);
      if (usages.length > 0) {
        throw new AppError("conflict", "The rule is in use", {
          details: { reason: "comparison_rule_in_use", usages },
        });
      }
    }
    await tx.delete(comparisonRule).where(eq(comparisonRule.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "comparison_rule.deleted",
      entityType: "comparison_rule",
      entityId: row.id,
      before: { name: row.name, alignment: storedOf(row).alignment },
    });
  });
}
