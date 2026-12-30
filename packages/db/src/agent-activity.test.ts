import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  countLimitedAgentCall,
  getAgentSettings,
  listAgentCallGrants,
  listAgentCalls,
  pruneAgentActivity,
  recordAgentCallEnd,
  recordAgentCallStart,
  saveAgentSettings,
  summarizeAgentUse,
  summarizeLimitedCalls,
  takeDailyCall,
} from "./agent-activity";
import type { Database } from "./client";
import { agentCall, agentCallLimited, agentCallWindow, user, workspace } from "./schema";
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

async function newWorkspace(): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug: `w-${id}`,
    name: "Espacio de prueba",
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

async function newUser(): Promise<string> {
  const id = uuidv7();
  await db.insert(user).values({ id, email: `${id}@ejemplo.test`, name: "Ana" });
  return id;
}

const FINGERPRINT = "a".repeat(64);

async function note(workspaceId: string, userId: string, tool: string | null = "list_pages") {
  const id = uuidv7();
  await recordAgentCallStart(db, {
    id,
    workspaceId,
    userId,
    grantId: null,
    tool,
    effect: "read_structure",
    inputFingerprint: FINGERPRINT,
  });
  return id;
}

const END = {
  outcome: "ok",
  reason: null,
  durationMs: 12,
  replyBytes: 100,
  rows: 0,
  cut: false,
  uncertain: false,
  sources: [{ kind: "dataset", id: "ventas" }],
} as const;

describe("el interruptor y el tope", () => {
  it("un espacio sin fila está apagado, con el valor de fábrica", async () => {
    expect(await getAgentSettings(db, await newWorkspace())).toEqual({
      enabled: false,
      callsPerDay: null,
      retentionDays: null,
    });
  });

  it("guardar devuelve cómo estaba y deja lo nuevo", async () => {
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    const first = await saveAgentSettings(db, {
      workspaceId,
      userId,
      settings: { enabled: true, callsPerDay: 10, retentionDays: null },
    });
    expect(first).toEqual({ enabled: false, callsPerDay: null, retentionDays: null });
    const second = await saveAgentSettings(db, {
      workspaceId,
      userId,
      settings: { enabled: false, callsPerDay: null, retentionDays: null },
    });
    expect(second).toEqual({ enabled: true, callsPerDay: 10, retentionDays: null });
    expect(await getAgentSettings(db, workspaceId)).toEqual({
      enabled: false,
      callsPerDay: null,
      retentionDays: null,
    });
  });

  it("la base no acepta un tope fuera de rango", async () => {
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    for (const callsPerDay of [0, -1, 1_000_001]) {
      await expect(
        saveAgentSettings(db, {
          workspaceId,
          userId,
          settings: { enabled: true, callsPerDay, retentionDays: null },
        }),
      ).rejects.toThrow();
    }
    for (const retentionDays of [0, -1, 3651]) {
      await expect(
        saveAgentSettings(db, {
          workspaceId,
          userId,
          settings: { enabled: true, callsPerDay: null, retentionDays },
        }),
      ).rejects.toThrow();
    }
  });
});

describe("la nota de una llamada", () => {
  it("se escribe al empezar y se completa una sola vez", async () => {
    const workspaceId = await newWorkspace();
    const id = await note(workspaceId, await newUser());
    const [started] = await db.select().from(agentCall);
    expect(started?.outcome).toBeNull();
    await recordAgentCallEnd(db, { id, ...END, sources: [...END.sources] });
    await expect(recordAgentCallEnd(db, { id, ...END, sources: [] })).rejects.toThrow();
    const page = await listAgentCalls(db, { workspaceId });
    expect(page.rows[0]).toMatchObject({ id, outcome: "ok", rows: 0, durationMs: 12 });
    expect(page.rows[0]?.sources).toEqual([{ kind: "dataset", id: "ventas" }]);
  });

  it("la base no acepta una huella que no sea una huella", async () => {
    const workspaceId = await newWorkspace();
    await expect(
      recordAgentCallStart(db, {
        id: uuidv7(),
        workspaceId,
        userId: await newUser(),
        grantId: null,
        tool: "x",
        effect: null,
        inputFingerprint: "los datos de la entrada",
      }),
    ).rejects.toThrow();
  });

  it("la lista sigue por cursor sin repetir ni perder filas con la misma hora", async () => {
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) ids.push(await note(workspaceId, userId));
    // All with the same time: only the `id` breaks the tie.
    await db.execute(
      sql`update agent_call set started_at = '2026-01-01T00:00:00Z' where workspace_id = ${workspaceId}`,
    );
    const seen: string[] = [];
    let after: { at: string; id: string } | undefined;
    for (let guard = 0; guard < 5; guard += 1) {
      const page = await listAgentCalls(
        db,
        { workspaceId },
        { limit: 3, ...(after ? { after } : {}) },
      );
      seen.push(...page.rows.map((row) => row.id));
      if (!page.next) break;
      after = page.next;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
  });

  it("filtra por resultado y por llamadas sin terminar, solo del espacio pedido", async () => {
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    const done = await note(workspaceId, userId);
    await recordAgentCallEnd(db, { id: done, ...END, sources: [] });
    await note(workspaceId, userId);
    await note(await newWorkspace(), userId);
    expect((await listAgentCalls(db, { workspaceId })).rows).toHaveLength(2);
    expect((await listAgentCalls(db, { workspaceId, outcome: "ok" })).rows).toHaveLength(1);
    expect((await listAgentCalls(db, { workspaceId, outcome: "unfinished" })).rows).toHaveLength(1);
    expect(await listAgentCallGrants(db, workspaceId)).toEqual([]);
  });
});

describe("what each grant did", () => {
  it("adds up by grant and tool inside the window, and only of that workspace", async () => {
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    const [one, two] = [uuidv7(), uuidv7()];
    const call = async (grantId: string, tool: string, effect: string, ended = {}) => {
      const id = uuidv7();
      await recordAgentCallStart(db, {
        id,
        workspaceId,
        userId,
        grantId,
        tool,
        effect,
        inputFingerprint: FINGERPRINT,
      });
      await recordAgentCallEnd(db, { id, ...END, sources: [], ...ended });
      return id;
    };
    await call(one, "query_dataset", "read_data", { rows: 2_000_000_000 });
    await call(one, "query_dataset", "read_data", { rows: 2_000_000_000 });
    await call(one, "create_page", "write_draft", { outcome: "failed" });
    await call(two, "list_pages", "read_structure");
    const old = await call(two, "list_pages", "read_structure");
    await db.execute(
      sql`update agent_call set started_at = now() - interval '31 days' where id = ${old}`,
    );
    await note(await newWorkspace(), userId);

    const use = await summarizeAgentUse(db, workspaceId, 30);
    const seen = (grantId: string) =>
      use
        .filter((row) => row.grantId === grantId)
        .map((row) => [row.tool, row.effect, row.calls, row.succeeded, row.rows])
        .sort();
    // The rows go past what an integer holds: they are added up without breaking.
    expect(seen(one)).toEqual([
      ["create_page", "write_draft", 1, 0, 0],
      ["query_dataset", "read_data", 2, 2, 4_000_000_000],
    ]);
    expect(seen(two)).toEqual([["list_pages", "read_structure", 1, 1, 0]]);
    expect(use).toHaveLength(3);

    const data = await listAgentCalls(db, { workspaceId, grantId: one, effect: "read_data" });
    expect(data.rows.map((row) => row.tool)).toEqual(["query_dataset", "query_dataset"]);
    // The list goes from the newest to the oldest: the first call is its last row.
    const queried = use.find((row) => row.grantId === one && row.tool === "query_dataset");
    expect(queried?.firstAt).toEqual(data.rows.at(-1)?.startedAt);
  });
});

describe("el tope de 24 horas", () => {
  it("cuenta hasta el tope, dice cuánto esperar y reabre pasada la ventana", async () => {
    const workspaceId = await newWorkspace();
    const subjectId = uuidv7();
    const take = () => takeDailyCall(db, { subjectId, workspaceId, max: 2 });
    expect(await take()).toEqual({ granted: true });
    expect(await take()).toEqual({ granted: true });
    const blocked = await take();
    expect(blocked.granted).toBe(false);
    if (!blocked.granted) expect(blocked.retryAfterSeconds).toBeGreaterThan(86_300);
    await db.update(agentCallWindow).set({ startedAt: sql`now() - interval '25 hours'` });
    expect(await take()).toEqual({ granted: true });
    const [window] = await db.select().from(agentCallWindow);
    expect(window?.calls).toBe(1);
  });

  it("veinte a la vez con tope cinco: pasan cinco", async () => {
    const workspaceId = await newWorkspace();
    const subjectId = uuidv7();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => takeDailyCall(db, { subjectId, workspaceId, max: 5 })),
    );
    expect(results.filter((result) => result.granted)).toHaveLength(5);
  });
});

describe("lo frenado", () => {
  it("se suma por autorización, herramienta, motivo y minuto", async () => {
    const workspaceId = await newWorkspace();
    const subjectId = uuidv7();
    const one = { workspaceId, subjectId, tool: "list_pages", reason: "per_minute" } as const;
    await Promise.all([1, 2, 3].map(() => countLimitedAgentCall(db, one)));
    await countLimitedAgentCall(db, { ...one, tool: null });
    await countLimitedAgentCall(db, { ...one, reason: "per_day" });
    const rows = await db.select().from(agentCallLimited);
    expect(rows).toHaveLength(3);
    const summary = await summarizeLimitedCalls(db, workspaceId);
    expect(summary.map((row) => [row.tool, row.reason, row.calls]).sort()).toEqual([
      ["", "per_minute", 1],
      ["list_pages", "per_day", 1],
      ["list_pages", "per_minute", 3],
    ]);
  });
});

describe("la limpieza", () => {
  it("borra lo anterior al plazo y las ventanas ya cerradas, y deja lo reciente", async () => {
    // The database is shared between tests: the notes of the earlier ones are not this one's.
    await db.delete(agentCall);
    await db.delete(agentCallLimited);
    await db.delete(agentCallWindow);
    const workspaceId = await newWorkspace();
    const userId = await newUser();
    const old = await note(workspaceId, userId);
    const recent = await note(workspaceId, userId);
    await db.execute(
      sql`update agent_call set started_at = now() - interval '100 days' where id = ${old}`,
    );
    await countLimitedAgentCall(db, {
      workspaceId,
      subjectId: uuidv7(),
      tool: "x",
      reason: "per_day",
    });
    await db.execute(
      sql`update agent_call_limited set minute = now() - interval '100 days' where workspace_id = ${workspaceId}`,
    );
    await takeDailyCall(db, { subjectId: uuidv7(), workspaceId, max: 5 });
    await db.execute(
      sql`update agent_call_window set started_at = now() - interval '2 days' where workspace_id = ${workspaceId}`,
    );
    const now = new Date();
    expect(await pruneAgentActivity(db, now)).toBe(1);
    expect((await listAgentCalls(db, { workspaceId })).rows.map((row) => row.id)).toEqual([recent]);
    expect(await db.select().from(agentCallLimited)).toEqual([]);
    expect(await db.select().from(agentCallWindow)).toEqual([]);
  });

  it("cada espacio guarda lo que fijó: uno más corto borra antes, uno más largo conserva", async () => {
    await db.delete(agentCall);
    const userId = await newUser();
    const short = await newWorkspace();
    const long = await newWorkspace();
    const factory = await newWorkspace();
    await saveAgentSettings(db, {
      workspaceId: short,
      userId,
      settings: { enabled: true, callsPerDay: null, retentionDays: 10 },
    });
    await saveAgentSettings(db, {
      workspaceId: long,
      userId,
      settings: { enabled: true, callsPerDay: null, retentionDays: 365 },
    });
    const ids = [await note(short, userId), await note(long, userId), await note(factory, userId)];
    await db.execute(
      sql`update agent_call set started_at = now() - interval '50 days' where id in (${ids[0]}, ${ids[1]}, ${ids[2]})`,
    );
    expect(await pruneAgentActivity(db, new Date())).toBe(1);
    expect((await listAgentCalls(db, { workspaceId: short })).rows).toEqual([]);
    expect((await listAgentCalls(db, { workspaceId: long })).rows).toHaveLength(1);
    // Without a settings row the factory one applies (90 days): 50 days are kept.
    expect((await listAgentCalls(db, { workspaceId: factory })).rows).toHaveLength(1);
  });

  it("las ventanas abiertas se conservan y las cerradas se van (el tope no se reinicia con la limpieza)", async () => {
    await db.delete(agentCallWindow);
    const workspaceId = await newWorkspace();
    const open = uuidv7();
    const closed = uuidv7();
    await takeDailyCall(db, { subjectId: open, workspaceId, max: 5 });
    await takeDailyCall(db, { subjectId: closed, workspaceId, max: 5 });
    await db.execute(
      sql`update agent_call_window set started_at = now() - interval '1 hour' where subject_id = ${open}`,
    );
    await db.execute(
      sql`update agent_call_window set started_at = now() - interval '25 hours' where subject_id = ${closed}`,
    );
    await pruneAgentActivity(db, new Date());
    expect((await db.select().from(agentCallWindow)).map((row) => row.subjectId)).toEqual([open]);
  });

  it("lo frenado reciente se conserva, y lo viejo se va con el plazo de su espacio", async () => {
    await db.delete(agentCallLimited);
    const userId = await newUser();
    const short = await newWorkspace();
    const factory = await newWorkspace();
    await saveAgentSettings(db, {
      workspaceId: short,
      userId,
      settings: { enabled: true, callsPerDay: null, retentionDays: 10 },
    });
    const count = (workspaceId: string, tool: string) =>
      countLimitedAgentCall(db, { workspaceId, subjectId: uuidv7(), tool, reason: "per_day" });
    await count(short, "reciente");
    await count(short, "de-hace-20-dias");
    await count(factory, "de-hace-20-dias-fabrica");
    await count(factory, "de-hace-100-dias");
    await db.execute(
      sql`update agent_call_limited set minute = now() - interval '20 days' where tool in ('de-hace-20-dias', 'de-hace-20-dias-fabrica')`,
    );
    await db.execute(
      sql`update agent_call_limited set minute = now() - interval '100 days' where tool = 'de-hace-100-dias'`,
    );
    await pruneAgentActivity(db, new Date());
    expect((await db.select().from(agentCallLimited)).map((row) => row.tool).sort()).toEqual([
      "de-hace-20-dias-fabrica",
      "reciente",
    ]);
  });
});
