/**
 * La preferencia de cada persona en cada página (ADR 0178): el último valor que eligió en las
 * variables con `remember`, en `user_page_state`. Cada quien lee y escribe solo la suya: la
 * persona sale de la sesión, nunca de la petición.
 *
 * Se guarda cuando la persona cambia una variable en la página, nunca al dibujarla: al dibujar no
 * se distingue un cambio propio de un enlace que mandó otra persona.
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
 * Lo que esta persona recuerda de la página, sin revisar contra ella (eso lo hace
 * `resolveVariables`), o `null` si no hay nada. Un documento que esta versión de la app no sabe
 * leer (de una más nueva, o dañado) vale `null`: la página abre igual, y la fila no se toca.
 * No dice si la persona puede ver la página: eso lo decide quien la dibuja.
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
  /** Lo que la persona eligió: nombre → valor. */
  readonly changes: Readonly<Record<string, unknown>>;
  /** Lo que vuelve al valor de la página: deja de recordarse. */
  readonly forget: readonly string[];
}

/**
 * La versión publicada que ve la persona. Falla como `getPage` para quien no puede verla
 * (`forbidden` si no es del espacio), y con `not_found` si no hay versión publicada que ver.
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
 * Guarda lo que la persona eligió. Solo entran las variables que la versión publicada declara con
 * `remember`, cada una revisada contra su tipo: una que no calza rechaza el pedido entero, sin
 * escribir. De paso salen las que la página ya no recuerda, así lo guardado no pasa de sus
 * variables.
 *
 * Dos pedidos a la vez de la misma persona se ponen en fila: la fila se crea si falta y se
 * bloquea antes de leerla, así el segundo parte de lo que dejó el primero. Si lo guardado no se
 * puede leer (lo escribió una versión más nueva de la app), falla y no se escribe encima.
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
