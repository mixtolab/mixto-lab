import { createHash } from "node:crypto";
import { createLogger, uuidv7 } from "@mixto/core";
import {
  agentCall,
  agentGrant,
  authThrottle,
  closeDatabase,
  createDatabase,
  type Database,
  invitation,
  isStatementTimeout,
  job,
  jobRun,
  member,
  page,
  pageOpen,
  passwordReset,
  session,
  user,
  workspace,
} from "@mixto/db";
import {
  controlDeadlines,
  createTestDatabase,
  startStallingProxy,
  type TestDatabase,
} from "@mixto/db/testing";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMemoryCache } from "../cache/memory";
import { createManualClock } from "../testing/clock";
import { HEARTBEAT, HOUSEKEEPING, housekeeping, RETENTION, tick } from "./builtin";
import { describeFailure, type JobDefinition, runDueJobs } from "./runner";
import { nextRunAfter, parseSchedule } from "./schedule";

const quiet = createLogger({ sink: () => {} });
const MINUTE = 60_000;
const T0 = new Date("2030-01-01T00:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

let test: TestDatabase;
let db: Database;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.db;
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await db.execute(sql`truncate job, job_run, cache_entry cascade`);
});

async function runsOf(kind: string) {
  return db
    .select({
      status: jobRun.status,
      startedAt: jobRun.startedAt,
      finishedAt: jobRun.finishedAt,
      error: jobRun.error,
    })
    .from(jobRun)
    .innerJoin(job, eq(job.id, jobRun.jobId))
    .where(eq(job.kind, kind))
    .orderBy(asc(jobRun.startedAt));
}

async function addJob(kind: string, schedule = "every 1m", nextRunAt = T0): Promise<string> {
  const id = uuidv7();
  await db.insert(job).values({ id, kind, schedule, nextRunAt });
  return id;
}

describe("programación", () => {
  it("entiende cada tantos minutos u horas, y nada más", () => {
    expect(parseSchedule("every 1m")).toEqual({ everyMs: MINUTE });
    expect(parseSchedule("every 15m")).toEqual({ everyMs: 15 * MINUTE });
    expect(parseSchedule("every 2h")).toEqual({ everyMs: 120 * MINUTE });
    for (const bad of ["", "every 0m", "every 1s", "every 1d", "every 25h", "1m", "every 01m"]) {
      expect(parseSchedule(bad), bad).toBeUndefined();
    }
  });

  it("el turno siguiente es el próximo múltiplo del intervalo, nunca el mismo instante", () => {
    const minute = { everyMs: MINUTE };
    expect(nextRunAfter(minute, at(0))).toEqual(at(MINUTE));
    expect(nextRunAfter(minute, at(59_999))).toEqual(at(MINUTE));
    expect(nextRunAfter(minute, at(MINUTE))).toEqual(at(2 * MINUTE));
  });
});

describe("tarea de latido", () => {
  it("deja una corrida por minuto aunque la llamen más seguido", async () => {
    // Ten minutes, with a call every 15 seconds: 40 calls.
    for (let ms = 0; ms < 10 * MINUTE; ms += 15_000) {
      await tick(db, { now: at(ms), logger: quiet });
    }
    const runs = await runsOf(HEARTBEAT);
    expect(runs).toHaveLength(10);
    expect(runs.map((r) => r.startedAt.getTime() - T0.getTime())).toEqual(
      Array.from({ length: 10 }, (_, i) => i * MINUTE),
    );
    expect(runs.every((r) => r.status === "succeeded" && r.finishedAt !== null)).toBe(true);
  });

  it("con llamadas a destiempo corre una vez por turno de minuto", async () => {
    for (const ms of [0, 20_000, 40_000, 60_000, 90_000, 125_000, 130_000]) {
      await tick(db, { now: at(ms), logger: quiet });
    }
    const runs = await runsOf(HEARTBEAT);
    expect(runs.map((r) => r.startedAt.getTime() - T0.getTime())).toEqual([0, 60_000, 125_000]);
  });

  it("diez instancias llamando a la vez dejan una sola corrida", async () => {
    // Each instance with its own pool, like different processes.
    const instances = await Promise.all(
      Array.from({ length: 10 }, async () => createDatabase(test.url, { poolMax: 2 })),
    );
    try {
      const results = await Promise.all(
        instances.map((instance) => tick(instance, { now: T0, logger: quiet })),
      );
      expect(results.reduce((n, r) => n + r.started, 0)).toBe(2); // heartbeat and cleanup, once
      expect(await runsOf(HEARTBEAT)).toHaveLength(1);
      expect(await runsOf(HOUSEKEEPING)).toHaveLength(1);
      const rows = await db.select({ kind: job.kind }).from(job);
      expect(rows.map((r) => r.kind).sort()).toEqual([HEARTBEAT, HOUSEKEEPING]);
    } finally {
      await Promise.all(instances.map((instance) => closeDatabase(instance)));
    }
  });

  it("sin hora propia usa la de la base", async () => {
    const result = await tick(db, { logger: quiet });
    expect(result.started).toBe(2);
    const [run] = await runsOf(HEARTBEAT);
    expect(Math.abs((run?.startedAt.getTime() ?? 0) - Date.now())).toBeLessThan(10_000);
  });
});

describe("corridas que fallan", () => {
  it("una tarea que lanza un error queda como fallida, con el motivo", async () => {
    await addJob("falla");
    const failing: JobDefinition = {
      kind: "falla",
      async run() {
        throw new Error("la fuente no respondió");
      },
    };
    const result = await runDueJobs(db, [failing], { now: T0, logger: quiet });
    expect(result).toEqual({ started: 1, succeeded: 0, failed: 1, abandoned: 0 });
    const [run] = await runsOf("falla");
    expect(run).toMatchObject({ status: "failed", error: "Error: la fuente no respondió" });
    expect(run?.finishedAt).not.toBeNull();
    // It fails, but it is still scheduled: the next turn runs it again.
    await runDueJobs(db, [failing], { now: at(MINUTE), logger: quiet });
    expect(await runsOf("falla")).toHaveLength(2);
  });

  it("una tarea que pasa su tiempo máximo queda como fallida y recibe el aviso", async () => {
    await addJob("lenta");
    let aborted = false;
    const slow: JobDefinition = {
      kind: "lenta",
      maxDurationMs: 50,
      run: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            // It finishes well after the notice: it still cannot be left as successful.
            setTimeout(resolve, 20);
          });
        }),
    };
    const result = await runDueJobs(db, [slow], { now: T0, logger: quiet });
    expect(result.failed).toBe(1);
    expect(aborted).toBe(true);
    const [run] = await runsOf("lenta");
    expect(run?.status).toBe("failed");
    expect(run?.error).toContain("maximum duration of 50 ms");
  });

  it("una corrida abierta de un proceso caído se cierra como fallida y no frena a la tarea", async () => {
    const id = await addJob("caida");
    // A process took the run 10 minutes ago and never closed it.
    await db.insert(jobRun).values({ jobId: id, startedAt: at(-10 * MINUTE), status: "running" });
    let ran = 0;
    const definition: JobDefinition = {
      kind: "caida",
      maxDurationMs: MINUTE,
      async run() {
        ran += 1;
      },
    };
    const result = await runDueJobs(db, [definition], { now: T0, logger: quiet });
    expect(result).toEqual({ started: 1, succeeded: 1, failed: 0, abandoned: 1 });
    expect(ran).toBe(1);
    const runs = await runsOf("caida");
    expect(runs.map((r) => r.status)).toEqual(["failed", "succeeded"]);
    expect(runs[0]?.error).toContain("Abandoned");
  });

  it("mientras una corrida sigue abierta, la tarea no se vuelve a tomar", async () => {
    const id = await addJob("larga");
    await db.insert(jobRun).values({ jobId: id, startedAt: at(-30_000), status: "running" });
    const definition: JobDefinition = {
      kind: "larga",
      maxDurationMs: 10 * MINUTE,
      run: async () => {},
    };
    const result = await runDueJobs(db, [definition], { now: T0, logger: quiet });
    expect(result.started).toBe(0);
    expect(await runsOf("larga")).toHaveLength(1);
  });

  it("si otra llamada ya la dio por caída, terminar bien no la pasa a exitosa", async () => {
    await addJob("tardia");
    const definition: JobDefinition = {
      kind: "tardia",
      async run({ db: runDb }) {
        await runDb.execute(
          sql`update job_run set status = 'failed', finished_at = now(), error = 'Abandoned' where status = 'running'`,
        );
      },
    };
    const result = await runDueJobs(db, [definition], { now: T0, logger: quiet });
    expect(result.failed).toBe(1);
    expect((await runsOf("tardia")).map((r) => r.status)).toEqual(["failed"]);
  });

  it("una programación inválida deja una corrida fallida y apaga la tarea", async () => {
    const id = await addJob("rara", "cada rato");
    const definition: JobDefinition = { kind: "rara", run: async () => {} };
    const result = await runDueJobs(db, [definition], { now: T0, logger: quiet });
    expect(result.failed).toBe(1);
    const [row] = await db.select().from(job).where(eq(job.id, id));
    expect(row?.enabled).toBe(false);
    expect((await runsOf("rara"))[0]?.error).toContain("Invalid schedule");
  });

  it("no toma tareas de un tipo que no conoce ni tareas apagadas", async () => {
    const unknown = await addJob("de-otra-version");
    const off = await addJob("apagada");
    await db.update(job).set({ enabled: false }).where(eq(job.id, off));
    const definition: JobDefinition = { kind: "apagada", run: async () => {} };
    const result = await runDueJobs(db, [definition], { now: T0, logger: quiet });
    expect(result.started).toBe(0);
    const [row] = await db.select().from(job).where(eq(job.id, unknown));
    expect(row?.nextRunAt).toEqual(T0);
  });

  it("el motivo guardado no lleva los valores de una consulta fallida", async () => {
    await addJob("consulta");
    const definition: JobDefinition = {
      kind: "consulta",
      async run({ db: runDb }) {
        await runDb
          .insert(user)
          .values({ id: "no-es-uuid", email: "dato-privado@example.test", name: "x" });
      },
    };
    await runDueJobs(db, [definition], { now: T0, logger: quiet });
    const [run] = await runsOf("consulta");
    expect(run?.status).toBe("failed");
    expect(run?.error).not.toContain("dato-privado");
    expect(describeFailure("texto suelto")).toBe("texto suelto");
  });
});

describe("tarea de limpieza", () => {
  it("borra sesiones vencidas, invitaciones viejas, enlaces de contraseña vencidos, cuentas de intentos sin uso, corridas viejas y caché vencida", async () => {
    const clock = createManualClock(T0);
    const cache = createMemoryCache({ now: clock.now });
    const now = at(100 * 24 * 60 * MINUTE);
    clock.set(now);

    const userId = uuidv7();
    await db.insert(user).values({ id: userId, email: "persona@example.test", name: "Persona" });
    await db.insert(session).values([
      { userId, token: uuidv7(), expiresAt: new Date(now.getTime() - 1) },
      { userId, token: uuidv7(), expiresAt: new Date(now.getTime() + MINUTE) },
    ]);
    const workspaceId = uuidv7();
    await db.insert(workspace).values({
      id: workspaceId,
      slug: "limpieza",
      name: "Limpieza",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    const day = 24 * 60 * MINUTE;
    const invite = (email: string, expiresAt: Date, acceptedAt: Date | null = null) => ({
      workspaceId,
      email,
      role: "viewer",
      tokenHash: uuidv7(),
      expiresAt,
      acceptedAt,
    });
    await db
      .insert(invitation)
      .values([
        invite("vieja@example.test", new Date(now.getTime() - 31 * day)),
        invite("reciente@example.test", new Date(now.getTime() - 5 * day)),
        invite("aceptada@example.test", new Date(now.getTime() - 60 * day), at(0)),
      ]);
    const otherId = uuidv7();
    await db.insert(user).values({ id: otherId, email: "otra@example.test", name: "Otra" });
    await db.insert(passwordReset).values([
      { userId, tokenHash: uuidv7(), origin: "email", expiresAt: new Date(now.getTime() - 1) },
      {
        userId: otherId,
        tokenHash: uuidv7(),
        origin: "email",
        expiresAt: new Date(now.getTime() + MINUTE),
      },
    ]);
    // Agent keys: it counts from what happened first, expiring or being revoked.
    await db.insert(member).values({ workspaceId, userId, role: "viewer" });
    const grant = (name: string, expires: number, revoked: number | null) => ({
      workspaceId,
      userId,
      name,
      scope: "data" as const,
      secretHash: createHash("sha256").update(name).digest("hex"),
      secretEnding: "abcd",
      createdAt: new Date(now.getTime() - 90 * day),
      expiresAt: new Date(now.getTime() + expires * day),
      revokedAt: revoked === null ? null : new Date(now.getTime() + revoked * day),
    });
    await db
      .insert(agentGrant)
      .values([
        grant("vencida hace mucho", -31, null),
        grant("revocada hace mucho", 60, -31),
        grant("vencida hace poco", -29, null),
        grant("revocada hace poco", 60, -29),
        grant("vigente", 60, null),
      ]);
    // Attempt counters: the one left unused and the one with an already expired block go; the
    // recent one and the one still blocked stay, however old.
    const hour = 60 * MINUTE;
    await db.delete(authThrottle);
    await db.insert(authThrottle).values([
      { key: "e:sin-uso", failures: 1, lastAttemptAt: new Date(now.getTime() - 3 * hour) },
      {
        key: "pr:e:bloqueo-vencido",
        failures: 3,
        lastAttemptAt: new Date(now.getTime() - 3 * hour),
        blockedUntil: new Date(now.getTime() - hour),
      },
      { key: "e:reciente", failures: 1, lastAttemptAt: new Date(now.getTime() - hour) },
      {
        key: "a:bloqueada",
        failures: 30,
        lastAttemptAt: new Date(now.getTime() - 3 * hour),
        blockedUntil: new Date(now.getTime() + MINUTE),
      },
    ]);
    const jobId = await addJob("cualquiera");
    const run = (status: "succeeded" | "failed", daysAgo: number) => ({
      jobId,
      status,
      startedAt: new Date(now.getTime() - daysAgo * day),
      finishedAt: new Date(now.getTime() - daysAgo * day),
      error: status === "failed" ? "x" : null,
    });
    await db
      .insert(jobRun)
      .values([run("succeeded", 8), run("succeeded", 6), run("failed", 31), run("failed", 8)]);
    await cache.set("vencida", 1, { ttlMs: 1 });
    clock.advance(1);
    await cache.set("vigente", 2);

    expect(RETENTION.succeededRunsMs).toBe(7 * day);
    const removed = await housekeeping(db, cache, now);
    expect(removed).toEqual({
      sessions: 1,
      invitations: 1,
      passwordResets: 1,
      agentGrants: 2,
      throttles: 2,
      runs: 2,
      cacheEntries: 1,
      tempFiles: 0,
      resultFiles: 0,
      queryRuns: 0,
      agentCalls: 0,
      pageOpens: 0,
    });
    expect(RETENTION.queryRunsMs).toBe(90 * day);
    expect(await db.select().from(session)).toHaveLength(1);
    expect((await db.select().from(invitation)).map((i) => i.email).sort()).toEqual([
      "aceptada@example.test",
      "reciente@example.test",
    ]);
    expect((await db.select().from(passwordReset)).map((r) => r.userId)).toEqual([otherId]);
    expect((await db.select().from(agentGrant)).map((g) => g.name).sort()).toEqual([
      "revocada hace poco",
      "vencida hace poco",
      "vigente",
    ]);
    expect((await db.select().from(authThrottle)).map((r) => r.key).sort()).toEqual([
      "a:bloqueada",
      "e:reciente",
    ]);
    expect(RETENTION.throttleMs).toBe(2 * hour);
    expect(await db.select().from(jobRun)).toHaveLength(2);
    expect(await cache.get("vigente")).toBe(2);
  });

  it("borra la actividad de los agentes pasado el plazo de cada espacio", async () => {
    const now = at(200 * 24 * 60 * MINUTE);
    const day = 24 * 60 * MINUTE;
    const workspaceId = uuidv7();
    await db.insert(workspace).values({
      id: workspaceId,
      slug: "actividad",
      name: "Actividad",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    const call = (startedAt: Date) => ({
      id: uuidv7(),
      workspaceId,
      inputFingerprint: "c".repeat(64),
      startedAt,
    });
    const old = call(new Date(now.getTime() - 100 * day));
    const recent = call(new Date(now.getTime() - 10 * day));
    await db.insert(agentCall).values([old, recent]);
    const removed = await housekeeping(db, undefined, now);
    expect(removed.agentCalls).toBe(1);
    expect((await db.select().from(agentCall)).map((row) => row.id)).toEqual([recent.id]);
  });

  it("forgets the openings of pages after ninety days, except the last of each one", async () => {
    const now = at(200 * 24 * 60 * MINUTE);
    const day = 24 * 60 * MINUTE;
    const workspaceId = uuidv7();
    await db.insert(workspace).values({
      id: workspaceId,
      slug: "aperturas",
      name: "Aperturas",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    const pageId = uuidv7();
    await db.insert(page).values({ id: pageId, workspaceId, name: "Ventas", slug: "ventas" });
    const open = (days: number) => ({
      workspaceId,
      pageId,
      openedAt: new Date(now.getTime() - days * day),
    });
    await db.insert(pageOpen).values([open(100), open(95)]);
    expect((await housekeeping(db, undefined, now)).pageOpens).toBe(1);
    expect((await db.select().from(pageOpen)).map((row) => row.openedAt)).toEqual([
      open(95).openedAt,
    ]);
  });

  it("pide al almacén de archivos borrar los temporales de más de un día", async () => {
    const now = at(10 * 24 * 60 * MINUTE);
    const asked: Date[] = [];
    const files = {
      put: async () => {},
      get: async () => undefined,
      delete: async () => {},
      list: async () => [],
      prune: async (before: Date) => {
        asked.push(before);
        return 3;
      },
    };
    const removed = await housekeeping(db, undefined, now, files);
    expect(removed.tempFiles).toBe(3);
    expect(asked).toEqual([new Date(now.getTime() - RETENTION.tempFilesMs)]);
    expect(RETENTION.tempFilesMs).toBe(24 * 60 * MINUTE);
  });
});

describe("plazos de la base (ADR 0088)", () => {
  // Deadlines of hours: no clock reaches them, and the clocks the pool sets with them do not run
  // (`controlDeadlines`). The healthy things the runner asks of the pool (taking the task, closing
  // its run) do not run against a short deadline (point 3, ADR 0115); the test looks at which
  // deadline the pool sets for what the task asks, and releases that of what does not respond.
  const SHORT_MS = 3_000_001;
  const LONG_MS = 6_000_002;

  it("lo que una tarea pide a la base lleva el plazo de lo largo, no el de una petición", async () => {
    const clock = controlDeadlines([SHORT_MS, LONG_MS]);
    const proxy = await startStallingProxy(test.url);
    // A single connection: the one that gets stuck inside the task is the only open one, and the
    // runner closes its run through a new one (those opened after getting stuck pass).
    const timed = createDatabase(proxy.url, {
      poolMax: 1,
      queryTimeoutMs: SHORT_MS,
      longQueryTimeoutMs: LONG_MS,
      onPoolError: () => {},
    });
    try {
      await addJob("prueba.larga");
      let armedInTask: number[] = [];
      let cutInTask: unknown;
      const long: JobDefinition = {
        kind: "prueba.larga",
        async run(context) {
          // What the task asks of the database does not respond: only its deadline can end it.
          proxy.stall();
          const asked = context.db.execute(sql`select 1`).then(
            () => undefined,
            (error: unknown) => error,
          );
          armedInTask = await clock.armed();
          for (const ms of new Set(armedInTask)) clock.fire(ms);
          cutInTask = await asked;
        },
      };
      const result = await runDueJobs(timed, [long], { now: at(0), logger: quiet });
      // The deadline the pool set for the task's statement is that of the long, not the short.
      expect(armedInTask).toEqual([LONG_MS]);
      expect(isStatementTimeout(cutInTask)).toBe(true);
      expect(cutInTask).toMatchObject({ cause: { details: { limitMs: LONG_MS } } });
      expect(result).toMatchObject({ started: 1, succeeded: 1, failed: 0 });
      expect((await runsOf("prueba.larga")).map((run) => run.status)).toEqual(["succeeded"]);
      // Outside the task, the same pool cuts what does not respond with the short deadline.
      clock.forget();
      proxy.stall();
      const cut = timed.execute(sql`select 1`).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(await clock.armed()).toEqual([SHORT_MS]);
      clock.fire(SHORT_MS);
      expect(isStatementTimeout(await cut)).toBe(true);
      expect(await cut).toMatchObject({ cause: { details: { limitMs: SHORT_MS } } });
    } finally {
      clock.restore();
      await closeDatabase(timed);
      await proxy.close();
    }
  }, 30_000);
});
