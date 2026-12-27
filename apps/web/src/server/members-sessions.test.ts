/**
 * Un administrador cierra las sesiones de un miembro sin quitarlo del espacio (ADR 0060).
 * Puede quien podría quitarlo, y nadie más; el miembro sigue en el espacio con su rol y queda la
 * fila de auditoría con quién lo hizo y a quién. Los datos son inventados.
 */
import { type Actor, actorFromMember, createLogger, isAppError, OWNER_ROLE } from "@mixto/core";
import { auditLog, findActor, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeOwnSessions, markIdentified } from "./auth/account";
import { closeMemberSessions, decideCloseMemberSessions, setMemberRole } from "./members";
import {
  addMember,
  insertUser,
  insertWorkspace,
  openSession,
  roleOf,
  sessionsOf,
} from "./test-helpers";

let t: TestDatabase;
let workspaceId: string;
let owner: Actor;
const logger = createLogger({ level: "error", sink: () => {} });

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

beforeEach(async () => {
  t = await createTestDatabase();
  workspaceId = await insertWorkspace(t.db, "huerto", "XTS");
  const ana = await insertUser(t.db, "ana@ejemplo.test", "Ana");
  owner = await addMember(t.db, workspaceId, ana.id, OWNER_ROLE);
});

afterEach(async () => {
  await t?.drop();
});

async function memberWithSessions(email: string, role: string, sessions = 2) {
  const person = await insertUser(t.db, email);
  const actor = await addMember(t.db, workspaceId, person.id, role);
  for (let i = 0; i < sessions; i += 1) await openSession(t.db, person.id);
  return actor;
}

describe("condición de la tarea: cerrar las sesiones de un miembro sin quitarlo", () => {
  it("un administrador las cierra, el miembro sigue en el espacio y queda la auditoría", async () => {
    const admin = await memberWithSessions("dani@ejemplo.test", "admin", 1);
    const beto = await memberWithSessions("beto@ejemplo.test", "editor", 3);

    const closed = await closeMemberSessions(t.db, admin, {
      workspaceId,
      userId: beto.userId,
      address: "203.0.113.9",
    });
    expect(closed).toEqual({
      userId: beto.userId,
      email: "beto@ejemplo.test",
      sessionsClosed: 3,
    });
    expect(await sessionsOf(t.db, beto.userId)).toBe(0);
    // Sigue siendo miembro, con el mismo rol, y puede volver a entrar.
    expect(await findActor(t.db, { userId: beto.userId, workspaceId })).toMatchObject({
      role: "editor",
    });
    // Quien cierra conserva su propia sesión.
    expect(await sessionsOf(t.db, admin.userId)).toBe(1);

    const rows = await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    const row = rows.find((r) => r.action === "member.sessions_closed");
    expect(row).toMatchObject({
      actorId: admin.userId,
      entityType: "member",
      entityId: beto.userId,
      before: { email: "beto@ejemplo.test", role: "editor" },
      after: { email: "beto@ejemplo.test", role: "editor", sessionsClosed: 3 },
      ip: "203.0.113.9",
    });
  });

  it("sin sesiones abiertas igual queda la fila: se sabe quién lo intentó y a quién", async () => {
    const beto = await memberWithSessions("beto@ejemplo.test", "viewer", 0);
    const closed = await closeMemberSessions(t.db, owner, { workspaceId, userId: beto.userId });
    expect(closed.sessionsClosed).toBe(0);
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    expect(rows.filter((r) => r.action === "member.sessions_closed")).toHaveLength(1);
  });
});

describe("quién puede", () => {
  it("un editor o un lector no puede, y las sesiones quedan como estaban", async () => {
    const beto = await memberWithSessions("beto@ejemplo.test", "viewer");
    for (const [email, role] of [
      ["carla@ejemplo.test", "editor"],
      ["eva@ejemplo.test", "viewer"],
    ] as const) {
      const actor = await memberWithSessions(email, role, 0);
      const attempt = closeMemberSessions(t.db, actor, { workspaceId, userId: beto.userId });
      await expect(attempt).rejects.toSatisfy(failsWith("forbidden", "missing_permission"));
    }
    expect(await sessionsOf(t.db, beto.userId)).toBe(2);
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    expect(rows.filter((r) => r.action === "member.sessions_closed")).toEqual([]);
  });

  it("un administrador no cierra las de un propietario; otro propietario sí", async () => {
    const admin = await memberWithSessions("dani@ejemplo.test", "admin", 0);
    await openSession(t.db, owner.userId);
    const attempt = closeMemberSessions(t.db, admin, { workspaceId, userId: owner.userId });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden", "target_exceeds_actor"));
    expect(await sessionsOf(t.db, owner.userId)).toBe(1);

    const second = await memberWithSessions("fabi@ejemplo.test", OWNER_ROLE, 0);
    await closeMemberSessions(t.db, second, { workspaceId, userId: owner.userId });
    expect(await sessionsOf(t.db, owner.userId)).toBe(0);
    expect(await roleOf(t.db, workspaceId, owner.userId)).toBe(OWNER_ROLE);
  });

  it("nadie cierra por aquí las propias: eso va por la cuenta, que deja viva la de quien pide", async () => {
    await openSession(t.db, owner.userId);
    const attempt = closeMemberSessions(t.db, owner, { workspaceId, userId: owner.userId });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden", "self_target"));
    expect(await sessionsOf(t.db, owner.userId)).toBe(1);
  });

  it("se decide con el rol de ahora: a quien le bajaron el rol ya no puede", async () => {
    const stale = await memberWithSessions("dani@ejemplo.test", "admin", 0);
    const beto = await memberWithSessions("beto@ejemplo.test", "viewer");
    await setMemberRole(t.db, owner, { workspaceId, userId: stale.userId, role: "viewer" });
    const attempt = closeMemberSessions(t.db, stale, { workspaceId, userId: beto.userId });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden"));
    expect(await sessionsOf(t.db, beto.userId)).toBe(2);
  });

  it("a quien no es miembro de este espacio no se le encuentra, ni con un número inventado", async () => {
    const otherId = await insertWorkspace(t.db, "vivero", "XTS");
    const eva = await insertUser(t.db, "eva@ejemplo.test");
    await addMember(t.db, otherId, eva.id, "viewer");
    await openSession(t.db, eva.id);
    for (const userId of [eva.id, "no-es-un-numero"]) {
      const attempt = closeMemberSessions(t.db, owner, { workspaceId, userId });
      await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
    }
    expect(await sessionsOf(t.db, eva.id)).toBe(1);
  });

  it("el propietario de otro espacio no cierra las sesiones de miembros de este", async () => {
    const otherId = await insertWorkspace(t.db, "vivero", "XTS");
    const gabi = await insertUser(t.db, "gabi@ejemplo.test");
    const outsider = await addMember(t.db, otherId, gabi.id, OWNER_ROLE);
    const beto = await memberWithSessions("beto@ejemplo.test", "viewer");
    const attempt = closeMemberSessions(t.db, outsider, { workspaceId, userId: beto.userId });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden"));
    expect(await sessionsOf(t.db, beto.userId)).toBe(2);
  });

  it("la pantalla y la acción deciden con la misma regla: la de quitar, salvo uno mismo", () => {
    const admin = actorFromMember({ userId: "a", workspaceId: "w", role: "admin" });
    const target = (userId: string, role: string) => ({ userId, workspaceId: "w", role });
    expect(decideCloseMemberSessions(admin, "w", target("b", "viewer"), 1)).toEqual({
      allowed: true,
    });
    expect(decideCloseMemberSessions(admin, "w", target("b", "admin"), 1)).toEqual({
      allowed: true,
    });
    expect(decideCloseMemberSessions(admin, "w", target("b", OWNER_ROLE), 2)).toMatchObject({
      allowed: false,
      reason: "target_exceeds_actor",
    });
    expect(decideCloseMemberSessions(admin, "w", target("a", "admin"), 1)).toMatchObject({
      allowed: false,
      reason: "self_target",
    });
    const editor = actorFromMember({ userId: "e", workspaceId: "w", role: "editor" });
    // Sin permiso se dice eso, y no si la otra persona es uno mismo.
    expect(decideCloseMemberSessions(editor, "w", target("e", "editor"), 1)).toMatchObject({
      allowed: false,
      reason: "missing_permission",
    });
    expect(decideCloseMemberSessions(null, "w", target("b", "viewer"), 1)).toMatchObject({
      allowed: false,
      reason: "not_member",
    });
    expect(decideCloseMemberSessions(admin, "otro", target("b", "viewer"), 1)).toMatchObject({
      allowed: false,
      reason: "other_workspace",
    });
  });
});

describe("a la vez que el miembro cierra las suyas", () => {
  it("el cierre del administrador y el del miembro van en fila, sin trabarse", async () => {
    for (let round = 0; round < 5; round += 1) {
      const beto = await memberWithSessions(`beto${round}@ejemplo.test`, "viewer", 4);
      const [first] = await t.db
        .select({ id: session.id, token: session.token })
        .from(session)
        .where(eq(session.userId, beto.userId))
        .orderBy(desc(session.id));
      if (!first) throw new Error("no session");
      // Beto acaba de volver a identificarse en esa sesión (ADR 0117): puede cerrar las demás,
      // con el token que le dejó identificarse.
      const sessionToken = await markIdentified(t.db, {
        userId: beto.userId,
        sessionId: first.id,
        sessionToken: first.token,
        ageSeconds: 0,
      });
      if (sessionToken === null) throw new Error("the session was not marked");
      const [byAdmin, byMember] = await Promise.all([
        closeMemberSessions(t.db, owner, { workspaceId, userId: beto.userId }),
        closeOwnSessions(
          { db: t.db, logger },
          { userId: beto.userId, sessionId: first.id, sessionToken, address: null },
        ),
      ]);
      // O el miembro cerró sus otras tres y el administrador la que quedaba, o el administrador
      // cerró las cuatro y al miembro ya no le quedaba sesión. Nunca un rechazo por no haberse
      // identificado: así los dos cierres compiten de verdad.
      if (!byMember.ok) expect(byMember.reason).toBe("session_closed");
      const memberClosed = byMember.ok ? byMember.closed : 0;
      expect(byAdmin.sessionsClosed + memberClosed).toBe(4);
      expect(await sessionsOf(t.db, beto.userId)).toBe(0);
    }
  });
});
