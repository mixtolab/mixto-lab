import { DEFAULT_THEME_NAME, themeDocument } from "@mixto/core";
import { and, eq } from "drizzle-orm";
import type { DatabaseExecutor } from "./client";
import { theme } from "./schema";

/**
 * Seeds the default theme (light and dark) of a workspace, if it does not have one. Returns the id
 * of the default theme.
 */
export async function ensureDefaultTheme(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<string> {
  const existing = await db
    .select({ id: theme.id })
    .from(theme)
    .where(and(eq(theme.workspaceId, workspaceId), eq(theme.isDefault, true)));
  if (existing[0]) return existing[0].id;
  const inserted = await db
    .insert(theme)
    .values({
      workspaceId,
      name: DEFAULT_THEME_NAME,
      // No differences: the workspace follows the factory theme until someone changes something.
      tokens: themeDocument.serialize({}),
      isDefault: true,
    })
    .onConflictDoNothing()
    .returning({ id: theme.id });
  if (inserted[0]) return inserted[0].id;
  // Another request created it at the same time.
  const again = await db
    .select({ id: theme.id })
    .from(theme)
    .where(and(eq(theme.workspaceId, workspaceId), eq(theme.isDefault, true)));
  if (!again[0]) throw new Error("default theme could not be created");
  return again[0].id;
}
