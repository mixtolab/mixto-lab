/**
 * An instance of the load test (task 24 of F1, ADR 0114): a real Node process with its own pool of
 * connections to the database and the real query engine. The test launches it with `tsx`.
 *
 * It does what its plan (`zz_load_plan`) says when the test writes `go`, notes each result in
 * `zz_load_event` and, when the test writes `stop`, notes its counts and exits. If the test dies,
 * the input channel closes and the instance exits on its own: none is ever left loose.
 */
import { createHash, randomUUID } from "node:crypto";
import { actorFromMember, isAppError } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { enqueue, runQueryJobs, submitQueryJob } from "../../src/server/query-jobs";
import { runQuery } from "../../src/server/query-run";
import { slotCounters } from "../../src/server/query-slots";
import { buildDeps, type GateName, loadQuery, WORKERS_PER_INSTANCE } from "./world";

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is missing`);
  return value;
}

const instance = need("LOAD_INSTANCE");
const url = need("LOAD_DATABASE_URL");
const poolMax = Number(need("LOAD_POOL_MAX"));

// If the test dies, the channel closes and this instance too.
process.stdin.on("end", () => process.exit(3));
process.stdin.on("close", () => process.exit(3));
process.stdin.resume();

const stats = { unhandled: 0, started: 0, finished: 0, inFlightPeak: 0 };
let inFlight = 0;

const db = createDatabase(
  `${url}${url.includes("?") ? "&" : "?"}application_name=mixto-load-${instance}`,
  { poolMax },
);
const deps = buildDeps({
  db,
  filesDir: need("LOAD_FILES_DIR"),
  boxKey: need("LOAD_BOX_KEY"),
  concurrency: JSON.parse(need("LOAD_POLICY")),
  maxJobsPerPerson: Number(need("LOAD_JOBS_PER_PERSON")),
});

async function control(key: string): Promise<string | null> {
  const rows = await db.execute<{ value: string }>(
    sql`select value from zz_load_control where key = ${key}`,
  );
  return rows.rows[0]?.value ?? null;
}

/**
 * What is noted of an error: the whole chain (drizzle wraps the database one in `cause`), with the
 * code and the `where` of each, and the stack of the first if it is not the app's. An error that is
 * not a rejection with its reason does not repeat on demand: it has to leave something to explain
 * it with.
 */
function describeError(error: unknown): string | null {
  if (error === undefined) return null;
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (!(current instanceof Error)) {
      parts.push(String(current));
      break;
    }
    const code = "code" in current && typeof current.code === "string" ? `[${current.code}] ` : "";
    const where =
      "where" in current && typeof current.where === "string" ? ` (${current.where})` : "";
    parts.push(`${code}${current.message}${where}`);
    current = current.cause;
  }
  const stack =
    !isAppError(error) && error instanceof Error && error.stack !== undefined
      ? `\n${error.stack.split("\n").slice(1, 10).join("\n")}`
      : "";
  return `${parts.join(" <- ")}${stack}`.slice(0, 4000);
}

async function note(
  row: { tag: string; userId: string; connectionId: string; outcome: string },
  error?: unknown,
  jobId?: string,
) {
  const details = isAppError(error) ? error.details : {};
  await db.execute(sql`
    insert into zz_load_event (instance, tag, user_id, connection_id, outcome, code, reason, cause, message, job_id)
    values (${instance}, ${row.tag}, ${row.userId}, ${row.connectionId}, ${row.outcome},
      ${isAppError(error) ? error.code : error === undefined ? null : "unknown"},
      ${typeof details.reason === "string" ? details.reason : null},
      ${typeof details.cause === "string" ? details.cause : null},
      ${describeError(error)},
      ${jobId ?? null})`);
}

type PlanRow = {
  kind: "run" | "job" | "refresh";
  tag: string;
  user_id: string;
  workspace_id: string;
  connection_id: string;
  gate: GateName | null;
  repeat: number;
  phase: number;
};

async function perform(row: PlanRow): Promise<void> {
  const actor = actorFromMember({
    userId: row.user_id,
    workspaceId: row.workspace_id,
    role: "editor",
  });
  const who = { tag: row.tag, userId: row.user_id, connectionId: row.connection_id };
  const target = {
    kind: "ad_hoc" as const,
    connectionId: row.connection_id,
    text: loadQuery(row.gate),
    parameters: [],
  };
  inFlight += 1;
  stats.started += 1;
  stats.inFlightPeak = Math.max(stats.inFlightPeak, inFlight);
  try {
    if (row.kind === "run") {
      await runQuery(deps, actor, row.workspace_id, { target, params: {}, origin: "editor" });
      await note({ ...who, outcome: "ok" });
    } else if (row.kind === "refresh") {
      // The refresh of the expired, through the same path the cache asks for it (ADR 0111): with its key,
      // the signal written in the same request and the connection lock. A lock that is not released in
      // time is `busy` (the cache responds `unavailable` and keeps delivering the expired), never an
      // error.
      const queued = await enqueue(
        deps,
        actor,
        row.workspace_id,
        { target, params: {}, origin: "editor" },
        { key: createHash("sha256").update(randomUUID()).digest("hex"), keyLimits: deps.limits },
      );
      await note(
        { ...who, outcome: queued.kind === "queued" ? "accepted" : queued.kind },
        undefined,
        queued.kind === "queued" ? queued.row.id : undefined,
      );
    } else {
      const view = await submitQueryJob(deps, actor, row.workspace_id, {
        target,
        params: {},
        origin: "editor",
      });
      await note({ ...who, outcome: "accepted" }, undefined, view.jobId);
    }
  } catch (error) {
    await note({ ...who, outcome: "error" }, error);
  } finally {
    inFlight -= 1;
    stats.finished += 1;
  }
}

/** The one that works the long query queue: consecutive calls, like the task scheduler. */
let working = true;
async function worker(): Promise<void> {
  while (working) {
    try {
      // One take per call: that way the order in which the long queries are taken is seen whole.
      const done = await runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 });
      if (done.claimed === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    } catch {
      stats.unhandled += 1;
    }
  }
}

process.on("unhandledRejection", () => {
  stats.unhandled += 1;
});
process.on("uncaughtException", () => {
  stats.unhandled += 1;
});

async function main(): Promise<void> {
  await db.execute(
    sql`insert into zz_load_control (key, value) values (${`ready:${instance}`}, '1')
        on conflict (key) do update set value = '1'`,
  );
  while ((await control(`go:${instance}`)) === null)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const plan = await db.execute<PlanRow>(
    sql`select kind, tag, user_id, workspace_id, connection_id, gate, repeat, phase
        from zz_load_plan where instance = ${instance} order by id`,
  );
  // All at once: each plan row is a person asking (or a person asking `repeat` times). Those of
  // phase n (from 2 on) ask when the test writes `go<n>`, without waiting for those of earlier
  // phases to finish: that way the test orders who reaches a queue first.
  const ask = (phase: number) =>
    plan.rows
      .filter((row) => row.phase === phase)
      .flatMap((row) => Array.from({ length: row.repeat }, () => perform(row)));
  const requests: Promise<void>[] = ask(1);
  const phases = [...new Set(plan.rows.map((row) => row.phase))]
    .filter((phase) => phase > 1)
    .sort((a, b) => a - b);
  const later = (async () => {
    for (const phase of phases) {
      while ((await control(`go${phase}:${instance}`)) === null) {
        if ((await control(`stop:${instance}`)) !== null) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      requests.push(...ask(phase));
    }
  })();
  // As before: a failed wait for a phase does not bring down the instance; what was asked is waited for
  // all the same.
  const requested = Promise.allSettled([later]).then(() => Promise.allSettled(requests));
  // The one that works the long query queue starts when the test says so: that way the test leaves
  // everything asked before the first is taken, and looks at the order they are taken in.
  while ((await control(`work:${instance}`)) === null) {
    if ((await control(`stop:${instance}`)) !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const workers = Array.from({ length: WORKERS_PER_INSTANCE }, () => worker());
  while ((await control(`stop:${instance}`)) === null)
    await new Promise((resolve) => setTimeout(resolve, 20));
  working = false;
  await Promise.all(workers);
  await requested;
  await db.execute(sql`
    insert into zz_load_stat (instance, stats)
    values (${instance}, ${JSON.stringify({ ...stats, contended: slotCounters.contended })}::jsonb)
    on conflict (instance) do update set stats = excluded.stats`);
  await closeDatabase(db);
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
