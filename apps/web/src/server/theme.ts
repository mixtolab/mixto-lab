/**
 * Reads the theme saved in the database on each request: that way a change is seen on the next
 * request, without recompiling or restarting. Combining it with the factory one and building its
 * CSS variables is saved in cache per version (`lib/compiled-theme.ts`).
 */
import {
  type Actor,
  AppError,
  assertCan,
  CURRENT_FACTORY_THEME,
  createLogger,
  onCurrentFactoryTheme,
  readStoredTheme,
  resolveStoredTheme,
  type ThemeTokens,
  themeDocument,
} from "@mixto/core";
import { type Database, recordAudit, theme, workspace } from "@mixto/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type CompiledTheme, createThemeCompiler, themeVersion } from "@/lib/compiled-theme";

const compiler = createThemeCompiler();

/** The factory theme: a saved theme without differences. */
export function factoryCompiledTheme(): CompiledTheme {
  return compiler.compile({ schemaVersion: 2 });
}

const isDefaultOf = (workspaceId: string) =>
  and(eq(theme.workspaceId, workspaceId), eq(theme.isDefault, true));

/** Default theme of a workspace, compiled. If missing, the factory one. */
export async function workspaceCompiledTheme(
  db: Database,
  workspaceId: string,
): Promise<CompiledTheme> {
  const rows = await db
    .select({ id: theme.id, tokens: theme.tokens })
    .from(theme)
    .where(isDefaultOf(workspaceId))
    .limit(1);
  const row = rows[0];
  if (!row) return factoryCompiledTheme();
  // A damaged theme cannot leave the app without a screen: what can be read is used, the rest is
  // the factory one, and a warning is given.
  return compiler.compile(row.tokens, (ignored, error) =>
    createLogger().error("theme.unreadable", { themeId: row.id, ignored, error }),
  );
}

export async function workspaceTheme(db: Database, workspaceId: string): Promise<ThemeTokens> {
  return (await workspaceCompiledTheme(db, workspaceId)).tokens;
}

/**
 * Theme of the screens that are outside a workspace (first run, sign in, accept an invitation):
 * that of the first workspace created in the installation or, if there is none, the factory one.
 */
export async function installationCompiledTheme(db: Database): Promise<CompiledTheme> {
  const rows = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(isNull(workspace.deletedAt))
    .orderBy(asc(workspace.createdAt), asc(workspace.id))
    .limit(1);
  const first = rows[0];
  return first ? workspaceCompiledTheme(db, first.id) : factoryCompiledTheme();
}

export async function installationTheme(db: Database): Promise<ThemeTokens> {
  return (await installationCompiledTheme(db)).tokens;
}

/**
 * The installation theme or, if it cannot be read (the database configuration is missing, or the
 * database does not answer), the factory one: a screen outside a workspace is never left without
 * colors. It receives how to open the database, because opening it can also fail.
 */
export async function installationCompiledThemeOrFactory(
  db: () => Database,
): Promise<CompiledTheme> {
  try {
    return await installationCompiledTheme(db());
  } catch {
    return factoryCompiledTheme();
  }
}

export async function installationThemeOrFactory(db: () => Database): Promise<ThemeTokens> {
  return (await installationCompiledThemeOrFactory(db)).tokens;
}

/** A new factory theme that a workspace with its own changes does not accept yet (ADR 0276). */
export interface FactoryThemeOffer {
  /** The version of the saved theme that was looked at: accepting holds only for that one. */
  version: string;
  /** The number of the factory theme on offer. */
  target: number;
  /** How it looks today and how it would look on accepting. */
  now: ThemeTokens;
  next: ThemeTokens;
}

/**
 * What is saved over today's factory theme, or `null` if there is nothing to accept. A theme that
 * was not read whole is not offered either: accepting would save it again, and what could not be
 * read would be lost. That one is already warned about in the log (`theme.unreadable`).
 */
function onOffer(stored: unknown) {
  const read = readStoredTheme(stored);
  if (read.ignored.length > 0) return null;
  const next = onCurrentFactoryTheme(read.theme);
  return next ? { now: read.theme, next } : null;
}

/** The new factory theme the workspace can accept, or `null` if there is none. */
export async function factoryThemeOffer(
  db: Database,
  workspaceId: string,
): Promise<FactoryThemeOffer | null> {
  const [row] = await db
    .select({ tokens: theme.tokens })
    .from(theme)
    .where(isDefaultOf(workspaceId))
    .limit(1);
  const offer = row ? onOffer(row.tokens) : null;
  if (!row || !offer) return null;
  return {
    version: themeVersion(row.tokens),
    target: CURRENT_FACTORY_THEME,
    now: resolveStoredTheme(offer.now),
    next: resolveStoredTheme(offer.next),
  };
}

/**
 * Moves the theme of a workspace to today's factory theme, with its changes intact. It asks for
 * `appearance.edit`. It holds only for what the person looked at: if the saved theme or the factory
 * one changed meanwhile, it changes nothing and says so (`theme_changed`). It leaves its audit row
 * in the same transaction, with the whole theme from before.
 */
export async function acceptFactoryTheme(
  db: Database,
  actor: Actor,
  request: { workspaceId: string; version: string; target: number },
): Promise<void> {
  const { workspaceId, version, target } = request;
  assertCan(actor, "appearance.edit", { type: "workspace", workspaceId });
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: theme.id, tokens: theme.tokens })
      .from(theme)
      .where(isDefaultOf(workspaceId))
      .for("update");
    if (!row) throw new AppError("not_found", "Theme not found");
    const offer = onOffer(row.tokens);
    if (!offer || target !== CURRENT_FACTORY_THEME || version !== themeVersion(row.tokens)) {
      throw new AppError("conflict", "The theme changed since it was reviewed", {
        details: { reason: "theme_changed" },
      });
    }
    const tokens = themeDocument.serialize(offer.next);
    await tx.update(theme).set({ tokens }).where(eq(theme.id, row.id));
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "theme.factory_accepted",
      entityType: "theme",
      entityId: row.id,
      // Under `theme` and not `tokens`: the audit covers what has the name of a secret.
      before: { theme: row.tokens },
      after: { theme: tokens },
    });
  });
}
