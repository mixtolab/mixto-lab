/**
 * Condición de la tarea 2 de F2b: una llave revocada o vencida se rechaza en la llamada siguiente.
 * Se comprueba con `runTool` de verdad y la base de verdad: la misma llave, dos llamadas seguidas, y
 * entre las dos el cambio. Los datos son inventados.
 */
import { type Actor, createLogger, isAppError, OWNER_ROLE, uuidv7 } from "@mixto/core";
import {
  AGENT_GRANT_SCOPES,
  account,
  agentGrant,
  auditLog,
  type Database,
  type DatabaseExecutor,
  member,
  session,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createToolRegistry,
  defineTool,
  runTool,
  TOOL_SCOPES,
  type ToolCallStart,
  type ToolHost,
  type ToolReply,
} from "@mixto/tools";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { removeMember, setMemberRole } from "../members";
import {
  addMember,
  insertUser,
  insertWorkspace,
  openSession,
  revokeSessions,
} from "../test-helpers";
import { changeOwnPassword, type SessionRef } from "./account";
import {
  AGENT_KEY_DEFAULT_DAYS,
  AGENT_KEY_MAX_ACTIVE,
  AGENT_KEY_MAX_DAYS,
  type CreateAgentKeyInput,
  createAgentKey,
  listOwnAgentGrants,
  listWorkspaceAgentGrants,
  readAgentCaller,
  revokeAgentGrant,
  revokeAllAgentGrants,
} from "./agent-grants";
import { hashPassword } from "./password-hash";
import { completePasswordReset, createResetLinkAsOperator } from "./password-reset";

vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const DAY = 24 * 60 * 60 * 1000;

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let anaSession: Omit<SessionRef, "userId">;
let betoSession: Omit<SessionRef, "userId">;

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

/** Una sesión que se identificó hace `minutes` minutos; nulo es nunca. */
async function sessionOf(
  userId: string,
  minutes: number | null = 0,
): Promise<Omit<SessionRef, "userId">> {
  const sessionToken = await openSession(db, userId);
  const [row] = await db
    .update(session)
    .set({
      identifiedAt: minutes === null ? null : sql`now() - make_interval(mins => ${minutes})`,
    })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  return { sessionId: row.id, sessionToken };
}

const keyFor = (actor: Actor, change: Partial<CreateAgentKeyInput> = {}) =>
  createAgentKey(db, actor, {
    workspaceId,
    session: actor.userId === ana.userId ? anaSession : betoSession,
    name: "Asistente del huerto",
    scope: "drafts",
    ...change,
  });

const statusOf = async (key: string) => {
  try {
    await readAgentCaller(db, key);
    return "ok";
  } catch (e) {
    return isAppError(e) ? e.code : e;
  }
};

const actions = async () =>
  (await db.select().from(auditLog)).map((row) => row.action).filter((a) => a.startsWith("agent"));

/** Espera a que alguien quede esperando un candado en esta base. */
const someoneWaits = () =>
  vi.waitFor(
    async () => {
      const r = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`);
      expect(r.rows[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 20_000, interval: 20 },
  );

/** Una transacción que ya escribió y todavía no confirma. */
async function halfDone(
  write: (tx: DatabaseExecutor) => Promise<unknown>,
): Promise<{ commit: () => Promise<void> }> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let written = () => {};
  const isWritten = new Promise<void>((resolve) => {
    written = resolve;
  });
  const running = db.transaction(async (tx) => {
    await write(tx);
    written();
    await released;
  });
  await Promise.race([isWritten, running]);
  return {
    async commit() {
      release();
      await running;
    },
  };
}

/** Una llave de Beto a medio crear: los candados y la escritura de `createAgentKey`. */
const halfCreated = () =>
  halfDone(async (tx) => {
    await tx.select().from(member).where(eq(member.userId, beto.userId)).for("update");
    await tx.insert(agentGrant).values({
      workspaceId,
      userId: beto.userId,
      name: "A medio crear",
      scope: "data",
      secretHash: "0".repeat(64),
      secretEnding: "abcd",
      expiresAt: sql`now() + interval '1 day'`,
    });
  });

beforeEach(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await insertWorkspace(db, "huerto", "XTS");
  ana = await addMember(db, workspaceId, (await insertUser(db, "ana@ejemplo.test")).id, OWNER_ROLE);
  beto = await addMember(db, workspaceId, (await insertUser(db, "beto@ejemplo.test")).id, "editor");
  anaSession = await sessionOf(ana.userId);
  betoSession = await sessionOf(beto.userId);
});

afterEach(async () => {
  await t?.drop();
});

// ── La condición de la tarea ───────────────────────────────────────────────────────────

const whoami = defineTool<null>()({
  manifest: {
    contract: 1,
    name: "draft_whoami",
    title: { es: "Decir quién llama", en: "Say who calls" },
    description: "Says for whom this agent acts. It only exists in this test.",
    effect: "write_draft",
    permissions: ["page.edit"],
    limits: {
      timeoutMs: 20_000,
      perMinute: 60,
      maxInputBytes: 1_000,
      maxReplyBytes: 10_000,
      maxItems: null,
    },
    list: null,
  },
  input: z.strictObject({}),
  output: z.strictObject({ userId: z.string() }),
  run: async (_input, { actor }) => ({ output: { userId: actor.userId } }),
});

/** Un agente conectado con esta llave. Cada `call` es una llamada nueva. */
function agentWith(key: string) {
  const registry = createToolRegistry<null>();
  registry.register(whoami);
  const started: ToolCallStart[] = [];
  const host: ToolHost<null> = {
    caller: () => readAgentCaller(db, key),
    services: null,
    journal: {
      limited: async () => {},
      start: async (call) => {
        started.push(call);
      },
      finish: async () => {},
    },
    takeTurn: async () => ({ granted: true }),
    fingerprint: () => "x",
    signal: new AbortController().signal,
    logger: createLogger({ sink: () => {} }),
  };
  return {
    started,
    async call(): Promise<ToolReply> {
      return (await runTool(registry, { name: "draft_whoami", input: {} }, host)).reply;
    },
  };
}

const codeOf = (reply: ToolReply) => (reply.ok ? "ok" : reply.error.code);

describe("una llave que deja de valer se rechaza en la llamada siguiente", () => {
  const changes: Record<string, { change: (grantId: string) => Promise<unknown>; code: string }> = {
    "la revoca su dueña": {
      change: (grantId) => revokeAgentGrant(db, beto, { workspaceId, grantId }),
      code: "unauthenticated",
    },
    "la revoca quien configura el agente": {
      change: (grantId) => revokeAgentGrant(db, ana, { workspaceId, grantId }),
      code: "unauthenticated",
    },
    "se revocan todas las del espacio": {
      change: () => revokeAllAgentGrants(db, ana, workspaceId),
      code: "unauthenticated",
    },
    vence: {
      change: (grantId) =>
        db
          .update(agentGrant)
          .set({
            createdAt: sql`clock_timestamp() - interval '2 days'`,
            expiresAt: sql`clock_timestamp()`,
          })
          .where(eq(agentGrant.id, grantId)),
      code: "unauthenticated",
    },
    "quitan a la persona del espacio": {
      change: () => removeMember(db, ana, { workspaceId, userId: beto.userId }, revokeSessions),
      code: "unauthenticated",
    },
    "se borra el espacio": {
      change: () =>
        db.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, workspaceId)),
      code: "unauthenticated",
    },
    "le quitan a la persona el permiso que la herramienta pide": {
      change: () => setMemberRole(db, ana, { workspaceId, userId: beto.userId, role: "viewer" }),
      code: "forbidden",
    },
  };

  for (const [when, { change, code }] of Object.entries(changes)) {
    it(when, async () => {
      const { key, grant } = await keyFor(beto);
      const agent = agentWith(key);
      const first = await agent.call();
      expect(first).toMatchObject({ ok: true, data: { userId: beto.userId } });
      expect(agent.started.map((c) => c.grantId)).toEqual([grant.id]);

      await change(grant.id);

      expect(codeOf(await agent.call())).toBe(code);
      expect(codeOf(await agent.call())).toBe(code);
    });
  }

  it("el ámbito recorta aunque la persona tenga el permiso", async () => {
    const { key } = await keyFor(ana, { scope: "data" });
    expect(codeOf(await agentWith(key).call())).toBe("forbidden");
  });

  it("volver a entrar al espacio no revive las llaves de antes", async () => {
    const { key } = await keyFor(beto);
    await removeMember(db, ana, { workspaceId, userId: beto.userId }, revokeSessions);
    await addMember(db, workspaceId, beto.userId, "editor");
    expect(await statusOf(key)).toBe("unauthenticated");
    expect(await db.select().from(agentGrant)).toEqual([]);
  });

  it("mientras se revoca hay llamadas corriendo: las que empiezan después no pasan", async () => {
    const ways = [
      (grantId: string) => revokeAgentGrant(db, beto, { workspaceId, grantId }),
      (grantId: string) => revokeAgentGrant(db, ana, { workspaceId, grantId }),
      () => revokeAllAgentGrants(db, ana, workspaceId),
    ];
    for (const revoke of [...ways, ...ways, ...ways]) {
      const { key, grant } = await keyFor(beto);
      const calls = () => Array.from({ length: 12 }, () => statusOf(key));
      const before = calls();
      const revoking = revoke(grant.id);
      const during = calls();
      await revoking;
      expect(new Set(await Promise.all(calls()))).toEqual(new Set(["unauthenticated"]));
      // Las que corrían a la vez pasan o se rechazan: nunca otro error.
      for (const status of await Promise.all([...before, ...during])) {
        expect(["ok", "unauthenticated"]).toContain(status);
      }
    }
  }, 60_000);

  it("la llamada que espera a una revocación a medio escribir tampoco pasa", async () => {
    const { key } = await keyFor(beto);
    const half = await halfDone((tx) =>
      tx.update(agentGrant).set({ revokedAt: sql`clock_timestamp()` }),
    );
    const call = statusOf(key);
    try {
      await someoneWaits();
    } finally {
      await half.commit();
    }
    expect(await call).toBe("unauthenticated");
  });

  it("revocar una no toca las demás", async () => {
    const first = await keyFor(beto);
    const second = await keyFor(beto);
    await revokeAgentGrant(db, beto, { workspaceId, grantId: first.grant.id });
    expect([await statusOf(first.key), await statusOf(second.key)]).toEqual([
      "unauthenticated",
      "ok",
    ]);
  });
});

// ── Leer quién llama ───────────────────────────────────────────────────────────────────

describe("leer quién llama", () => {
  it("da a la persona con los permisos que tiene hoy, el ámbito y la llave", async () => {
    const { key, grant } = await keyFor(beto, { scope: "structure" });
    expect(await readAgentCaller(db, key)).toEqual({
      actor: beto,
      scope: "structure",
      grantId: grant.id,
    });
    await setMemberRole(db, ana, { workspaceId, userId: beto.userId, role: "viewer" });
    const { actor } = await readAgentCaller(db, key);
    expect(actor.permissions).not.toContain("page.edit");
  });

  it("todo lo que no vale recibe el mismo error", async () => {
    const { key, grant } = await keyFor(beto);
    await revokeAgentGrant(db, beto, { workspaceId, grantId: grant.id });
    const [row] = await db.select().from(agentGrant);
    const wrong = [
      key,
      `mixto_key_${"A".repeat(43)}`,
      key.slice(0, -1),
      `${key}A`,
      ` ${key}`,
      `${key}\n`,
      row?.secretHash,
      "",
      null,
      undefined,
      "x".repeat(1_000_000),
    ];
    const errors = await Promise.all(
      wrong.map((value) => readAgentCaller(db, value).catch((e: unknown) => e)),
    );
    const seen = errors.map((e) => (isAppError(e) ? [e.code, e.message, e.details] : e));
    expect(new Set(seen.map((e) => JSON.stringify(e)))).toEqual(
      new Set([JSON.stringify(["unauthenticated", "The key is not valid", {}])]),
    );
  });

  it("anota el último uso de esa llave, a lo más una vez por minuto", async () => {
    const other = await keyFor(beto);
    const { key, grant } = await keyFor(beto);
    const lastUseOf = async (id: string) =>
      (await listOwnAgentGrants(db, beto, workspaceId)).find((row) => row.id === id)?.lastUsedAt;
    const lastUse = () => lastUseOf(grant.id);
    expect(grant.lastUsedAt).toBeNull();
    await readAgentCaller(db, key);
    const first = await lastUse();
    expect(first).toBeInstanceOf(Date);
    await readAgentCaller(db, key);
    expect(await lastUse()).toEqual(first);
    await db.update(agentGrant).set({ lastUsedAt: sql`now() - interval '61 seconds'` });
    await readAgentCaller(db, key);
    expect((await lastUse())?.getTime()).toBeGreaterThanOrEqual(first?.getTime() ?? Infinity);
    await db.update(agentGrant).set({ lastUsedAt: null });
    await readAgentCaller(db, key);
    expect(await lastUseOf(other.grant.id)).toBeNull();
  });
});

// ── Crear ──────────────────────────────────────────────────────────────────────────────

describe("crear una llave", () => {
  it("la muestra una vez y guarda solo su huella", async () => {
    const { key, grant } = await keyFor(beto);
    expect(key).toMatch(/^mixto_key_[A-Za-z0-9_-]{43}$/);
    expect(grant).toMatchObject({ status: "active", ending: key.slice(-4), scope: "drafts" });
    const saved = JSON.stringify([
      await db.select().from(agentGrant),
      await db.select().from(auditLog),
      await listOwnAgentGrants(db, beto, workspaceId),
      await listWorkspaceAgentGrants(db, ana, workspaceId),
    ]);
    expect(saved).not.toContain(key);
    expect(saved).not.toContain(key.slice("mixto_key_".length));
    const [row] = await db.select().from(agentGrant);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "agent_grant.created"));
    expect(audit).toMatchObject({
      actorId: beto.userId,
      entityId: grant.id,
      after: { userId: beto.userId, name: "Asistente del huerto", scope: "drafts" },
    });
    expect(JSON.stringify(audit)).not.toContain(row?.secretHash);
  });

  it("dos llaves nunca son iguales, aunque se llamen igual", async () => {
    const [a, b] = [await keyFor(beto), await keyFor(beto)];
    expect(a.key).not.toBe(b.key);
  });

  it("siempre vence: a los 90 días si no se dice, y a lo más en un año", async () => {
    const daysOf = async (expiresInDays?: number) => {
      const { grant } = await keyFor(beto, expiresInDays === undefined ? {} : { expiresInDays });
      return (grant.expiresAt.getTime() - grant.createdAt.getTime()) / DAY;
    };
    expect(await daysOf()).toBe(AGENT_KEY_DEFAULT_DAYS);
    expect(await daysOf(1)).toBe(1);
    expect(await daysOf(AGENT_KEY_MAX_DAYS)).toBe(AGENT_KEY_MAX_DAYS);
    for (const days of [0, -1, 1.5, Number.NaN, Infinity, AGENT_KEY_MAX_DAYS + 1]) {
      await expect(daysOf(days)).rejects.toSatisfy(failsWith("validation_failed"));
    }
  });

  it("rechaza un nombre vacío, largo o con caracteres de control, y recorta los espacios", async () => {
    for (const name of ["", "   ", "x".repeat(81), "a\u0000b", "a\nb"]) {
      await expect(keyFor(beto, { name })).rejects.toSatisfy(failsWith("validation_failed"));
    }
    expect((await keyFor(beto, { name: "  Riego  " })).grant.name).toBe("Riego");
    expect((await keyFor(beto, { name: "ñ".repeat(80) })).grant.name).toHaveLength(80);
  });

  it("pide que esa misma sesión se haya identificado hace poco", async () => {
    const other = await insertUser(db, "caro@ejemplo.test");
    const refused = {
      "nunca se identificó": await sessionOf(beto.userId, null),
      "hace demasiado": await sessionOf(beto.userId, 11),
      "con una cookie de antes": { ...betoSession, sessionToken: uuidv7() },
      "la sesión de otra persona": await sessionOf(other.id),
      "una sesión que no existe": { sessionId: uuidv7(), sessionToken: uuidv7() },
    };
    for (const [why, presented] of Object.entries(refused)) {
      await expect(keyFor(beto, { session: presented }), why).rejects.toSatisfy(
        failsWith("forbidden", "identifyFirst"),
      );
    }
    expect(await db.select().from(agentGrant)).toEqual([]);
    expect(await actions()).toEqual([]);
  });

  it("decide con lo que la persona es ahora, no con lo que era al pedir", async () => {
    await db.delete(member).where(eq(member.userId, beto.userId));
    await expect(keyFor(beto)).rejects.toSatisfy(failsWith("forbidden"));
    const elsewhere = await insertWorkspace(db, "vivero", "XTS");
    await expect(keyFor(ana, { workspaceId: elsewhere })).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("cuenta también la que se está creando a la vez", async () => {
    for (let i = 1; i < AGENT_KEY_MAX_ACTIVE; i++) await keyFor(beto);
    const half = await halfCreated();
    const last = keyFor(beto).then(
      () => "created",
      (e: unknown) => e,
    );
    try {
      await Promise.race([someoneWaits(), last]);
    } finally {
      await half.commit();
    }
    expect(await last).toSatisfy(failsWith("conflict", "tooManyKeys"));
  });

  it("un espacio mal escrito responde como uno ajeno, en las cinco funciones", async () => {
    const { grant } = await keyFor(beto);
    for (const wrong of ["no-es-un-id", "", `${workspaceId}0`, "' or 1=1"]) {
      await expect(keyFor(ana, { workspaceId: wrong })).rejects.toSatisfy(failsWith("forbidden"));
      expect(await listOwnAgentGrants(db, ana, wrong)).toEqual([]);
      await expect(listWorkspaceAgentGrants(db, ana, wrong)).rejects.toSatisfy(
        failsWith("forbidden"),
      );
      await expect(
        revokeAgentGrant(db, ana, { workspaceId: wrong, grantId: grant.id }),
      ).rejects.toSatisfy(failsWith("not_found"));
      await expect(revokeAllAgentGrants(db, ana, wrong)).rejects.toSatisfy(failsWith("forbidden"));
    }
  });

  it("no pasa del tope aunque se pidan varias a la vez, y revocar una hace lugar", async () => {
    for (let i = 1; i < AGENT_KEY_MAX_ACTIVE; i++) await keyFor(beto);
    const tries = await Promise.allSettled([1, 2, 3, 4].map(() => keyFor(beto)));
    expect(tries.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of tries) {
      if (r.status === "rejected") expect(r.reason).toSatisfy(failsWith("conflict", "tooManyKeys"));
    }
    // El tope es de cada persona.
    await keyFor(ana);
    const [first] = await listOwnAgentGrants(db, beto, workspaceId);
    await revokeAgentGrant(db, beto, { workspaceId, grantId: first?.id ?? "" });
    await keyFor(beto);
  });
});

// ── Ver y revocar ──────────────────────────────────────────────────────────────────────

describe("ver y revocar", () => {
  it("cada persona ve las suyas; quien configura el agente, todas", async () => {
    const own = await keyFor(beto, { name: "De Beto" });
    await keyFor(ana, { name: "De Ana" });
    const names = (rows: { name: string }[]) => rows.map((r) => r.name);
    expect(names(await listOwnAgentGrants(db, beto, workspaceId))).toEqual(["De Beto"]);
    const all = await listWorkspaceAgentGrants(db, ana, workspaceId);
    expect(all.map((r) => [r.name, r.userEmail])).toEqual([
      ["De Ana", "ana@ejemplo.test"],
      ["De Beto", "beto@ejemplo.test"],
    ]);
    await expect(listWorkspaceAgentGrants(db, beto, workspaceId)).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    await revokeAgentGrant(db, beto, { workspaceId, grantId: own.grant.id });
    expect((await listOwnAgentGrants(db, beto, workspaceId))[0]?.status).toBe("revoked");
  });

  it("una vencida se ve como vencida", async () => {
    await keyFor(beto);
    await db.update(agentGrant).set({
      createdAt: sql`now() - interval '2 days'`,
      expiresAt: sql`now() - interval '1 day'`,
    });
    expect((await listOwnAgentGrants(db, beto, workspaceId))[0]?.status).toBe("expired");
  });

  it("a quien no puede revocarla se le responde como si no existiera", async () => {
    const { key, grant } = await keyFor(ana);
    const elsewhere = await insertWorkspace(db, "vivero", "XTS");
    const stranger = await addMember(
      db,
      elsewhere,
      (await insertUser(db, "caro@ejemplo.test")).id,
      OWNER_ROLE,
    );
    const tries = await Promise.allSettled([
      revokeAgentGrant(db, beto, { workspaceId, grantId: grant.id }),
      revokeAgentGrant(db, beto, { workspaceId, grantId: uuidv7() }),
      revokeAgentGrant(db, beto, { workspaceId, grantId: "no-es-un-id" }),
      revokeAgentGrant(db, stranger, { workspaceId, grantId: grant.id }),
      revokeAgentGrant(db, stranger, { workspaceId: elsewhere, grantId: grant.id }),
    ]);
    for (const attempt of tries) {
      expect(attempt.status === "rejected" && attempt.reason).toSatisfy(failsWith("not_found"));
    }
    expect(await statusOf(key)).toBe("ok");
  });

  it("deja una sola fila de auditoría y conserva la primera hora", async () => {
    const { grant } = await keyFor(beto);
    const first = await revokeAgentGrant(db, ana, { workspaceId, grantId: grant.id });
    const again = await revokeAgentGrant(db, beto, { workspaceId, grantId: grant.id });
    expect(again.revokedAt).toEqual(first.revokedAt);
    expect(await actions()).toEqual(["agent_grant.created", "agent_grant.revoked"]);
    const [row] = await db.select().from(agentGrant);
    expect(row?.revokedBy).toBe(ana.userId);
  });

  it("revocar todas toca solo las vigentes de ese espacio y pide configurar el agente", async () => {
    const elsewhere = await insertWorkspace(db, "vivero", "XTS");
    await addMember(db, elsewhere, beto.userId, "editor");
    const kept = await keyFor(beto, { workspaceId: elsewhere });
    const [a, b, done] = [await keyFor(beto), await keyFor(ana), await keyFor(beto)];
    await revokeAgentGrant(db, beto, { workspaceId, grantId: done.grant.id });
    await expect(revokeAllAgentGrants(db, beto, workspaceId)).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    expect(await revokeAllAgentGrants(db, ana, workspaceId)).toBe(2);
    expect(await Promise.all([a, b, kept].map(({ key }) => statusOf(key)))).toEqual([
      "unauthenticated",
      "unauthenticated",
      "ok",
    ]);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "agent_grant.all_revoked"));
    expect(audit).toMatchObject({ actorId: ana.userId, workspaceId, after: { revoked: 2 } });
    // Cuáles y de quién: es lo que queda cuando la limpieza borra las filas.
    expect(audit?.before).toEqual({
      keys: [a, b].map(({ grant }) => ({ id: grant.id, userId: grant.userId, name: grant.name })),
    });
  });

  it("quien dejó de configurar el agente ya no revoca las de otros, aunque su petición sea de antes", async () => {
    const caro = await addMember(
      db,
      workspaceId,
      (await insertUser(db, "caro@ejemplo.test")).id,
      "admin",
    );
    const { key, grant } = await keyFor(beto);
    await setMemberRole(db, ana, { workspaceId, userId: caro.userId, role: "viewer" });
    await expect(revokeAllAgentGrants(db, caro, workspaceId)).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    await expect(revokeAgentGrant(db, caro, { workspaceId, grantId: grant.id })).rejects.toSatisfy(
      failsWith("not_found"),
    );
    expect(await statusOf(key)).toBe("ok");
  });

  it("revocar todas también alcanza a la llave que se está creando a la vez", async () => {
    const half = await halfCreated();
    const revoking = revokeAllAgentGrants(db, ana, workspaceId);
    try {
      await someoneWaits();
    } finally {
      await half.commit();
    }
    expect(await revoking).toBe(1);
  });
});

// ── La contraseña ──────────────────────────────────────────────────────────────────────

describe("cambiar o recuperar la contraseña deja vivas las llaves de esa persona", () => {
  const OLD = "un-riego-largo-de-madrugada";
  const NEW = "otra-siembra-bajo-la-lluvia";
  const quiet = createLogger({ sink: () => {} });

  beforeEach(async () => {
    await db.insert(account).values({
      userId: beto.userId,
      providerId: "credential",
      accountId: beto.userId,
      password: await hashPassword(OLD),
    });
  });

  const change = async () => {
    const changed = await changeOwnPassword(
      { db, logger: quiet, issueSessionCookie: async () => {} },
      {
        userId: beto.userId,
        sessionId: betoSession.sessionId,
        currentPassword: OLD,
        newPassword: NEW,
        address: null,
      },
    );
    expect(changed).toMatchObject({ ok: true });
  };
  const recover = async () => {
    const link = await createResetLinkAsOperator(db, { email: "beto@ejemplo.test" });
    if (!link) throw new Error("no reset link");
    await completePasswordReset(db, { token: link.token, password: NEW });
  };

  for (const [how, run] of [
    ["al cambiarla", change],
    ["al recuperarla con un enlace", recover],
  ] as const) {
    it(`${how}, y se pueden revocar aparte`, async () => {
      const { key, grant } = await keyFor(beto);
      await run();
      expect(await statusOf(key)).toBe("ok");
      await revokeAgentGrant(db, beto, { workspaceId, grantId: grant.id });
      expect(await statusOf(key)).toBe("unauthenticated");
    });
  }
});

it("los ámbitos que guarda la base son los del contrato de herramienta", () => {
  expect(AGENT_GRANT_SCOPES).toEqual(TOOL_SCOPES);
});
