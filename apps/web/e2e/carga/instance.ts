/**
 * Una instancia de la prueba de carga (tarea 24 de F1, ADR 0114): un proceso de Node de verdad con
 * su propio pool de conexiones a la base y el motor de consultas real. La prueba la lanza con `tsx`.
 *
 * Hace lo que dice su plan (`zz_load_plan`) cuando la prueba escribe `go`, anota cada resultado en
 * `zz_load_event` y, cuando la prueba escribe `stop`, anota sus cuentas y sale. Si la prueba muere,
 * el canal de entrada se cierra y la instancia sale sola: nunca queda una suelta.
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

// Si la prueba muere, el canal se cierra y esta instancia también.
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
 * Lo que se anota de un error: la cadena entera (drizzle envuelve el de la base en `cause`), con el
 * código y el `where` de cada uno, y la pila del primero si no es de la app. Un error que no es un
 * rechazo con su razón no se repite a pedido: tiene que dejar con qué explicarlo.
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
      // El refresco de lo vencido, por el mismo camino que lo pide la caché (ADR 0111): con su llave,
      // la señal escrita en el mismo pedido y el candado de la conexión. Un candado que no se suelta a
      // tiempo es `busy` (la caché responde `unavailable` y sigue entregando lo vencido), nunca un error.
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

/** El que trabaja la cola de consultas largas: llamadas seguidas, como el programador de tareas. */
let working = true;
async function worker(): Promise<void> {
  while (working) {
    try {
      // Una toma por llamada: así el orden en que se toman las consultas largas se ve entero.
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
  // Todas a la vez: cada fila del plan es una persona pidiendo (o una persona pidiendo `repeat`
  // veces). Las de la fase n (desde la 2) piden cuando la prueba escribe `go<n>`, sin esperar a que
  // terminen las de las fases anteriores: así la prueba ordena quién llega antes a una cola.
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
  // Como antes: que falle la espera de una fase no tumba la instancia; lo que se pidió se espera igual.
  const requested = Promise.allSettled([later]).then(() => Promise.allSettled(requests));
  // El que trabaja la cola de consultas largas arranca cuando la prueba lo dice: así la prueba deja
  // todo pedido antes de que se tome el primero, y mira en qué orden se toman.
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
