/**
 * Condition of task 9, first half: a guest accepts and gets in with their role. The link serves
 * only once, expires and can be voided; only whoever has permission invites, and nobody gives more
 * than they have.
 */
import { type Actor, isAppError, OWNER_ROLE } from "@mixto/core";
import { findActor, invitation, member } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acceptInvitation,
  createInvitation,
  findInvitationByToken,
  hashToken,
  INVITATION_TTL_MS,
  listPendingInvitations,
  revokeInvitation,
} from "./invitations";
import { removeMember, setMemberRole } from "./members";
import { addMember, insertUser, insertWorkspace, revokeSessions } from "./test-helpers";

let t: TestDatabase;
let workspaceId: string;
let owner: Actor;

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

const newAccount = (name: string) => (tx: Parameters<typeof insertUser>[0], email: string) =>
  insertUser(tx, email, name);

beforeEach(async () => {
  t = await createTestDatabase();
  workspaceId = await insertWorkspace(t.db, "huerto", "XTS");
  const ana = await insertUser(t.db, "ana@ejemplo.test");
  owner = await addMember(t.db, workspaceId, ana.id, OWNER_ROLE);
});

afterEach(async () => {
  await t?.drop();
});

describe("crear invitaciones", () => {
  it("guarda solo el hash del token y queda pendiente", async () => {
    const created = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "editor",
    });
    const [row] = await t.db.select().from(invitation);
    expect(row?.tokenHash).toBe(hashToken(created.token));
    expect(JSON.stringify(row)).not.toContain(created.token);
    const pending = await listPendingInvitations(t.db, workspaceId);
    expect(pending.map((p) => p.email)).toEqual(["beto@ejemplo.test"]);
  });

  it("una invitación nueva al mismo correo reemplaza a la anterior", async () => {
    const first = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    const second = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "editor",
    });
    expect(second.replaced).toEqual([first.invitation.id]);
    expect(await findInvitationByToken(t.db, first.token)).toBeNull();
    expect((await findInvitationByToken(t.db, second.token))?.role).toBe("editor");
  });

  it("a quien ya es miembro no se le invita", async () => {
    const attempt = createInvitation(t.db, owner, {
      workspaceId,
      email: "ana@ejemplo.test",
      role: "viewer",
    });
    await expect(attempt).rejects.toSatisfy(failsWith("conflict", "alreadyMember"));
  });

  it("un editor no puede invitar", async () => {
    const carla = await insertUser(t.db, "carla@ejemplo.test");
    const editor = await addMember(t.db, workspaceId, carla.id, "editor");
    const attempt = createInvitation(t.db, editor, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden"));
    expect(await t.db.select().from(invitation)).toHaveLength(0);
  });

  it("un administrador no puede invitar como propietario", async () => {
    const dani = await insertUser(t.db, "dani@ejemplo.test");
    const admin = await addMember(t.db, workspaceId, dani.id, "admin");
    const attempt = createInvitation(t.db, admin, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: OWNER_ROLE,
    });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden", "role_exceeds_actor"));
    const ok = await createInvitation(t.db, admin, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "editor",
    });
    expect(ok.invitation.role).toBe("editor");
  });

  it("no sirve para otro espacio", async () => {
    const otherId = await insertWorkspace(t.db, "vivero", "XTS");
    const attempt = createInvitation(t.db, owner, {
      workspaceId: otherId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    await expect(attempt).rejects.toSatisfy(failsWith("forbidden"));
  });
});

describe("aceptar invitaciones", () => {
  it("sin cuenta: crea la cuenta y entra con su rol", async () => {
    const { token } = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "editor",
    });
    const view = await findInvitationByToken(t.db, token);
    expect(view).toMatchObject({ workspaceSlug: "huerto", role: "editor", hasAccount: false });

    const result = await acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    expect(result.workspaceSlug).toBe("huerto");
    const actor = await findActor(t.db, { userId: result.userId, workspaceId });
    expect(actor?.role).toBe("editor");
    expect(await listPendingInvitations(t.db, workspaceId)).toHaveLength(0);
  });

  it("el enlace sirve una sola vez, aunque se use dos veces a la vez", async () => {
    const { token } = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    const results = await Promise.allSettled([
      acceptInvitation(t.db, { token, signedInUserId: null, newAccount: newAccount("Beto") }),
      acceptInvitation(t.db, { token, signedInUserId: null, newAccount: newAccount("Beto") }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await t.db.select().from(member).where(eq(member.workspaceId, workspaceId)),
    ).toHaveLength(2);
    const again = acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    await expect(again).rejects.toSatisfy(failsWith("not_found"));
  });

  it("vencida no sirve", async () => {
    const past = new Date(Date.now() - INVITATION_TTL_MS - 60_000);
    const { token } = await createInvitation(
      t.db,
      owner,
      { workspaceId, email: "beto@ejemplo.test", role: "viewer" },
      past,
    );
    expect(await findInvitationByToken(t.db, token)).toBeNull();
    const attempt = acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
  });

  it("anulada no sirve", async () => {
    const created = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    await revokeInvitation(t.db, owner, { workspaceId, invitationId: created.invitation.id });
    expect(await findInvitationByToken(t.db, created.token)).toBeNull();
  });

  it("un token inventado no encuentra nada", async () => {
    expect(await findInvitationByToken(t.db, "no-existe")).toBeNull();
    expect(await findInvitationByToken(t.db, "")).toBeNull();
    expect(await findInvitationByToken(t.db, "x".repeat(500))).toBeNull();
  });

  it("con cuenta existente: solo la acepta esa persona, ya dentro", async () => {
    const beto = await insertUser(t.db, "beto@ejemplo.test");
    const intruso = await insertUser(t.db, "intruso@ejemplo.test");
    const { token } = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    expect((await findInvitationByToken(t.db, token))?.hasAccount).toBe(true);

    for (const signedInUserId of [null, intruso.id]) {
      const attempt = acceptInvitation(t.db, {
        token,
        signedInUserId,
        newAccount: newAccount("Otro"),
      });
      await expect(attempt).rejects.toSatisfy(failsWith("forbidden", "signInRequired"));
    }
    const result = await acceptInvitation(t.db, {
      token,
      signedInUserId: beto.id,
      newAccount: null,
    });
    expect(result.userId).toBe(beto.id);
    expect((await findActor(t.db, { userId: beto.id, workspaceId }))?.role).toBe("viewer");
  });

  it("anular no alcanza a las invitaciones de otro espacio", async () => {
    const otherId = await insertWorkspace(t.db, "vivero", "XTS");
    const eva = await insertUser(t.db, "eva@ejemplo.test");
    const otherOwner = await addMember(t.db, otherId, eva.id, OWNER_ROLE);
    const created = await createInvitation(t.db, otherOwner, {
      workspaceId: otherId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    // With the identifier of another's invitation, in one's own workspace it is not found.
    const inOwn = revokeInvitation(t.db, owner, {
      workspaceId,
      invitationId: created.invitation.id,
    });
    await expect(inOwn).rejects.toSatisfy(failsWith("not_found"));
    // And naming the other workspace, there is no permission.
    const inOther = revokeInvitation(t.db, owner, {
      workspaceId: otherId,
      invitationId: created.invitation.id,
    });
    await expect(inOther).rejects.toSatisfy(failsWith("forbidden"));
    expect(await findInvitationByToken(t.db, created.token)).not.toBeNull();
    const malformed = revokeInvitation(t.db, owner, { workspaceId, invitationId: "no-es-un-id" });
    await expect(malformed).rejects.toSatisfy(failsWith("not_found"));
  });

  it("sin cuenta y sin datos de cuenta, no acepta", async () => {
    const { token } = await createInvitation(t.db, owner, {
      workspaceId,
      email: "beto@ejemplo.test",
      role: "viewer",
    });
    const attempt = acceptInvitation(t.db, { token, signedInUserId: null, newAccount: null });
    await expect(attempt).rejects.toSatisfy(failsWith("validation_failed"));
    expect(await findInvitationByToken(t.db, token)).not.toBeNull();
  });
});

describe("la invitación vale mientras quien invitó pueda invitar", () => {
  async function adminWithInvitation(role: string) {
    const dani = await insertUser(t.db, "dani@ejemplo.test");
    const admin = await addMember(t.db, workspaceId, dani.id, "admin");
    const created = await createInvitation(t.db, admin, {
      workspaceId,
      email: "beto@ejemplo.test",
      role,
    });
    return { admin, token: created.token };
  }

  it("al quitar a quien invitó, su invitación pendiente deja de servir", async () => {
    const { admin, token } = await adminWithInvitation("admin");
    await removeMember(t.db, owner, { workspaceId, userId: admin.userId }, revokeSessions);

    expect(await findInvitationByToken(t.db, token)).toBeNull();
    expect(await listPendingInvitations(t.db, workspaceId)).toHaveLength(0);
    const attempt = acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
    expect(
      await t.db.select().from(member).where(eq(member.workspaceId, workspaceId)),
    ).toHaveLength(1);
  });

  it("al bajarle el rol, deja de servir la invitación que ya no podría hacer", async () => {
    const { admin, token } = await adminWithInvitation("editor");
    await setMemberRole(t.db, owner, { workspaceId, userId: admin.userId, role: "viewer" });

    expect(await findInvitationByToken(t.db, token)).toBeNull();
    const attempt = acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    await expect(attempt).rejects.toSatisfy(failsWith("not_found"));
  });

  it("si quien invitó sigue pudiendo invitar con ese rol, la invitación sirve", async () => {
    const { admin, token } = await adminWithInvitation("editor");
    // Rises to owner: can keep inviting editors.
    await setMemberRole(t.db, owner, { workspaceId, userId: admin.userId, role: OWNER_ROLE });

    expect(await listPendingInvitations(t.db, workspaceId)).toHaveLength(1);
    const result = await acceptInvitation(t.db, {
      token,
      signedInUserId: null,
      newAccount: newAccount("Beto"),
    });
    expect((await findActor(t.db, { userId: result.userId, workspaceId }))?.role).toBe("editor");
  });
});
