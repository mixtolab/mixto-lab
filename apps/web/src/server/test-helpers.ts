/**
 * Ayudas para las pruebas con base de la app. Los datos son inventados. La cuenta se crea sin
 * contraseña real: la contraseña es asunto de la tarea 5 y tiene sus propias pruebas.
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
 * La guarda de las pruebas de conexión (ADR 0125) para las pruebas que no son del límite: topes
 * tan altos que ninguna prueba los toca. Siguen siendo reales (cuentan en la base y cumplen que
 * lo compartido supere a lo personal); las pruebas del límite arman la suya con topes bajos.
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
 * Las mismas dependencias con el límite holgado: para crear o cambiar conexiones en una prueba que
 * no mira el límite.
 */
export function roomy<T extends { db: Database }>(deps: T): T & { testGuard: ConnectionTestGuard } {
  return { ...deps, testGuard: roomyTestGuard(deps.db) };
}

/**
 * Lo que una carga agrega para reemplazar la tabla de ese nombre, si la conexión ya tiene una
 * cargada: el id que manda la pantalla cuando la persona dice que la reemplaza. Sin tabla
 * cargada no agrega nada, y la carga es de una tabla nueva.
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

/** La moneda la pone cada prueba: la regla de agnosticismo no deja fijarla fuera de ellas. */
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
