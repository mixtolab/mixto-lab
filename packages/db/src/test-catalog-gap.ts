/**
 * Para pruebas: hace que una creación de tabla de la instancia choque con otra que se confirma
 * entre medio de sus pasos, en el hueco entre mirar el nombre de la tabla y escribir su tipo de
 * fila. La base contesta entonces «type already exists» (42710), que es la carrera
 * (ADR 0180). Con la máquina libre ese hueco dura muy poco; aquí se abre con un freno.
 *
 * El freno es `lock table pg_type in share mode` en una sesión de la prueba (ADR 0188). Deja leer
 * `pg_type` a todos y no deja escribirlo. La instancia hace entonces todas sus búsquedas, las que
 * encuentra en su caché del catálogo y las que no, y se queda esperando justo antes de escribir el
 * tipo de su tabla: ya miró el nombre de la tabla y el de su tipo, y no vio la otra creación,
 * que todavía no se confirma. Se confirma la otra, se suelta el freno, y al escribir su tipo la
 * instancia encuentra el de la otra.
 *
 * Antes (ADR 0180) el freno no dejaba ni leer `pg_type`, y la instancia tenía que tener su caché
 * tibia para no leerlo antes del hueco. Si la caché se vaciaba entre medio (pasa cuando otras
 * sesiones del mismo Postgres hacen mucho DDL mientras ella no lee los avisos), la instancia se
 * quedaba esperando antes de mirar el nombre de la tabla y la prueba vencía o chocaba con otro
 * código. Este freno no depende de la caché.
 *
 * Si la instancia no llega al freno, o llega y no choca con 42710, falla diciendo qué esperaba y
 * qué tenía cada proceso de la base, como lo mostraban `pg_locks` y `pg_stat_activity`. Nunca da
 * por buena una corrida que no pasó por el hueco. Si falla con la instancia todavía corriendo, la
 * corta antes de soltar el freno, para que la falla llegue sin esperar a que la instancia termine
 *.
 */
import type { PoolClient } from "pg";
import { vi } from "vitest";
import type { Database } from "./client";

/** `pg_type` y `pg_class` tienen el mismo número en toda base. */
const PG_TYPE = 1247;
const CATALOGS: ReadonlyMap<number, string> = new Map([
  [PG_TYPE, "pg_type"],
  [1259, "pg_class"],
]);
/** Lo que espera, como mucho, a que la instancia llegue al freno. Lo corta `vi.waitFor`. */
const REACH_TIMEOUT_MS = 25_000;
const REACH_INTERVAL_MS = 50;

/** Un error de una sentencia de la instancia: su código y su texto. */
export interface SqlFailure {
  readonly code: string;
  readonly message: string;
}

export interface GapRaceOptions<Theirs, Result> {
  /** La base de la prueba. De ella salen las dos sesiones de la prueba: la otra creación y el freno. */
  readonly db: Database;
  /** Una conexión a otra base, para mirar los procesos de la de la prueba. */
  readonly monitor: Database;
  /** La instancia: se anotan los errores con que terminan las sentencias que pasan por su pool. */
  readonly instance: Database;
  /** La otra creación, dentro de una transacción que queda abierta hasta el hueco. */
  readonly theirs: (creator: PoolClient) => Promise<Theirs>;
  /** Lo que hace la instancia. Empieza con la otra creación abierta y el freno puesto. */
  readonly run: () => Promise<Result>;
  /** Cuánto se espera a que llegue al freno. Por omisión, 25 s. */
  readonly reachTimeoutMs?: number;
}

export interface GapRace<Theirs, Result> {
  /** Lo que devolvió `theirs`. */
  readonly theirs: Theirs;
  /** Cómo terminó `run`. */
  readonly outcome: PromiseSettledResult<Result>;
  /** Los errores de las sentencias de la instancia. Entre ellos, el 42710. */
  readonly failures: readonly SqlFailure[];
}

/** Un proceso de la base de la prueba, con sus candados sobre relaciones. */
interface BackendState {
  readonly pid: number;
  readonly state: string | null;
  readonly wait: string | null;
  readonly query: string | null;
  readonly locks: readonly { relation: number; mode: string; granted: boolean }[];
}

function sqlFailureOf(error: unknown): SqlFailure | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return code === undefined ? undefined : { code, message };
}

/** Lo que se necesita de un espía: sus resultados y cómo quitarlo. */
interface QuerySpy {
  readonly mock: { readonly settledResults: readonly { type: string; value: unknown }[] };
  mockRestore(): void;
}

/** Lo que se sabe de la instancia mientras corre: sus errores y las conexiones que le prestó su pool. */
interface InstanceWatch {
  readonly failures: () => SqlFailure[];
  readonly lent: () => readonly PoolClient[];
  readonly stop: () => void;
}

/**
 * Anota cómo terminan las sentencias que pasan por `pool.query` y por las conexiones que el pool
 * presta (`connect`), cuando devuelven una promesa, y guarda esas conexiones. `stop` deja todo
 * como estaba.
 */
function watchInstance(instance: Database): InstanceWatch {
  const pool = instance.$client;
  const spies: QuerySpy[] = [vi.spyOn(pool, "query")];
  const lent = new Set<PoolClient>();
  const onAcquire = (client: PoolClient) => {
    if (lent.has(client)) return;
    lent.add(client);
    spies.push(vi.spyOn(client, "query"));
  };
  pool.on("acquire", onAcquire);
  return {
    failures: () =>
      spies.flatMap((spy) =>
        spy.mock.settledResults.flatMap((result) => {
          const failure = result.type === "rejected" ? sqlFailureOf(result.value) : undefined;
          return failure ? [failure] : [];
        }),
      ),
    lent: () => [...lent],
    stop: () => {
      pool.removeListener("acquire", onAcquire);
      for (const spy of spies) spy.mockRestore();
      lent.clear();
    },
  };
}

/** El proceso del servidor de una conexión de `pg`, si ya lo tiene (lo manda el servidor al abrir). */
function processIdOf(client: PoolClient): number | undefined {
  const pid: unknown = Reflect.get(client, "processID");
  return typeof pid === "number" ? pid : undefined;
}

/** Plazo de `pg_terminate_backend` para esperar que cada proceso de la instancia termine. */
const STOP_TIMEOUT_MS = 10_000;

/**
 * Corta los procesos de la instancia, con el freno y la otra creación todavía puestos. Sin esto, lo
 * que la instancia tenía pendiente sigue al soltarlos (la del diario migra entera), y cerrar su pool
 * espera a que termine: con la máquina cargada eso pasaba el plazo de la prueba, y vitest la daba
 * por vencida sin el texto de la falla. Los procesos de la instancia son los de
 * las conexiones que su pool le prestó y los que aparecieron en la base después de empezar `run`
 * (una conexión que todavía se está abriendo, o las de otro pool de lo que corre). Devuelve los que
 * siguen vivos.
 */
async function stopInstance(
  monitor: Database,
  database: string,
  watched: InstanceWatch,
  before: ReadonlySet<number>,
): Promise<number[]> {
  const pids = new Set<number>();
  for (const client of watched.lent()) {
    // `pg-pool` le quita su escucha de errores a la conexión que presta: sin una, el corte sería un
    // error sin dueño.
    client.on("error", () => {});
    const pid = processIdOf(client);
    if (pid !== undefined) pids.add(pid);
  }
  for (const backend of await backendsOf(monitor, database)) {
    if (!before.has(backend.pid)) pids.add(backend.pid);
  }
  if (pids.size === 0) return [];
  const result = await monitor.$client.query<{ pid: number }>(
    `with cut as (select t.pid, pg_terminate_backend(t.pid, $2) as ended
                    from unnest($1::int[]) as t(pid))
     select cut.pid from cut
      where not cut.ended and exists (select 1 from pg_stat_activity a where a.pid = cut.pid)`,
    [[...pids], STOP_TIMEOUT_MS],
  );
  return result.rows.map((row) => row.pid);
}

async function backendsOf(monitor: Database, database: string): Promise<BackendState[]> {
  const result = await monitor.$client.query<{
    pid: number;
    state: string | null;
    wait: string | null;
    query: string | null;
    locks: { relation: number; mode: string; granted: boolean }[] | null;
  }>(
    `select a.pid, a.state, a.wait_event_type || '/' || a.wait_event as wait, left(a.query, 120) as query,
            (select json_agg(json_build_object('relation', l.relation::bigint, 'mode', l.mode,
                                               'granted', l.granted) order by l.granted, l.relation)
               from pg_locks l where l.pid = a.pid and l.locktype = 'relation') as locks
       from pg_stat_activity a
      where a.datname = $1 and a.backend_type = 'client backend'
      order by a.pid`,
    [database],
  );
  return result.rows.map((row) => ({ ...row, locks: row.locks ?? [] }));
}

/** Cierto si el proceso espera escribir `pg_type`: el freno. */
function atTheBrake(backend: BackendState): boolean {
  return backend.locks.some(
    (lock) => lock.relation === PG_TYPE && !lock.granted && lock.mode === "RowExclusiveLock",
  );
}

/** Los procesos de la base, uno por línea, para el mensaje de una falla. */
function describeBackends(backends: readonly BackendState[], roles: Map<number, string>): string {
  if (backends.length === 0) return "  (no process in the test database)";
  return backends
    .map((backend) => {
      const locks = backend.locks.map((lock) => {
        const name = CATALOGS.get(lock.relation) ?? `relation ${lock.relation}`;
        return `${lock.granted ? "holds" : "WAITS FOR"} ${lock.mode} on ${name}`;
      });
      const role = roles.get(backend.pid) ?? "another session";
      return `  pid ${backend.pid} (${role}) ${backend.state ?? "?"} ${backend.wait ?? "not waiting"} «${backend.query ?? ""}»: ${locks.join(", ") || "no relation locks"}`;
    })
    .join("\n");
}

/**
 * Corre `run` con la otra creación abierta y el freno puesto, espera a que la instancia llegue al
 * freno, confirma la otra creación, suelta el freno y devuelve cómo terminó la instancia. Falla si
 * la instancia no llega al freno o si no chocó con 42710. Si falla antes de que la instancia
 * termine, corta sus procesos (`stopInstance`) antes de soltar la otra creación y el freno: así lo
 * que tenía pendiente no sigue corriendo, y cerrar su pool no espera nada.
 */
export async function raceInTheGap<Theirs, Result>(
  options: GapRaceOptions<Theirs, Result>,
): Promise<GapRace<Theirs, Result>> {
  const { db, monitor } = options;
  const creator = await db.$client.connect();
  const blocker = await db.$client.connect();
  const roles = new Map<number, string>();
  const watched = watchInstance(options.instance);
  /** La base de la prueba y sus procesos antes de `run`, cuando ya se sabe. */
  let started: { database: string; before: ReadonlySet<number> } | undefined;
  let settled: PromiseSettledResult<Result> | undefined;
  try {
    const session = await creator.query<{ database: string; pid: number }>(
      "select current_database() as database, pg_backend_pid() as pid",
    );
    const database = session.rows[0]?.database;
    const creatorPid = session.rows[0]?.pid;
    const blockerPid = (await blocker.query<{ pid: number }>("select pg_backend_pid() as pid"))
      .rows[0]?.pid;
    if (database === undefined || creatorPid === undefined || blockerPid === undefined) {
      throw new Error("the test sessions have no server process");
    }
    roles.set(creatorPid, "the other creation");
    roles.set(blockerPid, "the brake");

    await creator.query("begin");
    const theirs = await options.theirs(creator);
    await blocker.query("begin");
    await blocker.query("lock table pg_catalog.pg_type in share mode");

    const before = new Set((await backendsOf(monitor, database)).map((backend) => backend.pid));
    started = { database, before };
    /** Los procesos de la instancia se nombran así en el texto de una falla. */
    const nameTheInstance = (backends: readonly BackendState[]) => {
      const lent = watched.lent().map(processIdOf);
      for (const backend of backends) {
        if (!before.has(backend.pid) || lent.includes(backend.pid)) {
          roles.set(backend.pid, "the instance");
        }
      }
    };
    const running = options.run().then(
      (value): PromiseSettledResult<Result> => {
        settled = { status: "fulfilled", value };
        return settled;
      },
      (reason: unknown): PromiseSettledResult<Result> => {
        settled = { status: "rejected", reason };
        return settled;
      },
    );
    const reached = await vi.waitFor(
      async () => {
        const backends = await backendsOf(monitor, database);
        nameTheInstance(backends);
        const parked = backends.find((backend) => atTheBrake(backend));
        if (parked) return { parked, backends };
        if (settled) {
          const how =
            settled.status === "fulfilled"
              ? "it finished"
              : `it failed with ${String(sqlFailureOf(settled.reason)?.code ?? settled.reason)}`;
          return { finished: `${how} without waiting to write pg_type`, backends };
        }
        throw new Error(
          "Timed out waiting for the instance to wait to write pg_type (the gap between the name " +
            `and the type of its table). What the test database showed:\n${describeBackends(backends, roles)}`,
        );
      },
      { timeout: options.reachTimeoutMs ?? REACH_TIMEOUT_MS, interval: REACH_INTERVAL_MS },
    );
    if ("finished" in reached) {
      throw new Error(
        `The instance did not reach the gap: ${reached.finished}. What the test database ` +
          `showed:\n${describeBackends(reached.backends, roles)}`,
      );
    }
    roles.set(reached.parked.pid, "the instance");
    const atTheGap = describeBackends(reached.backends, roles);

    await creator.query("commit");
    await blocker.query("rollback");
    const outcome = await running;
    const failures = watched.failures();
    if (!failures.some((failure) => failure.code === "42710")) {
      const seen = failures.map((f) => `${f.code} ${f.message}`).join("; ") || "none";
      throw new Error(
        "The instance reached the brake but did not collide in the gap (no 42710). Its errors: " +
          `${seen}. What the test database showed at the brake:\n${atTheGap}`,
      );
    }
    return { theirs, outcome, failures };
  } catch (error) {
    if (started !== undefined && settled === undefined) {
      const alive = await stopInstance(monitor, started.database, watched, started.before).catch(
        (stopping: unknown) => [`could not stop it: ${String(stopping)}`],
      );
      if (alive.length > 0 && error instanceof Error) {
        error.message += `\n(The instance is still running: ${alive.join(", ")}.)`;
      }
    }
    throw error;
  } finally {
    await blocker.query("rollback").catch(() => {});
    await creator.query("rollback").catch(() => {});
    blocker.release();
    creator.release();
    watched.stop();
  }
}
