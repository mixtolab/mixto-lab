/**
 * The pages a person marks as favorite (ADR 0299), in `user_page_favorite`. Each one reads and
 * writes only theirs: the person comes from the session, never from the request.
 *
 * A mark grants nothing. The lists that show it start from the pages the person may open.
 */
import { type Actor, AppError } from "@mixto/core";
import { type Database, userPageFavorite } from "@mixto/db";
import { and, eq } from "drizzle-orm";
import { getPage, type PageDeps, type PageTarget } from "./pages";

/** The ids of the person's favorite pages in a space. */
export async function favoritePageIds(
  db: Database,
  actor: Actor,
  workspaceId: string,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ pageId: userPageFavorite.pageId })
    .from(userPageFavorite)
    .where(
      and(eq(userPageFavorite.workspaceId, workspaceId), eq(userPageFavorite.userId, actor.userId)),
    );
  return new Set(rows.map((row) => row.pageId));
}

/**
 * Marks or unmarks a page. Only one the person may open, and published: anything else answers
 * like a page that does not exist.
 */
export async function setPageFavorite(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
  favorite: boolean,
): Promise<void> {
  const found = await getPage(deps, actor, target);
  const mine = {
    workspaceId: target.workspaceId,
    pageId: target.pageId,
    userId: actor.userId,
  };
  if (!favorite) {
    await deps.db
      .delete(userPageFavorite)
      .where(
        and(
          eq(userPageFavorite.workspaceId, mine.workspaceId),
          eq(userPageFavorite.pageId, mine.pageId),
          eq(userPageFavorite.userId, mine.userId),
        ),
      );
    return;
  }
  if (found.published === null) throw new AppError("not_found", "Page not found");
  await deps.db.insert(userPageFavorite).values(mine).onConflictDoNothing();
}
