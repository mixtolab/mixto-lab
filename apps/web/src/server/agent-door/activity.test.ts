/**
 * El interruptor, el tope diario y la actividad de la puerta de los agentes (F2b tarea 12,
 * ADR 0281), con la base y la ruta de verdad. Las herramientas y los datos son inventados.
 */

import { createConnectorRegistry } from "@mixto/connectors";
import { type Actor, createLogger, OWNER_ROLE } from "@mixto/core";
import {
  agentCall,
  agentCallLimited,
  agentCallWindow,
  type Database,
  getAgentSettings,
  saveAgentSettings,
  session,
  summarizeLimitedCalls,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { defineTool } from "@mixto/tools";
import { createWidgetRegistry } from "@mixto/widgets";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAgentKey } from "../auth/agent-grants";
import { createSecurityLog, requestInfoFrom } from "../auth/security-log";
import { addMember, insertUser, insertWorkspace, openSession } from "../test-helpers";
import { type AgentDoorDeps, handleAgentDoor } from "./door";
import { createAgentToolHost } from "./host";
import { buildToolRegistry, type InstalledTool } from "./registry";
import type { AgentToolServices } from "./services";
import { fakeTools } from "./testing/tools";
import { queryDeps } from "./testing/world";

const URL_OF_DOOR = "http://mixto.test/api/mcp";

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let lines: string[];
let deps: AgentDoorDeps;
let key: string;
let grantId: string;

const turn = (enabled: boolean, callsPerDay: number | null = null) =>
  saveAgentSettings(db, {
    workspaceId,
    userId: owner.userId,
    settings: { enabled, callsPerDay, retentionDays: null },
  });

async function newKey(): Promise<{ key: string; grantId: string }> {
  const sessionToken = await openSession(db, owner.userId);
  const [row] = await db
    .update(session)
    .set({ identifiedAt: sql`now()` })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  const created = await createAgentKey(db, owner, {
    workspaceId,
    session: { sessionId: row.id, sessionToken },
    name: "Asistente del huerto",
    scope: "drafts",
  });
  return { key: created.key, grantId: created.grant.id };
}

/**
 * La respuesta se lee entera antes de seguir: el servidor termina de anotar la llamada cuando
 * cierra el flujo, no cuando entrega las cabeceras.
 */
const post = async (body: unknown, token: string = key): Promise<Response> => {
  const response = await send(body, token);
  return new Response(await response.text(), response);
};

const send = (body: unknown, token: string) =>
  handleAgentDoor(
    new Request(URL_OF_DOOR, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    }),
    deps,
  );

const call = (name: string, args: object = {}) =>
  post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

/** El texto de respuesta de una herramienta, que es todo lo que recibe el agente. */
async function replyOf(response: Response): Promise<{
  ok: boolean;
  error?: { code: string; reason: string; retryAfterSeconds?: number };
}> {
  const raw = await response.text();
  // La respuesta puede llegar como evento (`data: {...}`) o como JSON suelto.
  const data = raw.split("\n").find((line) => line.startsWith("data:"));
  const body = JSON.parse(data ? data.slice(5) : raw) as {
    result?: { content: { text: string }[] };
  };
  return JSON.parse(body.result?.content[0]?.text ?? "{}");
}

beforeEach(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await insertWorkspace(db, "huerto", "XTS");
  const ana = await insertUser(db, "ana@ejemplo.test");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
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
  ({ key, grantId } = await newKey());
});

afterEach(async () => {
  await t.drop();
});

describe("el interruptor", () => {
  it("nace apagado: una llave que vale no entra y no deja ninguna nota", async () => {
    expect(await getAgentSettings(db, workspaceId)).toEqual({
      enabled: false,
      callsPerDay: null,
      retentionDays: null,
    });
    const response = await call("describe_space");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "forbidden", details: { reason: "agents_off" } },
    });
    expect(await db.select().from(agentCall)).toEqual([]);
  });

  it("cada intento con la puerta apagada se cuenta por autorización y minuto, sin una fila por intento", async () => {
    for (let i = 0; i < 4; i += 1) await call("describe_space");
    expect(await db.select().from(agentCall)).toEqual([]);
    const counted = await db.select().from(agentCallLimited);
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({
      subjectId: grantId,
      reason: "agents_off",
      tool: "",
      calls: 4,
    });
    expect(
      (await summarizeLimitedCalls(db, workspaceId)).map((row) => [row.reason, row.calls]),
    ).toEqual([["agents_off", 4]]);
  });

  it("la llamada que ya entró y encuentra la puerta apagada se cuenta igual", async () => {
    await turn(true);
    const host = createAgentToolHost({
      db,
      logger: deps.logger,
      securityLog: deps.securityLog,
      widgets: deps.widgets,
      connectors: deps.connectors,
      query: deps.query,
      request: requestInfoFrom(new Request(URL_OF_DOOR), () => null),
      key,
      fingerprintSecret: deps.fingerprintSecret,
      signal: new AbortController().signal,
    });
    await expect(host.caller()).resolves.toMatchObject({ grantId });
    await turn(false);
    await expect(host.caller()).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "agents_off" },
    });
    expect(await db.select().from(agentCallLimited)).toMatchObject([
      { reason: "agents_off", calls: 1 },
    ]);
  });

  it("apagado no dice nada a quien trae una llave que no vale", async () => {
    const response = await call("describe_space", {}).then(() =>
      post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, `${key.slice(0, -1)}x`),
    );
    expect(response.status).toBe(401);
  });

  it("apagarlo corta la llamada siguiente, con la misma llave y sin reiniciar nada", async () => {
    await turn(true);
    expect((await replyOf(await call("describe_space"))).ok).toBe(true);
    await turn(false);
    expect((await call("describe_space")).status).toBe(403);
    await turn(true);
    expect((await replyOf(await call("describe_space"))).ok).toBe(true);
  });

  it("apagarlo con una llamada en marcha no entrega su respuesta, y la nota queda", async () => {
    const flip = defineTool<AgentToolServices>()({
      manifest: {
        contract: 1,
        name: "flip_switch",
        title: { es: "Apagar la puerta", en: "Turn the door off" },
        description: "Turns the switch off while it runs. Only for tests.",
        effect: "read_structure",
        permissions: ["page.view"],
        limits: {
          timeoutMs: 10_000,
          perMinute: 60,
          maxInputBytes: 10_000,
          maxReplyBytes: 10_000,
          maxItems: null,
        },
        list: null,
      },
      input: z.strictObject({}),
      output: z.strictObject({ secret: z.string() }),
      async run() {
        await turn(false);
        return { output: { secret: "cifra-que-no-debe-salir" } };
      },
    });
    const tools: InstalledTool[] = [...fakeTools, { folder: "flip_switch", definition: flip }];
    deps = { ...deps, registry: buildToolRegistry(tools) };
    await turn(true);
    const response = await call("flip_switch");
    const text = await response.text();
    expect(text).not.toContain("cifra-que-no-debe-salir");
    // El agente se entera del motivo, y no de una falla interna que reintentar.
    expect((await replyOf(new Response(text))).error).toMatchObject({
      code: "forbidden",
      reason: "agents_off",
    });
    const [row] = await db.select().from(agentCall);
    expect(row).toMatchObject({
      tool: "flip_switch",
      outcome: "withheld",
      reason: "agents_off",
      uncertain: false,
    });
    // La nota sí quedó escrita: el registro técnico no lo cuenta como una falla de anotar.
    expect(lines.join("\n")).not.toContain("tool.not_recorded");
  });
});

describe("la actividad", () => {
  beforeEach(() => turn(true));

  it("cada llamada queda con quién, qué y cómo terminó, sin lo que se mandó", async () => {
    await call("write_note", { text: "texto-secreto-de-la-nota" });
    await call("describe_space");
    await call("herramienta_que_no_existe");
    const rows = await db.select().from(agentCall).orderBy(agentCall.startedAt, agentCall.id);
    expect(rows.map((row) => [row.tool, row.outcome])).toEqual([
      ["write_note", "ok"],
      ["describe_space", "ok"],
      [null, "rejected"],
    ]);
    expect(rows[0]).toMatchObject({
      workspaceId,
      userId: owner.userId,
      grantId,
      grantName: "Asistente del huerto",
      effect: "write_draft",
    });
    expect(rows[0]?.finishedAt).not.toBeNull();
    expect(rows[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(rows)).not.toContain("texto-secreto-de-la-nota");
    expect(JSON.stringify(rows)).not.toContain(key.slice(10, 30));
  });

  it("una llamada que se cortó sin terminar se ve sin resultado", async () => {
    await call("describe_space");
    await db.execute(
      sql`update agent_call set outcome = null, finished_at = null, duration_ms = null`,
    );
    const [row] = await db.select().from(agentCall);
    expect(row?.outcome).toBeNull();
  });

  it("la nota sobrevive a la autorización: el nombre queda copiado", async () => {
    await call("describe_space");
    await db.execute(sql`delete from agent_grant`);
    const [row] = await db.select().from(agentCall);
    expect(row).toMatchObject({ grantId, grantName: "Asistente del huerto" });
  });

  it("lo frenado por minuto se suma en una cuenta, no en una fila por llamada", async () => {
    for (let i = 0; i < 12; i += 1) await call("write_note", { text: "podar" });
    const calls = await db.select().from(agentCall);
    expect(calls.filter((row) => row.outcome === "ok")).toHaveLength(2);
    expect(calls).toHaveLength(2);
    const counted = await db.select().from(agentCallLimited);
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({
      subjectId: grantId,
      tool: "write_note",
      reason: "per_minute",
      calls: 10,
    });
  });
});

describe("el tope diario", () => {
  it("frena la llamada que pasa del tope, con cuánto esperar, y no la anota como hecha", async () => {
    await turn(true, 3);
    for (let i = 0; i < 3; i += 1)
      expect((await replyOf(await call("describe_space"))).ok).toBe(true);
    const fourth = await replyOf(await call("describe_space"));
    expect(fourth.error).toMatchObject({ code: "rate_limited", reason: "too_many_calls" });
    expect(fourth.error?.retryAfterSeconds).toBeGreaterThan(23 * 3600);
    expect(await db.select().from(agentCall)).toHaveLength(3);
    expect(await db.select().from(agentCallLimited)).toMatchObject([
      { reason: "per_day", tool: "describe_space", calls: 1 },
    ]);
  });

  it("dos llamadas a la vez no pasan del tope", async () => {
    await turn(true, 5);
    const answers = await Promise.all(
      Array.from({ length: 15 }, () => call("describe_space").then(replyOf)),
    );
    expect(answers.filter((answer) => answer.ok)).toHaveLength(5);
    expect(await db.select().from(agentCall)).toHaveLength(5);
  });

  it("cada autorización tiene su cuenta, y la ventana se vuelve a abrir a las 24 horas", async () => {
    await turn(true, 1);
    const other = await newKey();
    expect((await replyOf(await call("describe_space"))).ok).toBe(true);
    expect((await replyOf(await call("describe_space"))).ok).toBe(false);
    expect(
      (
        await replyOf(
          await call("describe_space", {}).then(() =>
            post(
              {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "describe_space", arguments: {} },
              },
              other.key,
            ),
          ),
        )
      ).ok,
    ).toBe(true);
    await db
      .update(agentCallWindow)
      .set({ startedAt: sql`now() - interval '25 hours'` })
      .where(eq(agentCallWindow.subjectId, grantId));
    expect((await replyOf(await call("describe_space"))).ok).toBe(true);
  });

  it("subir el tope deja pasar a la autorización que ya lo había alcanzado", async () => {
    await turn(true, 1);
    await call("describe_space");
    expect((await replyOf(await call("describe_space"))).ok).toBe(false);
    await turn(true, 2);
    expect((await replyOf(await call("describe_space"))).ok).toBe(true);
  });
});

describe("una falla de la base antes del protocolo", () => {
  it("sale como 500 con la forma de las demás respuestas, anotada y sin el mensaje", async () => {
    deps = {
      ...deps,
      logger: deps.logger.child({ requestId: "peticion-881" }),
      db: new Proxy(db, {
        get(target, prop) {
          if (prop === "select") throw new Error("la tabla agent_grant no responde");
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };
    const response = await call("describe_space");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal", message: "Internal error" },
    });
    const written = lines.join("\n");
    expect(written).toContain("agent.door_failed");
    expect(written).toContain("peticion-881");
  });
});
