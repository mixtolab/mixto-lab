/**
 * The history cleanup leaves one `query_run.pruned` row per day and per workspace (ADR 0116), with the real
 * database and, where it matters, with two separate Node processes: each is an instance with its own pool,
 * and only the database puts them in line.
 *
 * For the two cleanups to really coincide and not by clock luck (ADR 0092), the test takes a table lock
 * before launching them and releases it only when the database shows both processes waiting for it. The
 * workspaces, zones and amounts are made up.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLogger, isAppError, uuidv7 } from "@mixto/core";
import { auditLog, type Database, queryRunPruneDay, recordAudit, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { calendarDateIn } from "@mixto/query";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePruneDays, localDay, pruneQueryRuns } from "./query-run-prune";

const DAY = 24 * 3600_000;
const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = join(HERE, "..", "..");
/** A fixed time: the tests do not depend on the clock. */
const T0 = new Date("2030-03-10T15:00:00.000Z");
const RETENTION = 90 * DAY;

/** The reason of the error it throws, or the error if it is not an AppError. */
function reasonOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.details.reason : error;
  }
  return "no lanzó";
}

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

beforeEach(async () => {
  // Each test starts without what the previous one left (the audit is not deleted: it is filtered by
  // workspace).
  await db.execute(sql`truncate query_run, query_run_prune_day`);
});

async function newWorkspace(timezone = "Etc/UTC"): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug: `ws-${id.slice(-10)}`,
    name: "Espacio de prueba",
    timezone,
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

/** Expired history (older than the retention, counted from `now`) of a workspace. */
async function insertOld(workspaceId: string, count: number, now = T0): Promise<void> {
  await db.execute(sql`
    insert into query_run (id, workspace_id, origin, status, duration_ms, created_at)
    select gen_random_uuid(), ${workspaceId}, 'editor', 'succeeded', 5,
           ${now.toISOString()}::timestamptz - ${RETENTION + DAY} * interval '1 millisecond'
    from generate_series(1, ${count})`);
}

const remaining = async (workspaceId: string): Promise<number> =>
  Number(
    (
      await db.execute<{ n: number }>(
        sql`select count(*)::int as n from query_run where workspace_id = ${workspaceId}`,
      )
    ).rows[0]?.n ?? 0,
  );

const pruned = (workspaceId: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "query_run.pruned")))
    .orderBy(asc(auditLog.at), asc(auditLog.id));

const pending = (workspaceId: string) =>
  db.select().from(queryRunPruneDay).where(eq(queryRunPruneDay.workspaceId, workspaceId));

const after = (row: { after: unknown }) =>
  row.after as {
    day: string;
    runs: number;
    firstAt: string;
    lastAt: string;
    olderThan: string;
    retentionDays: number;
  };

describe("el día de un espacio", () => {
  it("es la fecha del calendario en su zona horaria, la misma que usa el motor de fechas", () => {
    const instants = [
      new Date("2030-01-01T00:00:00.000Z"),
      new Date("2030-03-10T06:59:59.999Z"),
      new Date("2030-03-10T07:00:00.000Z"),
      new Date("2030-03-31T00:30:00.000Z"),
      new Date("2030-10-27T01:59:59.000Z"),
      new Date("2030-12-31T23:59:59.999Z"),
    ];
    for (const zone of [
      "Etc/UTC",
      "Pacific/Kiritimati",
      "Pacific/Pago_Pago",
      "America/Santiago",
      "Asia/Kolkata",
      "Europe/Madrid",
    ]) {
      for (const instant of instants) {
        expect(localDay(zone, instant)).toBe(calendarDateIn(zone, instant));
      }
    }
  });

  it("con una zona que el motor no reconoce lanza, no elige otra", () => {
    expect(() => localDay("No/Existe", T0)).toThrow();
  });

  it("una zona que no existe es un AppError con su razón, no un RangeError", () => {
    expect(reasonOf(() => localDay("No/Existe", T0))).toBe("invalid_timezone");
  });

  it("fuera de los años 0001 a 9999 no escribe una fecha", () => {
    // Before, it wrote «0001-12-31» for an instant of year 1 BC, and «10000-01-01».
    const beforeChrist = new Date(Date.parse("0001-01-01T00:00:00Z") - 12 * 3_600_000);
    expect(reasonOf(() => localDay("Etc/UTC", beforeChrist))).toBe("date_out_of_range");
    expect(reasonOf(() => localDay("Etc/UTC", new Date("+010000-01-01T00:00:00Z")))).toBe(
      "date_out_of_range",
    );
    expect(reasonOf(() => localDay("Asia/Kolkata", new Date("9999-12-31T20:00:00Z")))).toBe(
      "date_out_of_range",
    );
    expect(localDay("Asia/Kolkata", new Date("0000-12-31T20:00:00Z"))).toBe("0001-01-01");
  });
});

describe("la suma del día", () => {
  it("varias limpiezas del mismo día suman en una sola fila, y la auditoría no se escribe hasta que el día termina", async () => {
    const ws = await newWorkspace();
    await insertOld(ws, 7);
    expect(await pruneQueryRuns(db, T0, RETENTION)).toBe(7);
    await insertOld(ws, 5, new Date(T0.getTime() + 3600_000));
    const later = new Date(T0.getTime() + 3600_000);
    expect(await pruneQueryRuns(db, later, RETENTION)).toBe(5);

    expect(await remaining(ws)).toBe(0);
    const [day] = await pending(ws);
    expect(day).toMatchObject({ day: "2030-03-10", runs: 12, retentionDays: 90 });
    expect(day?.firstAt.toISOString()).toBe(T0.toISOString());
    expect(day?.lastAt.toISOString()).toBe(later.toISOString());
    expect(day?.lastOlderThan.toISOString()).toBe(
      new Date(later.getTime() - RETENTION).toISOString(),
    );
    // The day is still open: not even at the last hour of the day is the row written.
    expect(await closePruneDays(db, new Date("2030-03-10T23:59:59.000Z"))).toBe(0);
    expect(await pruned(ws)).toHaveLength(0);
    expect(await pending(ws)).toHaveLength(1);
  });

  it("cada espacio tiene su fila", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    await insertOld(a, 4);
    await insertOld(b, 9);
    await pruneQueryRuns(db, T0, RETENTION);
    await closePruneDays(db, new Date(T0.getTime() + DAY));
    expect((await pruned(a)).map((row) => after(row).runs)).toEqual([4]);
    expect((await pruned(b)).map((row) => after(row).runs)).toEqual([9]);
  });

  it("un día en que no se borró nada no deja fila", async () => {
    const ws = await newWorkspace();
    expect(await pruneQueryRuns(db, T0, RETENTION)).toBe(0);
    expect(await closePruneDays(db, new Date(T0.getTime() + 3 * DAY))).toBe(0);
    expect(await pending(ws)).toHaveLength(0);
    expect(await pruned(ws)).toHaveLength(0);
  });
});

describe("el cierre del día", () => {
  it("escribe una fila sin autor con el total, borra la suma y no se repite", async () => {
    const ws = await newWorkspace();
    await insertOld(ws, 6);
    await pruneQueryRuns(db, T0, RETENTION);
    const nextDay = new Date(T0.getTime() + DAY);
    expect(await closePruneDays(db, nextDay)).toBe(1);

    const rows = await pruned(ws);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null, entityType: "query_run", entityId: null });
    expect(after(rows[0] ?? { after: null })).toMatchObject({
      day: "2030-03-10",
      runs: 6,
      retentionDays: 90,
      firstAt: T0.toISOString(),
      lastAt: T0.toISOString(),
      olderThan: new Date(T0.getTime() - RETENTION).toISOString(),
    });
    expect(await pending(ws)).toHaveLength(0);
    // A second call writes nothing more.
    await closePruneDays(db, new Date(T0.getTime() + 5 * DAY));
    expect(await pruned(ws)).toHaveLength(1);
  });

  it("el día es el de la zona del espacio, no el de UTC", async () => {
    // 15:00 UTC on March 10 is the 11th at 05:00 in Kiritimati (UTC+14) and the 10th at 04:00 in
    // Pago Pago (UTC-11).
    const east = await newWorkspace("Pacific/Kiritimati");
    const west = await newWorkspace("Pacific/Pago_Pago");
    await insertOld(east, 2);
    await insertOld(west, 3);
    await pruneQueryRuns(db, T0, RETENTION);
    expect((await pending(east)).map((row) => row.day)).toEqual(["2030-03-11"]);
    expect((await pending(west)).map((row) => row.day)).toEqual(["2030-03-10"]);

    // 10:30 UTC on the 11th: in the east it is already the 12th (its day ended); in the west it is
    // the 10th (not yet). With the UTC day, both would still be open.
    const probe = new Date("2030-03-11T10:30:00.000Z");
    await closePruneDays(db, probe);
    expect(await pruned(east)).toHaveLength(1);
    expect(await pruned(west)).toHaveLength(0);
    // 11:00 UTC on the 11th is 00:00 on the 11th in Pago Pago: the 10th ended.
    await closePruneDays(db, new Date("2030-03-11T11:00:00.000Z"));
    expect(await pruned(west)).toHaveLength(1);
  });

  it("cuando se cambia de hora, el día sigue el calendario local", async () => {
    // Madrid moves to daylight saving time on March 31, 2030 (02:00 → 03:00).
    const ws = await newWorkspace("Europe/Madrid");
    const beforeJump = new Date("2030-03-30T23:30:00.000Z"); // 31 Mar 00:30 local
    await insertOld(ws, 1, beforeJump);
    await pruneQueryRuns(db, beforeJump, RETENTION);
    expect((await pending(ws)).map((row) => row.day)).toEqual(["2030-03-31"]);
    // 21:59 UTC on the 31st: it is already the 31st at 23:59 local (UTC+2): still open.
    expect(await closePruneDays(db, new Date("2030-03-31T21:59:00.000Z"))).toBe(0);
    // 22:00 UTC on the 31st: 00:00 of April 1 local: it closes.
    await closePruneDays(db, new Date("2030-03-31T22:00:00.000Z"));
    expect((await pruned(ws)).map((row) => after(row).day)).toEqual(["2030-03-31"]);
  });

  it("si el espacio cambia de zona a mitad de día, ninguna suma se pierde", async () => {
    const ws = await newWorkspace("Pacific/Kiritimati");
    await insertOld(ws, 5);
    await pruneQueryRuns(db, T0, RETENTION); // local day 2030-03-11
    await db.update(workspace).set({ timezone: "Pacific/Pago_Pago" }).where(eq(workspace.id, ws));
    await insertOld(ws, 8, new Date(T0.getTime() + 60_000));
    await pruneQueryRuns(db, new Date(T0.getTime() + 60_000), RETENTION); // local day 2030-03-10
    // Today is still the 10th in the new zone: day 11 is left open and the 10th too.
    expect((await pending(ws)).map((row) => row.day).sort()).toEqual(["2030-03-10", "2030-03-11"]);
    await closePruneDays(db, new Date("2030-03-13T00:00:00.000Z"));
    const rows = await pruned(ws);
    expect(rows.reduce((sum, row) => sum + after(row).runs, 0)).toBe(13);
    expect(await pending(ws)).toHaveLength(0);
  });

  it("deja intactas las filas que ya existían (una por hora, sin día)", async () => {
    const ws = await newWorkspace();
    for (const runs of [3, 4]) {
      await recordAudit(db, {
        workspaceId: ws,
        actorId: null,
        action: "query_run.pruned",
        entityType: "query_run",
        after: { runs, olderThan: "2030-01-01T00:00:00.000Z", retentionDays: 90 },
      });
    }
    const before = await pruned(ws);
    await insertOld(ws, 2);
    await pruneQueryRuns(db, T0, RETENTION);
    await closePruneDays(db, new Date(T0.getTime() + DAY));
    const rows = await pruned(ws);
    expect(rows).toHaveLength(3);
    // The two from before are still identical, with their previous shape.
    expect(rows.filter((row) => before.some((old) => old.id === row.id))).toEqual(before);
    expect(before.map((row) => row.after)).toEqual([
      { runs: 3, olderThan: "2030-01-01T00:00:00.000Z", retentionDays: 90 },
      { runs: 4, olderThan: "2030-01-01T00:00:00.000Z", retentionDays: 90 },
    ]);
  });

  it("es todo o nada: si una fila de auditoría falla, ningún día se pierde ni se escribe a medias", async () => {
    const good = await newWorkspace();
    const bad = await newWorkspace();
    await insertOld(good, 2);
    await insertOld(bad, 3);
    await pruneQueryRuns(db, T0, RETENTION);
    // The workspace `bad` rejects its audit row, like a process that dies halfway: the close
    // already deleted the sum of `good` in the same transaction.
    const fn = `fail_prune_audit_${good.slice(-8).replaceAll("-", "")}`;
    await db.execute(
      sql.raw(`create function ${fn}() returns trigger language plpgsql as $$
        begin
          if new.workspace_id = '${bad}' and new.action = 'query_run.pruned' then
            raise exception 'cierre cortado a propósito';
          end if;
          return new;
        end $$`),
    );
    await db.execute(
      sql.raw(
        `create trigger ${fn} before insert on audit_log for each row execute function ${fn}()`,
      ),
    );
    const nextDay = new Date(T0.getTime() + DAY);
    try {
      await expect(closePruneDays(db, nextDay)).rejects.toThrow();
      // Nothing changed: both sums are still there, and there are no audit rows.
      expect((await pending(good)).map((row) => row.runs)).toEqual([2]);
      expect((await pending(bad)).map((row) => row.runs)).toEqual([3]);
      expect(await pruned(good)).toHaveLength(0);
      expect(await pruned(bad)).toHaveLength(0);
    } finally {
      await db.execute(sql.raw(`drop trigger ${fn} on audit_log`));
      await db.execute(sql.raw(`drop function ${fn}()`));
    }
    // On retrying, each day comes out only once.
    await closePruneDays(db, nextDay);
    expect((await pruned(good)).map((row) => after(row).runs)).toEqual([2]);
    expect((await pruned(bad)).map((row) => after(row).runs)).toEqual([3]);
    expect(await pending(good)).toHaveLength(0);
    expect(await pending(bad)).toHaveLength(0);
  });
});

describe("un espacio con una zona que Intl no acepta", () => {
  const BAD_ZONE = "No/Existe";

  // A workspace with a bad zone stays in the database: it is fixed so it does not count in another
  // test.
  afterEach(async () => {
    await db.update(workspace).set({ timezone: "Etc/UTC" }).where(eq(workspace.timezone, BAD_ZONE));
  });

  /** A log that keeps what is written to it, to see what was reported. */
  function capture() {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({
      level: "warn",
      sink: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    });
    const skipped = () =>
      lines.filter((line) => line.msg === "jobs.housekeeping.workspace_skipped");
    return { logger, lines, skipped };
  }

  /** Expired history with ids that sort in a given place (the batch orders by id). */
  async function insertOldWithIds(workspaceId: string, count: number, prefix: string) {
    await db.execute(sql`
      insert into query_run (id, workspace_id, origin, status, duration_ms, created_at)
      select (${prefix} || lpad(i::text, 12, '0'))::uuid, ${workspaceId}, 'editor', 'succeeded', 5,
             ${T0.toISOString()}::timestamptz - ${RETENTION + DAY} * interval '1 millisecond'
      from generate_series(1, ${count}) as i`);
  }

  /** A bad zone is written to this workspace directly in the database, as an oversight would. */
  const breakZone = (workspaceId: string) =>
    db.update(workspace).set({ timezone: BAD_ZONE }).where(eq(workspace.id, workspaceId));

  it("el espacio sano se limpia y cierra su día; el malo conserva sus filas y queda informado", async () => {
    const good = await newWorkspace();
    const bad = await newWorkspace();
    await insertOld(good, 6);
    await insertOld(bad, 4);
    await breakZone(bad);
    const log = capture();

    expect(await pruneQueryRuns(db, T0, RETENTION, { logger: log.logger })).toBe(6);
    expect(await remaining(good)).toBe(0);
    expect(await remaining(bad)).toBe(4);
    expect((await pending(good)).map((row) => row.runs)).toEqual([6]);
    expect(await pending(bad)).toHaveLength(0);

    await closePruneDays(db, new Date(T0.getTime() + DAY), { logger: log.logger });
    expect((await pruned(good)).map((row) => after(row).runs)).toEqual([6]);

    // It was reported, with the id and the zone, and the cleanup said it only once.
    const poda = log.skipped().filter((line) => line.step === "query_run.prune");
    expect(poda).toHaveLength(1);
    expect(poda[0]).toMatchObject({
      reason: "invalid_timezone",
      count: 1,
      workspaces: [{ workspaceId: bad, timezone: BAD_ZONE }],
    });

    // On correcting the zone, the workspace resumes: what had been left is cleaned.
    await db.update(workspace).set({ timezone: "Etc/UTC" }).where(eq(workspace.id, bad));
    expect(await pruneQueryRuns(db, T0, RETENTION)).toBe(4);
    expect(await remaining(bad)).toBe(0);
  });

  it("aunque las filas del malo sean las primeras y llenen el lote, el sano se limpia", async () => {
    const good = await newWorkspace();
    const bad = await newWorkspace();
    // With a batch of 10: the 25 of the bad one go first by id and would fill the batch for several
    // rounds.
    await insertOldWithIds(bad, 25, "00000000-0000-4000-8000-");
    await insertOldWithIds(good, 15, "ffffffff-ffff-4fff-8fff-");
    await breakZone(bad);
    const log = capture();

    const removed = await pruneQueryRuns(db, T0, RETENTION, { logger: log.logger, batchSize: 10 });
    expect(removed).toBe(15);
    expect(await remaining(good)).toBe(0);
    expect(await remaining(bad)).toBe(25);
    expect((await pending(good)).map((row) => row.runs)).toEqual([15]);
    // Two batches (10 and 5) and a single warning.
    expect(log.skipped()).toHaveLength(1);
  });

  it("al cerrar los días, los del malo quedan sin cerrar y los demás se cierran", async () => {
    const good = await newWorkspace();
    const bad = await newWorkspace();
    await insertOld(good, 3);
    await insertOld(bad, 5);
    await pruneQueryRuns(db, T0, RETENTION); // with both zones healthy, both have their sum
    await breakZone(bad);
    const log = capture();

    expect(await closePruneDays(db, new Date(T0.getTime() + DAY), { logger: log.logger })).toBe(1);
    expect((await pruned(good)).map((row) => after(row).runs)).toEqual([3]);
    expect(await pruned(bad)).toHaveLength(0);
    // Its sum is still saved and closes when the zone is corrected.
    expect((await pending(bad)).map((row) => row.runs)).toEqual([5]);
    const cierre = log.skipped().filter((line) => line.step === "query_run.close_days");
    expect(cierre).toHaveLength(1);
    expect(cierre[0]).toMatchObject({ workspaces: [{ workspaceId: bad, timezone: BAD_ZONE }] });

    await db.update(workspace).set({ timezone: "Etc/UTC" }).where(eq(workspace.id, bad));
    await closePruneDays(db, new Date(T0.getTime() + DAY));
    expect((await pruned(bad)).map((row) => after(row).runs)).toEqual([5]);
  });

  it("sin espacios saltados no dice nada", async () => {
    const ws = await newWorkspace();
    await insertOld(ws, 2);
    const log = capture();
    await pruneQueryRuns(db, T0, RETENTION, { logger: log.logger });
    await closePruneDays(db, new Date(T0.getTime() + DAY), { logger: log.logger });
    expect(log.lines).toEqual([]);
  });
});

// ── Two instances at once ──────────────────────────────────────────────────────────────

/** What each child process does with the database and what it writes on finishing. */
const CHILD_SCRIPT = [
  `import { closeDatabase, createDatabase } from "@mixto/db";`,
  `import { closePruneDays, pruneQueryRuns } from ${JSON.stringify(pathToFileURL(join(HERE, "query-run-prune.ts")).href)};`,
  "const db = createDatabase(process.env.MIXTO_TEST_URL, { poolMax: 2 });",
  "const now = new Date(process.env.MIXTO_TEST_NOW);",
  "const n = process.env.MIXTO_TEST_MODE === 'prune'",
  "  ? await pruneQueryRuns(db, now, Number(process.env.MIXTO_TEST_RETENTION))",
  "  : await closePruneDays(db, now);",
  `process.stdout.write("\\nmixto-test-result " + JSON.stringify({ n }) + "\\n");`,
  "await closeDatabase(db);",
].join("\n");

function runInAnotherProcess(mode: "prune" | "close", now: Date) {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", CHILD_SCRIPT],
    {
      cwd: PACKAGE,
      env: {
        ...process.env,
        MIXTO_TEST_URL: t.url,
        MIXTO_TEST_NOW: now.toISOString(),
        MIXTO_TEST_MODE: mode,
        MIXTO_TEST_RETENTION: String(RETENTION),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      const line = stdout.split("\n").find((l) => l.startsWith("mixto-test-result "));
      if (code !== 0 || line === undefined) {
        reject(new Error(`child exited with ${String(code)}: ${stdout} ${stderr}`));
        return;
      }
      resolve((JSON.parse(line.slice("mixto-test-result ".length)) as { n: number }).n);
    });
  });
  done.catch(() => {});
  return { child, done };
}

/** How many queries of this database wait for a lock on a table. */
async function waitingOn(table: string): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()
      and wait_event_type = 'Lock' and query ilike ${`%${table}%`}`);
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Launches two processes that do the same against the same table and releases them at once: the
 * test holds the table lock until the database shows both waiting for it.
 */
async function twoAtOnce(mode: "prune" | "close", table: string, now: Date): Promise<number[]> {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => {};
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = db.transaction(async (tx) => {
    await tx.execute(sql.raw(`lock table ${table} in access exclusive mode`));
    locked();
    await held;
  });
  await isLocked;
  const children = [runInAnotherProcess(mode, now), runInAnotherProcess(mode, now)];
  try {
    const deadline = Date.now() + 60_000;
    while ((await waitingOn(table)) < 2) {
      if (Date.now() > deadline) throw new Error("the two processes never waited together");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    release();
    await holder;
  }
  return Promise.all(children.map((child) => child.done));
}

/**
 * Starting two processes that load the app is the work these tests need (ADR 0207): on the CI
 * machine, with nothing cached, it does not fit in the factory 5 s. None looks at time: the
 * deadline only cuts a hang, and it is the same one with which `twoAtOnce` waits for the processes.
 */
const PROCESSES_MS = 60_000;

describe("dos instancias a la vez, con procesos y la base", { timeout: PROCESSES_MS }, () => {
  it("dos limpiezas sobre el mismo historial borran cada fila una vez y suman exacto", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    // More than one batch (5,000) per workspace: the two instances share the rows and add to the
    // same day of each workspace.
    await insertOld(a, 7300);
    await insertOld(b, 5100);
    const removed = await twoAtOnce("prune", "query_run", T0);
    expect(removed.reduce((sum, n) => sum + n, 0)).toBe(12_400);
    expect(await remaining(a)).toBe(0);
    expect(await remaining(b)).toBe(0);
    expect((await pending(a)).map((row) => row.runs)).toEqual([7300]);
    expect((await pending(b)).map((row) => row.runs)).toEqual([5100]);
  });

  it("dos cierres a la vez dejan una sola fila por día y por espacio", async () => {
    const spaces = [await newWorkspace(), await newWorkspace(), await newWorkspace()];
    // Ten finished days per workspace.
    for (const ws of spaces) {
      for (let back = 1; back <= 10; back++) {
        const when = new Date(T0.getTime() - back * DAY);
        await insertOld(ws, back, when);
        await pruneQueryRuns(db, when, RETENTION);
      }
    }
    for (const ws of spaces) expect(await pending(ws)).toHaveLength(10);

    const closed = await twoAtOnce("close", "query_run_prune_day", new Date(T0.getTime() + DAY));
    // Between the two they close each day once: there is no lost or repeated day.
    expect(closed.reduce((sum, n) => sum + n, 0)).toBe(30);
    for (const ws of spaces) {
      const rows = await pruned(ws);
      expect(rows.map((row) => after(row).day).sort()).toEqual(
        Array.from({ length: 10 }, (_, i) =>
          new Date(T0.getTime() - (i + 1) * DAY).toISOString().slice(0, 10),
        ).sort(),
      );
      expect(rows.map((row) => after(row).runs).sort((x, y) => x - y)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      expect(await pending(ws)).toHaveLength(0);
    }
  });
});
