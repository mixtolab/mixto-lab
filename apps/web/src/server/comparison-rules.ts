/**
 * The named comparison rules of a workspace (F2 task 7, ADR 0162): create, list, change and delete.
 *
 * - Everything asks for `page.edit`: the rules belong to whoever builds pages. Whoever looks does
 *   not read them; the server applies them for them.
 * - The name is the key a page names the rule with: it does not change.
 * - A calendar rule also asks for `query.edit` on its dataset: a page that names the rule has it read
 *   for whoever sees the page (ADR 0312), like the datasets it declares (ADR 0183, point 3).
 * - It is saved only if its dataset is published in the workspace and brings the two columns as dates. If it is deleted or changed afterwards, the rule stays and comparing with it
 *   gives an error with its path.
 *
 * Two changes at once: creating takes the workspace row (so the cap is counted one at a time);
 * changing and deleting take the rule row, which publishing a page takes with `for share`. Saving a
 * calendar rule takes its dataset with `for share`: deleting it waits and then sees the rule among
 * its uses. The wait for a lock is cut by the per-statement deadline of the app pool (ADR 0088).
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
  /** It rises with each change. Whoever changes the rule says which one they saw. */
  revision: number;
  updatedAt: Date;
}

type Row = typeof comparisonRule.$inferSelect;

const notFound = () => new AppError("not_found", "Comparison rule not found");

/** Whoever asks, just read from the database, if they can touch the rules. */
async function assertRules(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<Actor | null> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "page.edit", { type: "page", workspaceId });
  return current;
}

/** What is saved, in today's schema version. One newer than the app is rejected. */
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
 * The workspace rules with those names. Those that do not exist do not come. With `lock` (on
 * publishing) they are left taken with `for share`, in id order.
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

// ── The pages that name a rule ──────────────────────────────────────────────────

/**
 * Says whether a page version names any of those rules. It looks at the same places as
 * `pageComparisonRuleNames` (`@mixto/core`); a test compares the two.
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
      select jsonb_path_query(${document}, '$.widgets[*].modelData.compare.against ? (@.kind == "rule").name')
      union all
      select jsonb_path_query(${document}, '$.widgets[*].modelData.setsPeriod.against ? (@.kind == "rule").name')
      union all
      select jsonb_path_query(${document}, '$.widgets[*].data.extra.*.compare.against ? (@.kind == "rule").name')
      union all
      select jsonb_path_query(${document}, '$.variables.* ? (@.type == "comparison").default ? (@.kind == "rule").name')
    ) as named
    where named.v #>> '{}' in (${list})
  )`;
}

/** The pages whose published version or latest version name the rule (ADR 0159, point 6). */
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

/** The calendar rules that read that dataset. */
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

/**
 * A calendar rule uses its dataset. Without `page.edit` it is known that there is a use, without a
 * name.
 */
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

// ── Create, list, change and delete ────────────────────────────────────────────────────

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

/**
 * The calendar has to serve today, and whoever saves the rule has to be able to read it. It takes its
 * dataset with `for share`.
 */
async function checkCalendarAlignment(
  db: DatabaseExecutor,
  current: Actor | null,
  workspaceId: string,
  alignment: CalendarAlignmentRule,
): Promise<void> {
  assertCan(current, "query.use", { type: "query", workspaceId, id: alignment.datasetId });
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

/** The document that is saved. It validates the alignment and puts its schema version on it. */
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
      const current = await assertRules(tx, actor, input.workspaceId);
      // `no key update` does not disturb whoever inserts workspace rows: only another who creates
      // rules or changes the workspace.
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
        await checkCalendarAlignment(tx, current, input.workspaceId, input.alignment);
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

/**
 * Changes how it aligns. It rules from now on in every page that names it, published ones included.
 */
export async function updateComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  input: ComparisonRuleTarget & { alignment: ComparisonAlignment; baseRevision: number },
): Promise<StoredComparisonRule> {
  const { stored, schemaVersion } = documentOf(input.alignment);
  return deps.db.transaction(async (tx) => {
    const current = await assertRules(tx, actor, input.workspaceId);
    const row = await findRow(tx, input, true);
    if (row.revision !== input.baseRevision) {
      throw new AppError("conflict", "The rule changed since it was loaded", {
        details: { reason: "stale_rule", revision: row.revision },
      });
    }
    if (input.alignment.kind === "calendar") {
      await checkCalendarAlignment(tx, current, input.workspaceId, input.alignment);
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

/** Deletes the rule. If a page names it, it has to be confirmed. */
export async function deleteComparisonRule(
  deps: ComparisonRuleDeps,
  actor: Actor,
  input: ComparisonRuleTarget & { confirm?: boolean },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertRules(tx, actor, input.workspaceId);
    // With the row taken: a publication that names it either already finished, and is seen here, or
    // waits.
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
