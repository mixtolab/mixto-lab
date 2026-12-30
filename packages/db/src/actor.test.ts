import { can, uuidv7 } from "@mixto/core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countOwners, findActor } from "./actor";
import type { Database } from "./client";
import { member, user, workspace } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

async function newWorkspace() {
  const [w] = await db
    .insert(workspace)
    .values({
      slug: `ws-${Math.floor(Math.random() * 1e9)}`,
      name: "Prueba",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XXX",
      weekStart: 1,
    })
    .returning();
  if (!w) throw new Error("no workspace");
  return w;
}

async function newMember(workspaceId: string, role: string) {
  const [u] = await db
    .insert(user)
    .values({ name: "Persona de prueba", email: `p${uuidv7()}@example.test` })
    .returning();
  if (!u) throw new Error("no user");
  await db.insert(member).values({ workspaceId, userId: u.id, role });
  return u;
}

/** Runs something that must fail and returns the database error. */
async function failure(
  run: () => Promise<unknown>,
): Promise<{ message: string; constraint?: string }> {
  try {
    await run();
  } catch (error) {
    const e = error as { cause?: { message?: string; constraint?: string }; message: string };
    return e.cause?.constraint === undefined
      ? { message: e.cause?.message ?? e.message }
      : { message: e.cause.message ?? e.message, constraint: e.cause.constraint };
  }
  throw new Error("expected the query to fail");
}

const setRole = (workspaceId: string, userId: string, role: string) =>
  db
    .update(member)
    .set({ role })
    .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)));
const remove = (workspaceId: string, userId: string) =>
  db.delete(member).where(and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)));

describe("actor desde la base", () => {
  it("arma el actor de un miembro con los permisos de su rol", async () => {
    const w = await newWorkspace();
    const editor = await newMember(w.id, "editor");
    const actor = await findActor(db, { userId: editor.id, workspaceId: w.id });
    expect(actor).toMatchObject({ userId: editor.id, workspaceId: w.id, role: "editor" });
    expect(can(actor, "page.edit", { type: "page", workspaceId: w.id })).toBe(true);
    expect(can(actor, "member.manage", { type: "workspace", workspaceId: w.id })).toBe(false);
  });

  it("quien no es miembro de ese espacio no tiene actor", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    const person = await newMember(a.id, "owner");
    expect(await findActor(db, { userId: person.id, workspaceId: b.id })).toBeNull();
    expect(await findActor(db, { userId: uuidv7(), workspaceId: a.id })).toBeNull();
    expect(await findActor(db, { userId: "no-es-un-id", workspaceId: a.id })).toBeNull();
    expect(await findActor(db, { userId: person.id, workspaceId: "' or 1=1 --" })).toBeNull();
  });

  it("al quitar a un miembro deja de tener actor en la consulta siguiente", async () => {
    const w = await newWorkspace();
    await newMember(w.id, "owner");
    const viewer = await newMember(w.id, "viewer");
    expect(await findActor(db, { userId: viewer.id, workspaceId: w.id })).not.toBeNull();
    await remove(w.id, viewer.id);
    expect(await findActor(db, { userId: viewer.id, workspaceId: w.id })).toBeNull();
  });

  it("un espacio borrado no da acceso a nadie", async () => {
    const w = await newWorkspace();
    const owner = await newMember(w.id, "owner");
    await db.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, w.id));
    expect(await findActor(db, { userId: owner.id, workspaceId: w.id })).toBeNull();
  });

  it("un rol guardado que nadie conoce deja un actor sin permisos", async () => {
    const w = await newWorkspace();
    const odd = await newMember(w.id, "superadmin");
    const actor = await findActor(db, { userId: odd.id, workspaceId: w.id });
    expect(actor?.permissions).toEqual([]);
    expect(can(actor, "page.view", { type: "page", workspaceId: w.id })).toBe(false);
  });

  it("cuenta los propietarios de un espacio", async () => {
    const w = await newWorkspace();
    const other = await newWorkspace();
    expect(await countOwners(db, w.id)).toBe(0);
    await newMember(w.id, "owner");
    await newMember(w.id, "owner");
    await newMember(w.id, "admin");
    await newMember(other.id, "owner");
    expect(await countOwners(db, w.id)).toBe(2);
    expect(await countOwners(db, "no-es-un-id")).toBe(0);
  });
});

describe("la base conserva al menos un propietario por espacio", () => {
  it("rechaza quitar al último propietario", async () => {
    const w = await newWorkspace();
    const owner = await newMember(w.id, "owner");
    await newMember(w.id, "admin");
    const error = await failure(() => remove(w.id, owner.id));
    expect(error.constraint).toBe("member_keep_one_owner");
    expect(error.message).toMatch(/must keep at least one owner/);
    expect(await countOwners(db, w.id)).toBe(1);
  });

  it("rechaza degradar al último propietario", async () => {
    const w = await newWorkspace();
    const owner = await newMember(w.id, "owner");
    expect((await failure(() => setRole(w.id, owner.id, "admin"))).constraint).toBe(
      "member_keep_one_owner",
    );
    expect(await countOwners(db, w.id)).toBe(1);
  });

  it("rechaza borrar a la persona que es la última propietaria de un espacio", async () => {
    const w = await newWorkspace();
    const owner = await newMember(w.id, "owner");
    expect((await failure(() => db.delete(user).where(eq(user.id, owner.id)))).constraint).toBe(
      "member_keep_one_owner",
    );
    expect(await db.select().from(user).where(eq(user.id, owner.id))).toHaveLength(1);
  });

  it("con dos propietarios, uno puede salir o bajar de rol, pero no los dos", async () => {
    const w = await newWorkspace();
    const first = await newMember(w.id, "owner");
    const second = await newMember(w.id, "owner");
    await setRole(w.id, first.id, "viewer");
    expect((await failure(() => remove(w.id, second.id))).constraint).toBe("member_keep_one_owner");
    expect(await countOwners(db, w.id)).toBe(1);
  });

  it("degradar a todos los propietarios en una sola instrucción también se rechaza", async () => {
    const w = await newWorkspace();
    await newMember(w.id, "owner");
    await newMember(w.id, "owner");
    const error = await failure(() =>
      db.update(member).set({ role: "admin" }).where(eq(member.workspaceId, w.id)),
    );
    expect(error.constraint).toBe("member_keep_one_owner");
    expect(await countOwners(db, w.id)).toBe(2);
  });

  it("transferir la propiedad funciona: primero se nombra al nuevo, después baja el anterior", async () => {
    const w = await newWorkspace();
    const previous = await newMember(w.id, "owner");
    const next = await newMember(w.id, "admin");
    await db.transaction(async (tx) => {
      await tx
        .update(member)
        .set({ role: "owner" })
        .where(and(eq(member.workspaceId, w.id), eq(member.userId, next.id)));
      await tx
        .update(member)
        .set({ role: "admin" })
        .where(and(eq(member.workspaceId, w.id), eq(member.userId, previous.id)));
    });
    expect((await findActor(db, { userId: next.id, workspaceId: w.id }))?.role).toBe("owner");
    expect(await countOwners(db, w.id)).toBe(1);
  });

  it("quitar o cambiar a quien no es propietario no se ve afectado", async () => {
    const w = await newWorkspace();
    const admin = await newMember(w.id, "admin");
    await setRole(w.id, admin.id, "viewer");
    await remove(w.id, admin.id);
    expect(await findActor(db, { userId: admin.id, workspaceId: w.id })).toBeNull();
  });

  it("borrar el espacio completo sí se permite", async () => {
    const w = await newWorkspace();
    await newMember(w.id, "owner");
    await db.delete(workspace).where(eq(workspace.id, w.id));
    expect(await countOwners(db, w.id)).toBe(0);
  });

  it("dos cambios a la vez no dejan el espacio sin propietario", async () => {
    for (let round = 0; round < 5; round += 1) {
      const w = await newWorkspace();
      const first = await newMember(w.id, "owner");
      const second = await newMember(w.id, "owner");
      const results = await Promise.allSettled([
        db.transaction(async (tx) => {
          await tx
            .update(member)
            .set({ role: "admin" })
            .where(and(eq(member.workspaceId, w.id), eq(member.userId, first.id)));
          await tx.execute("select pg_sleep(0.05)");
        }),
        db.transaction(async (tx) => {
          await tx
            .delete(member)
            .where(and(eq(member.workspaceId, w.id), eq(member.userId, second.id)));
          await tx.execute("select pg_sleep(0.05)");
        }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await countOwners(db, w.id)).toBe(1);
    }
  });

  // With these levels each transaction looks at the snapshot of when it started and does not see
  // the other's change: the database has to make the second fail, not let it pass.
  it.each(["repeatable read", "serializable"] as const)(
    "dos cambios a la vez tampoco lo dejan sin propietario con aislamiento %s",
    async (isolationLevel) => {
      for (let round = 0; round < 5; round += 1) {
        const w = await newWorkspace();
        const first = await newMember(w.id, "owner");
        const second = await newMember(w.id, "owner");
        const results = await Promise.allSettled([
          db.transaction(
            async (tx) => {
              // The first query fixes the snapshot; the change arrives when both already have it.
              await tx.execute("select pg_sleep(0.02)");
              await tx
                .update(member)
                .set({ role: "admin" })
                .where(and(eq(member.workspaceId, w.id), eq(member.userId, first.id)));
              await tx.execute("select pg_sleep(0.05)");
            },
            { isolationLevel },
          ),
          db.transaction(
            async (tx) => {
              await tx.execute("select pg_sleep(0.02)");
              await tx
                .delete(member)
                .where(and(eq(member.workspaceId, w.id), eq(member.userId, second.id)));
              await tx.execute("select pg_sleep(0.05)");
            },
            { isolationLevel },
          ),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(await countOwners(db, w.id)).toBe(1);
      }
    },
  );
});
