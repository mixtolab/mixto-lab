/**
 * Each person's preference on each page (ADR 0178): the last value they chose in the variables with
 * `remember`, in `user_page_state`. Each one reads and writes only their own: the person comes from
 * the session, never from the request.
 *
 * It is saved when the person changes a variable on the page, never on drawing it: on drawing there
 * is no telling a change of their own from a link another person sent.
 */
import {
  type Actor,
  AppError,
  type Page,
  type PageState,
  type PageVariableValue,
  pageComparisonRuleNames,
  pageStateDocument,
  parseVariableValue,
} from "@mixto/core";
import { type Database, userPageState } from "@mixto/db";
import { and, eq } from "drizzle-orm";
import { resolveVariables } from "@/lib/viewer/variables-resolve";
import { loadViewerPage } from "./page-viewer";
import type { PageDeps, PageTarget } from "./pages";

const rowOf = (actor: Actor, { workspaceId, pageId }: PageTarget) =>
  and(
    eq(userPageState.workspaceId, workspaceId),
    eq(userPageState.pageId, pageId),
    eq(userPageState.userId, actor.userId),
  );

/**
 * What this person remembers of the page, without checking against it (`resolveVariables` does
 * that), or `null` if there is nothing. A document this app version cannot read (from a newer one,
 * or damaged) counts as `null`: the page opens all the same, and the row is not touched. It does
 * not say whether the person can see the page: whoever draws it decides that.
 */
export async function readPagePreference(
  db: Database,
  actor: Actor,
  target: PageTarget,
): Promise<PageState["variables"] | null> {
  const [row] = await db
    .select({ document: userPageState.document })
    .from(userPageState)
    .where(rowOf(actor, target))
    .limit(1);
  if (!row) return null;
  try {
    return pageStateDocument.parse(row.document).value.variables;
  } catch {
    return null;
  }
}

export interface PreferenceChange {
  readonly versionId: string;
  /** What the person chose: name → value. */
  readonly changes: Readonly<Record<string, unknown>>;
  /** What goes back to the page value: it stops being remembered. */
  readonly forget: readonly string[];
}

/**
 * The published version the person sees. It fails like `getPage` for whoever cannot see it
 * (`forbidden` if not of the workspace), and with `not_found` if there is no published version to
 * see.
 */
async function publishedPage(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  versionId: string,
): Promise<Page> {
  let published: Page | undefined;
  const loaded = await loadViewerPage(deps, actor, target, (page) => {
    published = page;
    return resolveVariables(page);
  });
  if (loaded.kind !== "published" || !published) {
    throw new AppError("not_found", "Page not found");
  }
  if (loaded.view.versionId !== versionId) {
    throw new AppError("conflict", "The page has a newer published version", {
      details: { reason: "stale_page_version" },
    });
  }
  return published;
}

/**
 * Saves what the person chose. Only the variables the published version declares with `remember`
 * get in, each one checked against its type: one that does not fit rejects the whole request,
 * without writing. In passing, those the page no longer remembers come out, so what is saved does
 * not go past its variables.
 *
 * Two requests at once from the same person queue up: the row is created if missing and locked
 * before reading it, so the second starts from what the first left. If what is saved cannot be read
 * (a newer version of the app wrote it), it fails and is not written over.
 */
export async function rememberPageVariables(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  { versionId, changes, forget }: PreferenceChange,
): Promise<void> {
  const page = await publishedPage(deps, actor, target, versionId);
  const rules = new Set(pageComparisonRuleNames(page));
  const remembered = (name: string) =>
    Object.hasOwn(page.variables, name) && page.variables[name]?.remember === true;
  const chosen: [string, PageVariableValue][] = [];
  for (const [name, raw] of Object.entries(changes)) {
    const variable = page.variables[name];
    if (!remembered(name) || !variable) continue;
    const parsed = parseVariableValue(variable, raw, rules);
    if (!parsed.ok) {
      throw new AppError("validation_failed", "A value does not fit its variable", {
        details: { reason: "invalid_variable_value", name },
      });
    }
    chosen.push([name, parsed.value]);
  }
  await deps.db.transaction(async (tx) => {
    const empty = pageStateDocument.serialize({ variables: {} });
    await tx
      .insert(userPageState)
      .values({
        workspaceId: target.workspaceId,
        pageId: target.pageId,
        userId: actor.userId,
        schemaVersion: empty.schemaVersion,
        document: empty,
      })
      .onConflictDoNothing();
    const [row] = await tx
      .select({ document: userPageState.document })
      .from(userPageState)
      .where(rowOf(actor, target))
      .for("update");
    const stored = pageStateDocument.parse(row?.document).value.variables;
    const kept = Object.entries(stored).filter(
      ([name]) => remembered(name) && !forget.includes(name),
    );
    const next = pageStateDocument.serialize({
      variables: { ...Object.fromEntries(kept), ...Object.fromEntries(chosen) },
    });
    await tx
      .update(userPageState)
      .set({ schemaVersion: next.schemaVersion, document: next })
      .where(rowOf(actor, target));
  });
}
