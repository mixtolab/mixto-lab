import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import { countLimitedAgentCall, type Database, recordAgentCallStart } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAgentActivity } from "./agent-activity";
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

describe("lo que ve la pantalla de agentes", () => {
  it("quien administra ve la actividad de su espacio y nada del otro", async () => {
    const view = await readAgentActivity(db, owner, huerto, NONE);
    expect(view.page.rows.map((row) => row.tool)).toEqual(["describe_space"]);
    expect(view.limited).toEqual([]);
    const other = await readAgentActivity(db, otherOwner, vivero, NONE);
    expect(other.page.rows.map((row) => row.tool)).toEqual(["herramienta_del_vivero"]);
    expect(other.limited.map((row) => row.tool)).toEqual(["herramienta_del_vivero"]);
  });

  it("quien edita páginas no la lee: el permiso se pide dentro de la función", async () => {
    await expect(readAgentActivity(db, editor, huerto, NONE)).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("quien administra un espacio no lee la actividad de otro", async () => {
    await expect(readAgentActivity(db, owner, vivero, NONE)).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
