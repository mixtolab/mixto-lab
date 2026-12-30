import { type Actor, OWNER_ROLE } from "@mixto/core";
import { auditLog, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAgentSettings, parseAgentSettings, updateAgentSettings } from "./agent-settings";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let editor: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await insertWorkspace(db, "huerto", "XTS");
  owner = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "ana@ejemplo.test")).id,
    OWNER_ROLE,
  );
  editor = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "beto@ejemplo.test")).id,
    "editor",
  );
});
afterAll(async () => {
  await t.drop();
});

describe("el interruptor de los agentes", () => {
  it("lo cambia quien tiene agent.configure y queda en la auditoría con antes y después", async () => {
    await updateAgentSettings(db, owner, workspaceId, {
      enabled: true,
      callsPerDay: 100,
      retentionDays: null,
    });
    expect(await getAgentSettings(db, workspaceId)).toEqual({
      enabled: true,
      callsPerDay: 100,
      retentionDays: null,
    });
    const [row] = await db.select().from(auditLog);
    expect(row).toMatchObject({
      action: "agent_settings.changed",
      actorId: owner.userId,
      before: { enabled: false, callsPerDay: null, retentionDays: null },
      after: { enabled: true, callsPerDay: 100, retentionDays: null },
    });
  });

  it("sin cambios no deja fila", async () => {
    const before = (await db.select().from(auditLog)).length;
    await updateAgentSettings(db, owner, workspaceId, {
      enabled: true,
      callsPerDay: 100,
      retentionDays: null,
    });
    expect(await db.select().from(auditLog)).toHaveLength(before);
  });

  it("cambiar solo el plazo de la actividad también deja su fila de auditoría", async () => {
    const before = (await db.select().from(auditLog)).length;
    await updateAgentSettings(db, owner, workspaceId, {
      enabled: true,
      callsPerDay: 100,
      retentionDays: 30,
    });
    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({
      before: { retentionDays: null },
      after: { retentionDays: 30 },
    });
    await updateAgentSettings(db, owner, workspaceId, {
      enabled: true,
      callsPerDay: 100,
      retentionDays: null,
    });
  });

  it("changing one thing leaves the rest as it is", async () => {
    await updateAgentSettings(db, owner, workspaceId, { retentionDays: 45 });
    const { before, after } = await updateAgentSettings(db, owner, workspaceId, { enabled: false });
    expect(before).toEqual({ enabled: true, callsPerDay: 100, retentionDays: 45 });
    expect(after).toEqual({ enabled: false, callsPerDay: 100, retentionDays: 45 });
    expect(await getAgentSettings(db, workspaceId)).toEqual(after);
    expect((await db.select().from(auditLog)).at(-1)).toMatchObject({ before, after });
    await updateAgentSettings(db, owner, workspaceId, { enabled: true, retentionDays: null });
  });

  it("quien administra un espacio no mueve el interruptor de otro", async () => {
    const other = await insertWorkspace(db, "vivero", "XTS");
    await expect(
      updateAgentSettings(db, owner, other, {
        enabled: true,
        callsPerDay: null,
        retentionDays: null,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await getAgentSettings(db, other)).enabled).toBe(false);
  });

  it("quien edita páginas no lo toca, y no cambia nada", async () => {
    await expect(
      updateAgentSettings(db, editor, workspaceId, {
        enabled: false,
        callsPerDay: null,
        retentionDays: null,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await getAgentSettings(db, workspaceId)).enabled).toBe(true);
  });

  it("revisa lo que llega de afuera", () => {
    expect(parseAgentSettings({ enabled: true, callsPerDay: null, retentionDays: null })).toEqual({
      enabled: true,
      callsPerDay: null,
      retentionDays: null,
    });
    // What does not arrive is not changed; null does change it, to the factory value.
    expect(parseAgentSettings({ callsPerDay: null })).toEqual({ callsPerDay: null });
    for (const callsPerDay of [0, 1.5, -3, 1_000_001, "5", Number.NaN]) {
      expect(() =>
        parseAgentSettings({ enabled: true, callsPerDay, retentionDays: null }),
      ).toThrow();
    }
    expect(() =>
      parseAgentSettings({ enabled: "yes", callsPerDay: null, retentionDays: null }),
    ).toThrow();
  });
});
