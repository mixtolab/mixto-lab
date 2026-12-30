import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import {
  countLimitedAgentCall,
  type Database,
  recordAgentCallStart,
  saveAgentSettings,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAgentCalls, readAgentUse } from "./agent-activity";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let huerto: string;
let vivero: string;
let owner: Actor;
let editor: Actor;
let otherOwner: Actor;

const NONE = { filter: {} } as const;

async function note(workspaceId: string, userId: string, tool: string) {
  await recordAgentCallStart(db, {
    id: uuidv7(),
    workspaceId,
    userId,
    grantId: null,
    tool,
    effect: "read_structure",
    inputFingerprint: "b".repeat(64),
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  huerto = await insertWorkspace(db, "huerto", "XTS");
  vivero = await insertWorkspace(db, "vivero", "XTS");
  const ana = await insertUser(db, "ana@ejemplo.test");
  owner = await addMember(db, huerto, ana.id, OWNER_ROLE);
  editor = await addMember(db, huerto, (await insertUser(db, "beto@ejemplo.test")).id, "editor");
  otherOwner = await addMember(
    db,
    vivero,
    (await insertUser(db, "eva@ejemplo.test")).id,
    OWNER_ROLE,
  );
  await note(huerto, ana.id, "describe_space");
  await note(vivero, otherOwner.userId, "herramienta_del_vivero");
  await countLimitedAgentCall(db, {
    workspaceId: vivero,
    subjectId: uuidv7(),
    tool: "herramienta_del_vivero",
    reason: "per_day",
  });
});
afterAll(async () => {
  await t.drop();
});

describe("what the agents screen reads", () => {
  it("whoever administers sees what happened in their workspace and nothing of the other", async () => {
    const own = await readAgentUse(db, owner, huerto);
    expect(own.use.map((row) => row.tool)).toEqual(["describe_space"]);
    expect(own.limited).toEqual([]);
    expect((await readAgentCalls(db, owner, huerto, NONE)).rows.map((row) => row.tool)).toEqual([
      "describe_space",
    ]);
    const other = await readAgentUse(db, otherOwner, vivero);
    expect(other.use.map((row) => row.tool)).toEqual(["herramienta_del_vivero"]);
    expect(other.limited.map((row) => row.tool)).toEqual(["herramienta_del_vivero"]);
  });

  it("asks for the permission inside, and for that workspace", async () => {
    const forbidden = { code: "forbidden" };
    for (const [actor, workspaceId] of [
      [editor, huerto],
      [owner, vivero],
    ] as const) {
      await expect(readAgentUse(db, actor, workspaceId)).rejects.toMatchObject(forbidden);
      await expect(readAgentCalls(db, actor, workspaceId, NONE)).rejects.toMatchObject(forbidden);
    }
  });

  it("says how many days it adds up: a workspace that keeps less has less", async () => {
    expect((await readAgentUse(db, owner, huerto)).days).toBe(30);
    await saveAgentSettings(db, {
      workspaceId: huerto,
      userId: owner.userId,
      settings: { retentionDays: 7 },
    });
    expect((await readAgentUse(db, owner, huerto)).days).toBe(7);
  });
});
