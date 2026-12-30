/**
 * Condition of task 9, second half: on removing someone they lose the open session and stop getting
 * into the workspace. Also, changing roles respects permissions and never leaves the workspace
 * without an owner, not even with two changes at once.
 */
import { type Actor, isAppError, OWNER_ROLE } from "@mixto/core";
import { findActor } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acceptInvitation, createInvitation } from "./invitations";
import { listMembers, removeMember, setMemberRole } from "./members";
import {
  addMember,
  insertUser,
  insertWorkspace,
  openSession,
  revokeSessions,
  roleOf,
  sessionsOf,
} from "./test-helpers";

let t: TestDatabase;
let workspaceId: string;
let owner: Actor;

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

describe("condición de la tarea 9", () => {
  it("un invitado acepta, entra con su rol, y al quitarlo pierde la sesión abierta", async () => {
    const { token } = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "editor",
    });
    const accepted = await acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: (tx, email) => insertUser(tx, email, "Beto"),
    });
    await openSession(t.db, accepted.userId);
    await openSession(t.db, accepted.userId);
    await openSession(t.db, owner.userId);
    const actor = await findActor(t.db, { userId: accepted.userId, workspaceId });
    expect(actor?.role).toBe("editor");

    const change = await removeMember(
      t.db,
      owner,
      { workspaceId, userId: accepted.userId },
      revokeSessions,
    );
    expect(change).toEqual({ before: { userId: accepted.userId, role: "editor" }, after: null });
    expect(await sessionsOf(t.db, accepted.userId)).toBe(0);
    expect(await findActor(t.db, { userId: accepted.userId, workspaceId })).toBeNull();
    // Whoever removes keeps their own session.
    expect(await sessionsOf(t.db, owner.userId)).toBe(1);
  });

  it("si cerrar las sesiones falla, la persona sigue siendo miembro", async () => {
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    await openSession(t.db, beto.id);
    const attempt = removeMember(t.db, owner, { workspaceId, userId: beto.id }, async () => {
      throw new Error("falla simulada");
    });
    await expect(attempt).rejects.toThrow("falla simulada");
    expect(await roleOf(t.db, workspaceId, beto.id)).toBe("viewer");
    expect(await sessionsOf(t.db, beto.id)).toBe(1);
  });
});

describe("cambiar roles", () => {
  it("cambia el rol y devuelve cómo estaba y cómo quedó", async () => {
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    const change = await setMemberRole(t.db, owner, {
      workspaceId,
      userId: beto.id,
      role: "admin",
    });
    expect(change).toEqual({
      before: { userId: beto.id, role: "viewer" },
      after: { userId: beto.id, role: "admin" },
    });
    expect(await roleOf(t.db, workspaceId, beto.id)).toBe("admin");
  });

  it("el último propietario no puede bajarse el rol ni quitarse", async () => {
    const down = setMemberRole(t.db, owner, {
      workspaceId,
      userId: owner.userId,
      role: "admin",
    });
    await expect(down).rejects.toSatisfy(failsWith("forbidden", "last_owner"));
    const out = removeMember(t.db, owner, { workspaceId, userId: owner.userId }, revokeSessions);
    await expect(out).rejects.toSatisfy(failsWith("forbidden", "last_owner"));
    expect(await roleOf(t.db, workspaceId, owner.userId)).toBe(OWNER_ROLE);
  });

  it("dos propietarios que se quitan entre sí a la vez dejan uno", async () => {
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    const second = await addMember(t.db, workspaceId, beto.id, OWNER_ROLE);
    const results = await Promise.allSettled([
      removeMember(t.db, owner, { workspaceId, userId: beto.id }, revokeSessions),
      removeMember(t.db, second, { workspaceId, userId: owner.userId }, revokeSessions),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const owners = (await listMembers(t.db, workspaceId)).filter((m) => m.role === OWNER_ROLE);
    expect(owners).toHaveLength(1);
  });

  it("un administrador no toca a un propietario ni da el rol de propietario", async () => {
    const dani = await insertUser(t.db, "dani@ejemplo.test");
    const admin = await addMember(t.db, workspaceId, dani.id, "admin");
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");

    const promote = setMemberRole(t.db, admin, {
      workspaceId,
      userId: beto.id,
      role: OWNER_ROLE,
    });
    await expect(promote).rejects.toSatisfy(failsWith("forbidden", "role_exceeds_actor"));
    const demote = setMemberRole(t.db, admin, {
      workspaceId,
      userId: owner.userId,
      role: "viewer",
    });
    await expect(demote).rejects.toSatisfy(failsWith("forbidden", "target_exceeds_actor"));
    const ok = await setMemberRole(t.db, admin, {
      workspaceId,
      userId: beto.id,
      role: "editor",
    });
    expect(ok.after?.role).toBe("editor");
  });

  it("un editor no cambia roles ni quita a nadie", async () => {
    const carla = await insertUser(t.db, "carla@ejemplo.test");
    const editor = await addMember(t.db, workspaceId, carla.id, "editor");
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    const change = setMemberRole(t.db, editor, { workspaceId, userId: beto.id, role: "editor" });
    await expect(change).rejects.toSatisfy(failsWith("forbidden"));
    const out = removeMember(t.db, editor, { workspaceId, userId: beto.id }, revokeSessions);
    await expect(out).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("a alguien que no es miembro no se le encuentra", async () => {
    const extra = await insertUser(t.db, "extra@ejemplo.test");
    const attempt = setMemberRole(t.db, owner, { workspaceId, userId: extra.id, role: "viewer" });
    await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
  });
});

describe("quien pide se vuelve a leer con el candado puesto", () => {
  it("un administrador al que ya le bajaron el rol no cambia ni quita a nadie", async () => {
    const dani = await insertUser(t.db, "dani@ejemplo.test");
    // The actor the request brings still says administrator.
    const stale = await addMember(t.db, workspaceId, dani.id, "admin");
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    await setMemberRole(t.db, owner, { workspaceId, userId: dani.id, role: "viewer" });

    const change = setMemberRole(t.db, stale, { workspaceId, userId: beto.id, role: "editor" });
    await expect(change).rejects.toSatisfy(failsWith("forbidden"));
    const out = removeMember(t.db, stale, { workspaceId, userId: beto.id }, revokeSessions);
    await expect(out).rejects.toSatisfy(failsWith("forbidden"));
    expect(await roleOf(t.db, workspaceId, beto.id)).toBe("viewer");
  });

  it("alguien a quien ya quitaron del espacio no cambia nada", async () => {
    const dani = await insertUser(t.db, "dani@ejemplo.test");
    const stale = await addMember(t.db, workspaceId, dani.id, "admin");
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    await removeMember(t.db, owner, { workspaceId, userId: dani.id }, revokeSessions);

    const out = removeMember(t.db, stale, { workspaceId, userId: beto.id }, revokeSessions);
    await expect(out).rejects.toSatisfy(failsWith("forbidden"));
    expect(await roleOf(t.db, workspaceId, beto.id)).toBe("viewer");
  });
});

describe("aislamiento entre espacios", () => {
  it("el propietario de un espacio no cambia ni quita a miembros de otro", async () => {
    const otherId = await insertWorkspace(t.db, "vivero", "XTS");
    const eva = await insertUser(t.db, "eva@ejemplo.test");
    await addMember(t.db, otherId, eva.id, OWNER_ROLE);
    const fede = await insertUser(t.db, "fede@ejemplo.test");
    await addMember(t.db, otherId, fede.id, "viewer");
    await openSession(t.db, fede.id);

    // From one's own workspace, the person of the other workspace is not found.
    const fromOwn = removeMember(t.db, owner, { workspaceId, userId: fede.id }, revokeSessions);
    await expect(fromOwn).rejects.toSatisfy(failsWith("not_found"));
    // Naming the other workspace, there is no permission.
    const inOther = removeMember(
      t.db,
      owner,
      { workspaceId: otherId, userId: fede.id },
      revokeSessions,
    );
    await expect(inOther).rejects.toSatisfy(failsWith("forbidden"));
    const promote = setMemberRole(t.db, owner, {
      workspaceId: otherId,
      userId: fede.id,
      role: "admin",
    });
    await expect(promote).rejects.toSatisfy(failsWith("forbidden"));

    expect(await roleOf(t.db, otherId, fede.id)).toBe("viewer");
    expect(await sessionsOf(t.db, fede.id)).toBe(1);
    expect((await listMembers(t.db, workspaceId)).map((m) => m.email)).toEqual([
      "ana@ejemplo.test",
    ]);
  });

  it("un identificador mal formado se responde como uno que no existe", async () => {
    const attempt = removeMember(
      t.db,
      owner,
      { workspaceId, userId: "no-es-un-id" },
      revokeSessions,
    );
    await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
  });
});
