/**
 * Helpers for the app's tests with a database. The data is made up. The account is created without
 * a real password: the password is a matter of task 5 and has its own tests.
 */
import { type Actor, actorFromMember, createLogger, uuidv7 } from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  materialization,
  member,
  session,
  user,
  workspace,
} from "@mixto/db";
import { and, eq, isNotNull } from "drizzle-orm";
import { createSecurityLog } from "./auth/security-log";
import { type ConnectionTestGuard, createConnectionTestGuard } from "./connection-test-limit";

/**
 * The connection test guard (ADR 0125) for tests that are not about the limit: caps so high no test
 * touches them. They are still real (they count in the database and comply with the shared one
 * exceeding the personal one); the limit tests build theirs with low caps.
 */
export function roomyTestGuard(db: Database): ConnectionTestGuard {
  const logger = createLogger({ level: "error", sink: () => {} });
  return createConnectionTestGuard({
    db,
    logger,
    securityLog: createSecurityLog({ logger, timers: false }),
    limits: {
      perPerson: 100_000,
      perPersonAndConnection: 50_000,
      perConnection: 100_000,
      draftPerPerson: 50_000,
      draftPerWorkspace: 100_000,
    },
  });
}

/**
 * The same dependencies with the roomy limit: to create or change connections in a test that does
 * not look at the limit.
 */
export function roomy<T extends { db: Database }>(deps: T): T & { testGuard: ConnectionTestGuard } {
  return { ...deps, testGuard: roomyTestGuard(deps.db) };
}

/**
 * What a load adds to replace the table of that name, if the connection already has one loaded: the
 * id the screen sends when the person says it replaces it. Without a loaded table it adds nothing,
 * and the load is of a new table.
 */
export async function replacing(
  db: DatabaseExecutor,
  owner: { workspaceId: string; connectionId: string },
  table: string,
): Promise<{ replaces?: string }> {
  const [row] = await db
    .select({ id: materialization.id })
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, owner.workspaceId),
        eq(materialization.connectionId, owner.connectionId),
        eq(materialization.tableName, table),
        isNotNull(materialization.refreshedAt),
      ),
    );
  return row ? { replaces: row.id } : {};
}

export async function insertUser(
  db: DatabaseExecutor,
  email: string,
  name = email.split("@")[0] ?? email,
): Promise<{ id: string }> {
  const id = uuidv7();
  await db.insert(user).values({ id, email, name });
  return { id };
}

/** Each test sets the currency: the agnosticism rule does not let it be fixed outside them. */
export async function insertWorkspace(
  db: DatabaseExecutor,
  slug: string,
  currency: string,
): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug,
    name: slug,
    timezone: "Etc/UTC",
    locale: "es",
    currency,
    weekStart: 1,
  });
  return id;
}

export async function addMember(
  db: DatabaseExecutor,
  workspaceId: string,
  userId: string,
  role: string,
): Promise<Actor> {
  await db.insert(member).values({ workspaceId, userId, role });
  return actorFromMember({ workspaceId, userId, role });
}

export async function openSession(db: DatabaseExecutor, userId: string): Promise<string> {
  const token = uuidv7();
  await db
    .insert(session)
    .values({ userId, token, expiresAt: new Date(Date.now() + 60 * 60 * 1000) });
  return token;
}

export async function sessionsOf(db: DatabaseExecutor, userId: string): Promise<number> {
  return (await db.select({ id: session.id }).from(session).where(eq(session.userId, userId)))
    .length;
}

export async function revokeSessions(db: DatabaseExecutor, userId: string): Promise<void> {
  await db.delete(session).where(eq(session.userId, userId));
}

export async function roleOf(
  db: DatabaseExecutor,
  workspaceId: string,
  userId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)));
  return row?.role ?? null;
}
