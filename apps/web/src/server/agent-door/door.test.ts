/**
 * La puerta de los agentes (F2b tarea 3, ADR 0262) con el cliente de referencia del protocolo
 * (`@modelcontextprotocol/client`), la base de verdad y la ruta de verdad. Las herramientas y los
 * datos son inventados.
 */

import { createHash, createHmac } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import { type Actor, createLogger, OWNER_ROLE } from "@mixto/core";
import { agentGrant, type Database, saveAgentSettings, session, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createWidgetRegistry } from "@mixto/widgets";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentKey, revokeAgentGrant } from "../auth/agent-grants";
import { createSecurityLog } from "../auth/security-log";
import { addMember, insertUser, insertWorkspace, openSession } from "../test-helpers";
import { AGENT_DOOR_MAX_BODY_BYTES, type AgentDoorDeps, handleAgentDoor } from "./door";
import { buildToolRegistry } from "./registry";
import { fakeTools, writtenNotes } from "./testing/tools";
import { queryDeps } from "./testing/world";

const ORIGIN = "http://mixto.test";
const URL_OF_DOOR = `${ORIGIN}/api/mcp`;

/** Las dos épocas del protocolo que habla el cliente de referencia. */
const ERAS = [
  { era: "modern", mode: { pin: "2026-07-28" } },
  { era: "legacy", mode: "legacy" },
] as const;

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let viewer: Actor;
let lines: string[];
let deps: AgentDoorDeps;
const open: Client[] = [];

async function keyFor(
  actor: Actor,
  scope: "structure" | "data" | "drafts" = "drafts",
): Promise<{ key: string; grantId: string }> {
  const sessionToken = await openSession(db, actor.userId);
  const [row] = await db
    .update(session)
    .set({ identifiedAt: sql`now()` })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  const { key, grant } = await createAgentKey(db, actor, {
    workspaceId,
    session: { sessionId: row.id, sessionToken },
    name: "Asistente del huerto",
    scope,
  });
  return { key, grantId: grant.id };
}

/** El cliente de referencia, con la puerta atendiendo sus peticiones sin abrir un puerto. */
async function connect(key: string, mode: (typeof ERAS)[number]["mode"] = ERAS[0].mode) {
  const client = new Client(
    { name: "reference-client", version: "1" },
    { versionNegotiation: { mode } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(URL_OF_DOOR), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      return request.method === "POST"
        ? handleAgentDoor(request, deps)
        : new Response(null, { status: 405 });
    },
  });
  await client.connect(transport);
  open.push(client);
  return client;
}

const post = (headers: Record<string, string>, body: unknown, url = URL_OF_DOOR) =>
  handleAgentDoor(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    deps,
  );

const callOf = (name: string, args: object = {}, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/** La respuesta que trae el texto de un resultado de herramienta. */
function replyOf(result: { content?: unknown }): {
  ok: boolean;
  data?: unknown;
  error?: { code: string; reason: string; retryAfterSeconds?: number; suggestions?: string[] };
} {
  const [first] = result.content as { type: string; text: string }[];
  return JSON.parse(first?.text ?? "");
}

/** El interruptor del espacio de prueba. Nace apagado: cada prueba que lo necesita lo enciende. */
const turnAgents = (enabled: boolean, callsPerDay: number | null = null) =>
  saveAgentSettings(db, {
    workspaceId,
    userId: owner.userId,
    settings: { enabled, callsPerDay, retentionDays: null },
  });

beforeEach(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await insertWorkspace(db, "huerto", "XTS");
  const ana = await insertUser(db, "ana@ejemplo.test");
  const beto = await insertUser(db, "beto@ejemplo.test");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  viewer = await addMember(db, workspaceId, beto.id, "viewer");
  await turnAgents(true);
  lines = [];
  writtenNotes.length = 0;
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
    appOrigin: ORIGIN,
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
});

afterEach(async () => {
  for (const client of open.splice(0)) await client.close();
  await t.drop();
});

describe.each(ERAS)("el cliente de referencia, época $era", ({ era, mode }) => {
  it("lista las herramientas y llama a una", async () => {
    const { key } = await keyFor(owner);
    const client = await connect(key, mode);
    expect(client.getProtocolEra()).toBe(era);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["describe_space", "write_note"]);
    expect(tools[0]).toMatchObject({
      title: "Ver el espacio",
      inputSchema: { type: "object", additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    });
    expect(tools[1]?.annotations?.readOnlyHint).toBe(false);

    // El cliente valida la respuesta contra el esquema que se le publicó.
    const result = await client.callTool({ name: "describe_space", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(replyOf(result));
    expect(replyOf(result)).toMatchObject({ ok: true, data: { name: "huerto" } });
  });

  it("una llave revocada deja de servir en la llamada siguiente", async () => {
    const { key, grantId } = await keyFor(owner);
    const client = await connect(key, mode);
    await client.callTool({ name: "describe_space", arguments: {} });

    await revokeAgentGrant(db, owner, { workspaceId, grantId });

    await expect(client.callTool({ name: "describe_space", arguments: {} })).rejects.toThrow();
    await expect(client.listTools({}, { cacheMode: "refresh" })).rejects.toThrow();
    expect((await post({ authorization: `Bearer ${key}` }, callOf("describe_space"))).status).toBe(
      401,
    );
  });
});

describe("lo que la persona puede y lo que entregó", () => {
  it("lista solo lo que el ámbito y los permisos de la persona alcanzan", async () => {
    const names = async (key: string) =>
      (await (await connect(key)).listTools()).tools.map((tool) => tool.name);
    expect(await names((await keyFor(owner, "structure")).key)).toEqual(["describe_space"]);
    // Quien solo mira no recibe la que escribe, aunque su llave alcance borradores.
    expect(await names((await keyFor(viewer, "drafts")).key)).toEqual(["describe_space"]);
  });

  it("llamar a una que no se ofreció no la ejecuta", async () => {
    const attempts = [
      { actor: owner, scope: "data", reason: "missing_scope" },
      { actor: viewer, scope: "drafts", reason: "missing_permission" },
    ] as const;
    for (const { actor, scope, reason } of attempts) {
      const client = await connect((await keyFor(actor, scope)).key);
      const result = await client.callTool({ name: "write_note", arguments: { text: "regar" } });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(replyOf(result).error).toMatchObject({ code: "forbidden", reason });
      // Y queda en el registro de seguridad, con quién, qué y por qué.
      expect(lines.map((line) => JSON.parse(line))).toContainEqual(
        expect.objectContaining({
          msg: "authz.denied",
          via: "agent",
          userId: actor.userId,
          action: "write_note",
          reason,
        }),
      );
    }
    expect(writtenNotes).toEqual([]);
  });

  it("un nombre que no existe se responde con los parecidos que la persona ve", async () => {
    const client = await connect((await keyFor(viewer)).key);
    const result = await client.callTool({ name: "describe_spaces", arguments: {} });
    expect(replyOf(result).error).toMatchObject({
      code: "not_found",
      suggestions: ["describe_space"],
    });
  });

  it("el título va en el idioma de la persona", async () => {
    await db.update(user).set({ locale: "en" }).where(eq(user.id, owner.userId));
    const client = await connect((await keyFor(owner)).key);
    const { tools } = await client.listTools();
    expect(tools[0]?.title).toBe("Describe the workspace");
  });
});

describe("quién entra", () => {
  const unauthorized = async (response: Response) => ({
    status: response.status,
    challenge: response.headers.get("www-authenticate"),
    body: await response.json(),
  });

  it("sin llave, mal escrita, desconocida, vencida o revocada: la misma respuesta", async () => {
    const revoked = await keyFor(owner);
    await revokeAgentGrant(db, owner, { workspaceId, grantId: revoked.grantId });
    const expired = await keyFor(owner);
    await db
      .update(agentGrant)
      .set({
        createdAt: sql`now() - interval '2 days'`,
        expiresAt: sql`now() - interval '1 day'`,
      })
      .where(eq(agentGrant.id, expired.grantId));
    const good = await keyFor(owner);
    const unknown = `${good.key.slice(0, -4)}${good.key.endsWith("AAAA") ? "BBBB" : "AAAA"}`;

    const answers = [];
    for (const headers of [
      {},
      { authorization: "Bearer " },
      { authorization: `Basic ${good.key}` },
      { authorization: "Bearer mixto_key_corta" },
      { authorization: `Bearer ${unknown}` },
      { authorization: `Bearer ${expired.key}` },
      { authorization: `Bearer ${revoked.key}` },
    ] as Record<string, string>[]) {
      answers.push(await unauthorized(await post(headers, callOf("describe_space"))));
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 401, challenge: 'Bearer realm="mixto"' });
  });

  it("la sesión del navegador y una llave en la dirección no abren la puerta", async () => {
    const { key } = await keyFor(owner);
    const token = await openSession(db, owner.userId);
    const cookie = { cookie: `better-auth.session_token=${token}; mixto-session=${token}` };
    expect((await post(cookie, callOf("describe_space"))).status).toBe(401);
    const inUrl = `${URL_OF_DOOR}?key=${key}&access_token=${key}`;
    expect((await post({}, callOf("describe_space"), inUrl)).status).toBe(401);
  });

  it("una página de otro sitio no entra, aunque traiga una llave que vale", async () => {
    const { key } = await keyFor(owner);
    const headers = { authorization: `Bearer ${key}`, origin: "https://otro.example" };
    expect((await post(headers, callOf("write_note", { text: "x" }))).status).toBe(403);
    expect(writtenNotes).toEqual([]);
  });
});

describe("límites", () => {
  it("las llamadas por minuto de una herramienta se cuentan por llave", async () => {
    const client = await connect((await keyFor(owner)).key);
    const write = () => client.callTool({ name: "write_note", arguments: { text: "podar" } });
    expect((await write()).isError).toBeFalsy();
    expect((await write()).isError).toBeFalsy();
    const third = replyOf(await write());
    expect(third.error).toMatchObject({ code: "rate_limited", reason: "too_many_calls" });
    expect(third.error?.retryAfterSeconds).toBeGreaterThan(0);
    expect(writtenNotes).toHaveLength(2);
    // Otra llave tiene su propia cuenta.
    const other = await connect((await keyFor(owner)).key);
    const result = await other.callTool({ name: "write_note", arguments: { text: "podar" } });
    expect(result.isError).toBeFalsy();
  });

  const statusOf = (key: string) =>
    post({ authorization: `Bearer ${key}` }, callOf("describe_space")).then(
      (response) => response.status,
    );

  it("con la dirección frenada, una llave que vale entra", async () => {
    const { key } = await keyFor(owner);
    deps = { ...deps, addressOf: () => "203.0.113.7", trackAddress: true };
    for (let i = 0; i < 100; i += 1) expect(await statusOf("mixto_key_no")).toBe(401);
    const blocked = await post({ authorization: "Bearer mixto_key_no" }, callOf("describe_space"));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await statusOf(key)).toBe(200);
    // Y otra dirección no hereda el freno.
    deps = { ...deps, addressOf: () => "203.0.113.8" };
    expect(await statusOf("mixto_key_no")).toBe(401);
  });

  it("muchas peticiones buenas a la vez desde una dirección no se rechazan", async () => {
    const { key } = await keyFor(owner);
    deps = { ...deps, addressOf: () => "203.0.113.9", trackAddress: true };
    const listing = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const statuses = await Promise.all(
      Array.from({ length: 150 }, () =>
        post({ authorization: `Bearer ${key}` }, listing).then((response) => response.status),
      ),
    );
    expect(new Set(statuses)).toEqual(new Set([200]));
  });

  it("no se abren conexiones que se queden esperando avisos", async () => {
    const { key } = await keyFor(owner);
    const headers = {
      authorization: `Bearer ${key}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "subscriptions/listen",
    };
    const response = await post(headers, {
      jsonrpc: "2.0",
      id: 1,
      method: "subscriptions/listen",
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "reference-client", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    // Aceptada, sería un flujo abierto que empieza por `notifications/subscriptions/acknowledged`.
    const reader = response.body?.getReader();
    const first = new TextDecoder().decode((await reader?.read())?.value);
    await reader?.cancel();
    expect(first).toContain('"error"');
  });

  it("un lote no se acepta y no ejecuta nada", async () => {
    const { key } = await keyFor(owner);
    const response = await post({ authorization: `Bearer ${key}` }, [
      callOf("write_note", { text: "a" }, 1),
      callOf("write_note", { text: "b" }, 2),
    ]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32600 } });
    expect(writtenNotes).toEqual([]);
  });

  it("un cuerpo que pasa del tope o que no es JSON se rechaza", async () => {
    const { key } = await keyFor(owner);
    const headers = { authorization: `Bearer ${key}` };
    const big = " ".repeat(AGENT_DOOR_MAX_BODY_BYTES + 1);
    expect((await post(headers, big)).status).toBe(413);
    expect((await post(headers, "{no")).status).toBe(400);
  });
});

describe("lo que queda escrito", () => {
  it("cada llamada queda anotada, sin la llave ni lo que se mandó", async () => {
    const { key } = await keyFor(owner);
    const client = await connect(key);
    await client.callTool({ name: "write_note", arguments: { text: "secreto-de-la-nota" } });
    await post({ authorization: `Bearer ${key.slice(0, -1)}` }, callOf("describe_space"));

    const written = lines.join("\n");
    expect(written).toContain("agent.tool_call_started");
    expect(written).toContain("agent.tool_call_finished");
    expect(written).toContain("auth.agent_key_rejected");
    expect(written).not.toContain(key.slice(10, 30));
    expect(written).not.toContain("secreto-de-la-nota");
  });

  it("la huella de la entrada va con una llave derivada del secreto de la instalación", async () => {
    const client = await connect((await keyFor(owner)).key);
    await client.callTool({ name: "describe_space", arguments: {} });
    const key = createHash("sha256")
      .update(`mixto/agent-input/v1:${deps.fingerprintSecret}`)
      .digest();
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        msg: "agent.tool_call_started",
        inputFingerprint: createHmac("sha256", key).update("{}").digest("hex"),
      }),
    );
  });

  it("una falla de la app no viaja con su mensaje", async () => {
    const registry = buildToolRegistry(fakeTools);
    deps = {
      ...deps,
      registry: {
        ...registry,
        offered: () => {
          throw new Error("la tabla interna se llama agent_grant");
        },
      },
    };
    const client = await connect((await keyFor(owner)).key);
    const failure = await client.listTools().then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toContain("Internal error");
    expect(failure).not.toContain("agent_grant");
    expect(lines.join("\n")).toContain("agent.door_failed");
  });
});
