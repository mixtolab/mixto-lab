/**
 * The keys as the settings screen creates them (ADR 0317): who can, for how long, and that the whole
 * key is only in the answer of the creation. With the real database and door; the data is made up.
 */
import { createConnectorRegistry } from "@mixto/connectors";
import { type Actor, createLogger, OWNER_ROLE } from "@mixto/core";
import {
  agentCall,
  agentGrant,
  auditLog,
  type Database,
  saveAgentSettings,
  session,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createWidgetRegistry } from "@mixto/widgets";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentDoorDeps, handleAgentDoor } from "./agent-door/door";
import { buildToolRegistry } from "./agent-door/registry";
import { fakeTools } from "./agent-door/testing/tools";
import { queryDeps } from "./agent-door/testing/world";
import {
  AGENT_KEY_TERMS,
  agentDoorUrl,
  createAgentKeyFromSettings,
  parseAgentKeyForm,
} from "./agent-settings";
import {
  AGENT_KEY_MAX_DAYS,
  listOwnAgentGrants,
  listWorkspaceAgentGrants,
  revokeAgentGrant,
} from "./auth/agent-grants";
import { createSecurityLog } from "./auth/security-log";
import { addMember, insertUser, insertWorkspace, openSession } from "./test-helpers";

const DAY = 24 * 60 * 60 * 1000;

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let lines: string[];
let deps: AgentDoorDeps;

async function sessionOf(actor: Actor, identified = true) {
  const sessionToken = await openSession(db, actor.userId);
  const [row] = await db
    .update(session)
    .set({ identifiedAt: identified ? sql`now()` : null })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  return { sessionId: row.id, sessionToken };
}

const create = async (actor: Actor, change: { workspaceId?: string; identified?: boolean } = {}) =>
  createAgentKeyFromSettings(db, actor, {
    workspaceId: change.workspaceId ?? workspaceId,
    session: await sessionOf(actor, change.identified),
    name: "Asistente del huerto",
    scope: "drafts",
    expiresInDays: 30,
  });

const knock = (key: string) =>
  handleAgentDoor(
    new Request("http://mixto.test/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "describe_space", arguments: {} },
      }),
    }),
    deps,
  ).then(async (response) => {
    // Read whole: the call is noted when the answer closes.
    await response.text();
    return response.status;
  });

beforeEach(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await insertWorkspace(db, "huerto", "XTS");
  const ana = await insertUser(db, "ana@ejemplo.test");
  const beto = await insertUser(db, "beto@ejemplo.test");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
  lines = [];
  const logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  const connectors = createConnectorRegistry();
  deps = {
    db,
    logger,
    registry: buildToolRegistry(fakeTools),
    widgets: createWidgetRegistry(),
    connectors,
    query: queryDeps(db, connectors),
    securityLog: createSecurityLog({ logger, timers: false }),
    appOrigin: "http://mixto.test",
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
  await saveAgentSettings(db, {
    workspaceId,
    userId: owner.userId,
    settings: { enabled: true, callsPerDay: null, retentionDays: null },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.drop();
});

describe("who creates a key from the settings", () => {
  it("needs agent.configure: an editor, who can use agents, creates none", async () => {
    await expect(create(editor)).rejects.toMatchObject({ code: "forbidden" });
    expect(await db.select().from(agentGrant)).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it("does not reach another workspace", async () => {
    const other = await insertWorkspace(db, "vivero", "XTS");
    await expect(create(owner, { workspaceId: other })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(await db.select().from(agentGrant)).toEqual([]);
  });

  it("has to have confirmed who they are", async () => {
    await expect(create(owner, { identified: false })).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "identifyFirst" },
    });
    expect(await db.select().from(agentGrant)).toEqual([]);
  });
});

describe("the life of a key", () => {
  it("lets the agent in, expires when it said and is audited", async () => {
    const { key, grant } = await create(owner);
    expect(grant.expiresAt.getTime() - grant.createdAt.getTime()).toBe(30 * DAY);
    expect(await knock(key)).toBe(200);
    const [row] = await db.select().from(auditLog);
    expect(row).toMatchObject({
      action: "agent_grant.created",
      actorId: owner.userId,
      after: { name: "Asistente del huerto", scope: "drafts" },
    });

    await db
      .update(agentGrant)
      .set({
        createdAt: sql`clock_timestamp() - interval '31 days'`,
        expiresAt: sql`clock_timestamp()`,
      })
      .where(eq(agentGrant.id, grant.id));
    expect(await knock(key)).toBe(401);
    expect((await listWorkspaceAgentGrants(db, owner, workspaceId))[0]?.status).toBe("expired");
  });

  it("stops working on the call after it is revoked, and who did it is audited", async () => {
    const { key, grant } = await create(owner);
    expect(await knock(key)).toBe(200);
    await revokeAgentGrant(db, owner, { workspaceId, grantId: grant.id });
    expect(await knock(key)).toBe(401);
    expect((await db.select().from(auditLog)).map((row) => row.action)).toEqual([
      "agent_grant.created",
      "agent_grant.revoked",
    ]);
  });

  it("is whole only in the answer of its creation: not in the lists, the database or the logs", async () => {
    const printed: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk) => {
        printed.push(String(chunk));
        return true;
      });
    }
    const { key, grant } = await create(owner);
    await knock(key);
    await revokeAgentGrant(db, owner, { workspaceId, grantId: grant.id });
    await knock(key);
    vi.restoreAllMocks();
    // The control: the door did log, and the call was noted.
    expect(lines.some((line) => line.includes("agent.tool_call_finished"))).toBe(true);
    const calls = await db.select().from(agentCall);
    expect(calls).toHaveLength(1);

    const everything = JSON.stringify([
      lines,
      printed,
      calls,
      await db.select().from(agentGrant),
      await db.select().from(auditLog),
      await listOwnAgentGrants(db, owner, workspaceId),
      await listWorkspaceAgentGrants(db, owner, workspaceId),
    ]);
    expect(everything).not.toContain(key);
    // Nor its secret part, without the fixed start.
    expect(everything).not.toContain(key.slice(-43));
  });
});

describe("the form of a key", () => {
  const good = { name: " Asistente ", scope: "data", expiresInDays: "90" };

  it("is read clean, and the longest term is the longest a key can last", () => {
    expect(parseAgentKeyForm(good)).toEqual({
      ok: true,
      key: { name: "Asistente", scope: "data", expiresInDays: 90 },
    });
    expect(Math.max(...AGENT_KEY_TERMS)).toBe(AGENT_KEY_MAX_DAYS);
  });

  it("says each field that does not hold", () => {
    const errorsOf = (change: Partial<typeof good>) => {
      const read = parseAgentKeyForm({ ...good, ...change });
      return read.ok ? {} : read.errors;
    };
    expect(errorsOf({ name: "  " })).toEqual({ name: "required" });
    expect(errorsOf({ name: "x".repeat(81) })).toEqual({ name: "tooLong" });
    expect(errorsOf({ name: "a\nb" })).toEqual({ name: "invalidCharacters" });
    for (const scope of ["", "admin", "toString"]) {
      expect(errorsOf({ scope })).toEqual({ scope: "notAnOption" });
    }
    for (const expiresInDays of ["", "0", "366", "1e2", "-7", "never"]) {
      expect(errorsOf({ expiresInDays })).toEqual({ expiresInDays: "notAnOption" });
    }
    expect(errorsOf({ name: "", scope: "", expiresInDays: "" })).toEqual({
      name: "required",
      scope: "notAnOption",
      expiresInDays: "notAnOption",
    });
  });
});

it("the address of the door is that of the installation", () => {
  expect(agentDoorUrl("https://bi.ejemplo.test")).toBe("https://bi.ejemplo.test/api/mcp");
  expect(agentDoorUrl("https://bi.ejemplo.test/")).toBe("https://bi.ejemplo.test/api/mcp");
});
