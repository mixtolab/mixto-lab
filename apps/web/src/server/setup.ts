/**
 * First run (task 6). While the database has no users, `/setup` creates the owner person and their
 * workspace. After that it answers 404: registration is closed and one only gets in by invitation.
 */
import { AppError, OWNER_ROLE } from "@mixto/core";
import {
  type DatabaseExecutor,
  ensureDefaultTheme,
  firstOwnerTurn,
  member,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { sql } from "drizzle-orm";
import type { WorkspaceSettings } from "@/lib/workspace-settings";

export async function hasAnyUser(db: DatabaseExecutor): Promise<boolean> {
  const rows = await db.select({ id: user.id }).from(user).limit(1);
  return rows.length > 0;
}

export interface FirstOwnerInput {
  workspace: WorkspaceSettings;
  /** Creates the account with its password inside the transaction (task 5). */
  createOwner: (tx: DatabaseExecutor) => Promise<{ id: string }>;
}

export interface FirstOwnerResult {
  userId: string;
  workspaceId: string;
  workspaceSlug: string;
}

function setupClosed(): AppError {
  return new AppError("not_found", "Setup is closed", { details: { reason: "setupClosed" } });
}

/**
 * Creates owner, workspace, membership and default theme in a single transaction. If there is
 * already a user, it throws `not_found` (reason `setupClosed`) without touching anything.
 *
 * The turn between two first runs at once is a lock on a table without data that only the app can
 * name (`mixto_turns.first_owner_turn`), taken in the same transaction that creates the first one
 * (ADR 0067). With setup closed no lock is taken: it is looked at before, with a separate read.
 */
export async function createFirstOwner(
  db: DatabaseExecutor,
  input: FirstOwnerInput,
): Promise<FirstOwnerResult> {
  if (await hasAnyUser(db)) throw setupClosed();
  return db.transaction(async (tx) => {
    // Only another first run takes this table. Whoever arrives second waits here, and when the
    // first commits, their second read sees the user and answers "closed".
    await tx.execute(sql`lock table ${firstOwnerTurn} in exclusive mode`);
    if (await hasAnyUser(tx)) throw setupClosed();
    const owner = await input.createOwner(tx);
    const [ws] = await tx
      .insert(workspace)
      .values({
        slug: input.workspace.slug,
        name: input.workspace.name,
        timezone: input.workspace.timezone,
        locale: input.workspace.locale,
        formatLocale: input.workspace.formatLocale,
        currency: input.workspace.currency,
        weekStart: input.workspace.weekStart,
      })
      .returning({ id: workspace.id, slug: workspace.slug });
    if (!ws) throw new AppError("internal", "Workspace not created");
    await tx.insert(member).values({ workspaceId: ws.id, userId: owner.id, role: OWNER_ROLE });
    await ensureDefaultTheme(tx, ws.id);
    await recordAudit(tx, {
      workspaceId: ws.id,
      actorId: owner.id,
      action: "workspace.created",
      entityType: "workspace",
      entityId: ws.id,
      before: null,
      // Field by field: whatever extra arrives in the form does not enter the log.
      after: {
        name: input.workspace.name,
        slug: input.workspace.slug,
        timezone: input.workspace.timezone,
        locale: input.workspace.locale,
        formatLocale: input.workspace.formatLocale,
        currency: input.workspace.currency,
        weekStart: input.workspace.weekStart,
        ownerId: owner.id,
      },
    });
    return { userId: owner.id, workspaceId: ws.id, workspaceSlug: ws.slug };
  });
}
