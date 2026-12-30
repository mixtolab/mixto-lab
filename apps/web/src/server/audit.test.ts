/**
 * Condition of task 10: each action of task 9 leaves a row with author, before and after, written
 * together with the change. Here each one is walked against real Postgres, and it is checked that a
 * change that fails leaves no row and that no row keeps the link or its hash.
 */
import { type Actor, OWNER_ROLE } from "@mixto/core";
import { type AuditRow, auditLog, listAudit } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkspaceSettings } from "@/lib/workspace-settings";
import { acceptInvitation, createInvitation, hashToken, revokeInvitation } from "./invitations";
import { removeMember, setMemberRole } from "./members";
import { createFirstOwner } from "./setup";
import { addMember, insertUser, insertWorkspace, revokeSessions } from "./test-helpers";
import { updateWorkspaceSettings } from "./workspaces";

let t: TestDatabase;
let workspaceId: string;
let owner: Actor;

const settings = (over: Partial<WorkspaceSettings> = {}): WorkspaceSettings => ({
  name: "Huerto de Prueba",
  slug: "huerto",
  timezone: "Etc/UTC",
  locale: "es",
  formatLocale: "es",
  currency: "XTS",
  weekStart: 1,
  ...over,
});

async function rows(id = workspaceId): Promise<AuditRow[]> {
  // From the oldest to the newest, to read the walkthrough in order.
  return (await listAudit(t.db, { workspaceId: id }, { limit: 200 })).rows.reverse();
}

beforeEach(async () => {
  t = await createTestDatabase();
  workspaceId = await insertWorkspace(t.db, "huerto", "XTS");
  const ana = await insertUser(t.db, "ana@ejemplo.test", "Ana");
  owner = await addMember(t.db, workspaceId, ana.id, OWNER_ROLE);
});

afterEach(async () => {
  await t?.drop();
});

describe("cada acción de la tarea 9 deja su fila", () => {
  // Creates and migrates a second database inside the test, besides that of the `beforeEach`.
  it("primer arranque: espacio creado, con la persona propietaria como autora", {
    timeout: 30_000,
  }, async () => {
    const fresh = await createTestDatabase();
    try {
      const result = await createFirstOwner(fresh.db, {
        workspace: settings({ slug: "nuevo" }),
        createOwner: (tx) => insertUser(tx, "carla@ejemplo.test", "Carla"),
      });
      const [row] = (await listAudit(fresh.db, { workspaceId: result.workspaceId })).rows;
      expect(row).toMatchObject({
        action: "workspace.created",
        actorId: result.userId,
        actorName: "Carla",
        entityType: "workspace",
        entityId: result.workspaceId,
        before: null,
      });
      expect(row?.after).toMatchObject({ slug: "nuevo", currency: "XTS", ownerId: result.userId });
    } finally {
      await fresh.drop();
    }
  });

  it("ajustes del espacio: solo los campos que cambiaron, y nada si no cambió nada", async () => {
    await updateWorkspaceSettings(
      t.db,
      owner,
      workspaceId,
      settings({ name: "Otro nombre", slug: "huerto" }),
    );
    await updateWorkspaceSettings(
      t.db,
      owner,
      workspaceId,
      settings({ name: "Otro nombre", slug: "huerto" }),
    );
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      action: "workspace.updated",
      actorId: owner.userId,
      actorName: "Ana",
      entityId: workspaceId,
      before: { name: "huerto" },
      after: { name: "Otro nombre" },
    });
  });

  it("cambiar rol y quitar: cómo estaba y cómo quedó", async () => {
    const beto = await insertUser(t.db, "beto@ejemplo.test", "Beto");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    await setMemberRole(t.db, owner, { workspaceId, userId: beto.id, role: "editor" });
    // Same role again: it is not a change, it leaves no row.
    await setMemberRole(t.db, owner, { workspaceId, userId: beto.id, role: "editor" });
    await removeMember(t.db, owner, { workspaceId, userId: beto.id }, revokeSessions);
    const all = await rows();
    expect(all.map((r) => r.action)).toEqual(["member.role_changed", "member.removed"]);
    expect(all[0]).toMatchObject({
      actorId: owner.userId,
      entityType: "member",
      entityId: beto.id,
      before: { email: "beto@ejemplo.test", role: "viewer" },
      after: { email: "beto@ejemplo.test", role: "editor" },
    });
    expect(all[1]).toMatchObject({
      actorId: owner.userId,
      entityId: beto.id,
      before: { email: "beto@ejemplo.test", role: "editor" },
      after: null,
    });
  });

  it("aceptar cuando ya era miembro lo dice, y el rol no cambia", async () => {
    const eva = await insertUser(t.db, "eva@ejemplo.test", "Eva");
    const inv = await createInvitation(t.db, owner, {
      workspaceId,
      email: "eva@ejemplo.test",
      role: "editor",
    });
    // They sign in by another path before using the link.
    await addMember(t.db, workspaceId, eva.id, "viewer");
    await acceptInvitation(t.db, { token: inv.token, signedInUserId: eva.id, newAccount: null });
    const accepted = (await rows()).find((r) => r.action === "invitation.accepted");
    expect(accepted).toMatchObject({
      actorId: eva.id,
      after: { email: "eva@ejemplo.test", userId: eva.id, alreadyMember: true },
    });
  });

  it("invitar, reemplazar, anular y aceptar", async () => {
    const first = await createInvitation(t.db, owner, {
      workspaceId,
      email: "dani@ejemplo.test",
      role: "viewer",
    });
    const second = await createInvitation(t.db, owner, {
      workspaceId,
      email: "dani@ejemplo.test",
      role: "editor",
    });
    const accepted = await acceptInvitation(t.db, {
      token: second.token,
      signedInUserId: null,
      newAccount: (tx, email) => insertUser(tx, email, "Dani"),
    });
    const extra = await createInvitation(t.db, owner, {
      workspaceId,
      email: "eli@ejemplo.test",
      role: "viewer",
    });
    await revokeInvitation(t.db, owner, { workspaceId, invitationId: extra.invitation.id });

    const all = await rows();
    expect(all.map((r) => r.action)).toEqual([
      "invitation.created",
      "invitation.created",
      "invitation.accepted",
      "invitation.created",
      "invitation.revoked",
    ]);
    expect(all[1]?.after).toMatchObject({
      email: "dani@ejemplo.test",
      role: "editor",
      replacedInvitations: [first.invitation.id],
    });
    // Accept: the author is whoever accepted, with the account created in that same step.
    expect(all[2]).toMatchObject({
      actorId: accepted.userId,
      actorName: "Dani",
      entityId: second.invitation.id,
      after: {
        email: "dani@ejemplo.test",
        role: "editor",
        userId: accepted.userId,
        alreadyMember: false,
      },
    });
    expect(all[4]).toMatchObject({
      actorId: owner.userId,
      entityId: extra.invitation.id,
      before: { email: "eli@ejemplo.test", role: "viewer" },
      after: null,
    });
  });
});

describe("las filas son confiables", () => {
  it("un cambio rechazado no deja fila", async () => {
    await expect(
      setMemberRole(t.db, owner, { workspaceId, userId: owner.userId, role: "admin" }),
    ).rejects.toThrow();
    await expect(
      removeMember(t.db, owner, { workspaceId, userId: owner.userId }, revokeSessions),
    ).rejects.toThrow();
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    await addMember(t.db, workspaceId, beto.id, "viewer");
    await expect(
      removeMember(t.db, owner, { workspaceId, userId: beto.id }, async () => {
        throw new Error("falla simulada");
      }),
    ).rejects.toThrow("falla simulada");
    const [total] = await t.db.select({ n: count() }).from(auditLog);
    expect(total?.n).toBe(0);
  });

  it("ninguna fila guarda el enlace ni su hash", async () => {
    const created = await createInvitation(t.db, owner, {
      workspaceId,
      email: "dani@ejemplo.test",
      role: "viewer",
    });
    await acceptInvitation(t.db, {
      token: created.token,
      signedInUserId: null,
      newAccount: (tx, email) => insertUser(tx, email),
    });
    const text = JSON.stringify(await t.db.select().from(auditLog));
    expect(text).not.toContain(created.token);
    expect(text).not.toContain(hashToken(created.token));
  });

  it("el registro de un espacio no muestra el de otro", async () => {
    const other = await insertWorkspace(t.db, "otro", "XTS");
    const eve = await insertUser(t.db, "eve@ejemplo.test");
    const eveActor = await addMember(t.db, other, eve.id, OWNER_ROLE);
    await updateWorkspaceSettings(
      t.db,
      eveActor,
      other,
      settings({ name: "Del otro", slug: "otro" }),
    );
    expect(await rows()).toHaveLength(0);
    expect(await rows(other)).toHaveLength(1);
    expect(
      (await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId))).length,
    ).toBe(0);
  });
});
