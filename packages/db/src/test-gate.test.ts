/**
 * La compuerta de conexiones de las pruebas (ADR 0086), contra el Postgres de prueba de verdad.
 *
 * Cada caso usa su propio espacio de llaves y un tope chico, para no gastar lugares de la corrida
 * real. Las conexiones de la compuerta quedan fuera del presupuesto del archivo (son de otra
 * reserva): su margen está declarado en la configuración de Vitest de este paquete.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCK_NAMESPACE } from "./test-database-cleanup";
import {
  acquireLease,
  ConnectionGateError,
  DEFAULT_CONNECTION_CAP,
  GATE_APPLICATION_NAME,
  gateLockKeys,
  type Lease,
  MIN_HEADROOM,
  testGateAdminUrl,
} from "./test-gate";
import {
  activeBudget,
  ConnectionBudget,
  ConnectionBudgetError,
  forgetUnreservedConnections,
  setActiveBudget,
  unreservedConnections,
} from "./test-gate-count";
import { DEFAULT_NOTICE_MS, MAX_NOTICE_MS, waitNotifier } from "./test-gate-notice";

const FIXTURE = fileURLToPath(new URL("./test-gate-fixture.ts", import.meta.url));
const adminUrl = testGateAdminUrl();

const namespace = () => `prueba-compuerta-${randomBytes(6).toString("hex")}`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const leases: Lease[] = [];
const children: ChildProcess[] = [];
const clients: Client[] = [];
afterAll(async () => {
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(leases.map((lease) => lease.release()));
  await Promise.all(clients.map((client) => client.end().catch(() => {})));
});

async function take(size: number, space: string, cap: number, label = "caso"): Promise<Lease> {
  const lease = await acquireLease(size, { adminUrl, cap, namespace: space, label });
  leases.push(lease);
  return lease;
}

/**
 * Cuántos lugares del espacio tiene tomados alguien, o solo la conexión `holder`, mirado desde otra
 * conexión. Con una reserva esperando, el total no es fijo: cada intento suyo toma los lugares
 * libres por un instante y, si no le alcanzan, los suelta.
 */
async function placesTaken(space: string, holder?: number): Promise<number> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: "prueba-compuerta-lector",
  });
  clients.push(client);
  await client.connect();
  try {
    const result = await client.query<{ n: number }>(
      "select count(*)::int as n from pg_locks where locktype = 'advisory' and granted and classid = $1::oid and ($2::int4 is null or pid = $2)",
      [gateLockKeys(space).slot >>> 0, holder ?? null],
    );
    return result.rows[0]?.n ?? 0;
  } finally {
    await client.end();
  }
}

/** El número con que el servidor conoce una conexión ya abierta. */
function backendOf(client: Client): number {
  if ("processID" in client && typeof client.processID === "number") return client.processID;
  throw new Error("la conexión no tiene número de proceso: no está abierta");
}

/** Quién tiene hoy un candado de transacción del espacio (la admisión o el "primero"), si alguien. */
async function lockHolder(space: string, part: "admission" | "head"): Promise<string | null> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: "prueba-compuerta-lector",
  });
  clients.push(client);
  await client.connect();
  try {
    const result = await client.query<{ application_name: string }>(
      `select a.application_name
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.classid = $1::oid and l.objid = 0`,
      [gateLockKeys(space)[part] >>> 0],
    );
    return result.rows[0]?.application_name ?? null;
  } finally {
    await client.end();
  }
}

/** Espera un hecho (no un tiempo): vuelve a mirar hasta que se cumple. El límite es el de la prueba. */
async function until(fact: () => Promise<boolean> | boolean): Promise<void> {
  while (!(await fact())) await sleep(20);
}

interface Child {
  readonly process: ChildProcess;
  /** Cada línea que el hijo escribió por su salida, en orden. */
  readonly lines: string[];
}

/** Lanza el hijo de la compuerta y junta lo que cuenta. No espera a que entre: eso lo mira cada prueba. */
function startChild(
  space: string,
  cap: number,
  size: number,
  options: { starveAfterMs?: number; stallMs?: number; noticeMs?: number },
): Child {
  const process = spawn(
    globalThis.process.execPath,
    ["--import", "tsx", FIXTURE, space, String(cap), String(size), JSON.stringify(options)],
    { stdio: ["ignore", "pipe", "inherit"], env: globalThis.process.env },
  );
  children.push(process);
  const lines: string[] = [];
  let pending = "";
  process.stdout?.on("data", (chunk: Buffer) => {
    pending += chunk.toString();
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    lines.push(...parts);
  });
  return { process, lines };
}

/** Detiene al hijo con `SIGSTOP` y espera a que el sistema lo diga detenido (estado `T`). */
async function stop(child: Child): Promise<void> {
  const pid = child.process.pid;
  if (pid === undefined) throw new Error("el hijo no tiene número de proceso");
  child.process.kill("SIGSTOP");
  await until(() =>
    execFileSync("ps", ["-o", "stat=", "-p", String(pid)])
      .toString()
      .startsWith("T"),
  );
}

/** Lo más que se espera a que un caso se arme antes de decir que no se armó (falla, no pasa vacía). */
const ARM_LIMIT_MS = 50_000;

/**
 * Espera a que un hecho que arma el caso se cumpla; si no se cumple dentro del límite, el caso no se
 * armó y lo dice. El límite no se mide: solo decide cuándo una prueba que no puede armarse deja de
 * esperar y falla con su motivo, en vez de agotar su plazo con un "timed out" sin explicación.
 */
async function untilArmed(
  fact: () => Promise<boolean> | boolean,
  what: string,
  limitMs = ARM_LIMIT_MS,
): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!(await fact())) {
    if (Date.now() >= deadline) {
      throw new Error(`el caso no se armó: ${what} (pasaron ${limitMs} ms sin que ocurriera)`);
    }
    await sleep(20);
  }
}

/**
 * Por qué un hijo detenido con la admisión y el "primero" no está como el caso lo necesita, o `null`
 * si lo está. Se mira **después** de detenerlo: el hijo tenía la admisión y el "primero" cuando se
 * detuvo (si la base se las quitó antes de que el sistema lo detuviera, ya no las tiene), todavía no
 * entró y quien llena el tope sigue teniendo sus lugares.
 */
async function unarmedReason(
  space: string,
  cap: number,
  child: Pick<Child, "lines">,
): Promise<string | null> {
  const name = `${GATE_APPLICATION_NAME}:hijo-de-prueba`;
  if (child.lines.includes("listo")) return "el hijo ya había entrado: no estaba esperando";
  const admission = await lockHolder(space, "admission");
  if (admission !== name) {
    return `al detenerlo, el hijo no tenía la admisión (la tenía: ${admission ?? "nadie"})`;
  }
  const head = await lockHolder(space, "head");
  if (head !== name) return `al detenerlo, el hijo no era el primero (lo era: ${head ?? "nadie"})`;
  const taken = await placesTaken(space);
  if (taken !== cap) return `quien llena el tope tenía ${taken} de los ${cap} lugares`;
  return null;
}

/**
 * Un hijo que pasó al frente de la fila (con la admisión y el "primero") mientras otro tiene todos
 * los lugares, y que queda detenido con ellas en la mano. Devuelve al hijo y a quien tiene los lugares.
 *
 * Si el caso no se arma, falla diciéndolo; nunca devuelve un caso vacío. Si la base le quitó la
 * admisión al hijo antes de que el sistema lo detuviera (la máquina lo congeló más que el plazo),
 * lo despierta y lo vuelve a armar: esa es la única vuelta que se da, y el caso se comprueba cada vez.
 */
async function stoppedHead(
  space: string,
  cap: number,
  size: number,
  stallMs: number,
  options: { child?: { starveAfterMs: number }; armLimitMs?: number } = {},
): Promise<{ child: Child; occupant: Lease }> {
  const occupant = await take(cap, space, cap, "los-que-llenan");
  const child = startChild(space, cap, size, {
    starveAfterMs: options.child?.starveAfterMs ?? 0,
    stallMs,
  });
  const name = `${GATE_APPLICATION_NAME}:hijo-de-prueba`;
  const limit = options.armLimitMs ?? ARM_LIMIT_MS;
  let problem = "no llegó a armarse";
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await untilArmed(
      async () =>
        (await lockHolder(space, "admission")) === name &&
        (await lockHolder(space, "head")) === name,
      `el hijo no llegó a tener la admisión y el "primero" mientras otro tiene los ${cap} lugares` +
        (attempt > 1 ? ` (intento ${attempt}; antes: ${problem})` : ""),
      limit,
    );
    await stop(child);
    const reason = await unarmedReason(space, cap, child);
    if (reason === null) return { child, occupant };
    problem = reason;
    child.process.kill("SIGCONT");
  }
  throw new Error(`el caso no se armó: ${problem} (5 intentos)`);
}

describe("compuerta de conexiones: el semáforo", () => {
  it("con el tope lleno, una reserva más espera su turno en vez de fallar, y entra al soltarse una", async () => {
    const space = namespace();
    const first = await take(3, space, 4);
    expect(await placesTaken(space)).toBe(3);

    const waits: string[] = [];
    const second = acquireLease(2, {
      adminUrl,
      cap: 4,
      namespace: space,
      label: "la que espera",
      onWait: (reason) => waits.push(reason),
    });
    let entered = false;
    second.then(
      (lease) => {
        entered = true;
        leases.push(lease);
      },
      () => {},
    );
    // Ya probó y no entró (queda 1 de los 2 que pide), y sigue sin fallar.
    while (waits.length === 0) await sleep(20);
    expect(waits[0]).toContain("quedan 1 de los 2");
    expect(entered).toBe(false);
    expect(await placesTaken(space, backendOf(first.client))).toBe(3);

    await first.release();
    const lease = await second;
    expect(entered).toBe(true);
    expect(lease.size).toBe(2);
    expect(await placesTaken(space)).toBe(2);
  });

  it("los lugares de una reserva se cuentan aparte de los que un intento toma por un instante", async () => {
    const space = namespace();
    const first = await take(3, space, 4);
    // Un intento a medias: tomó el lugar libre y todavía no lo suelta.
    const attempt = new Client({ connectionString: adminUrl });
    clients.push(attempt);
    await attempt.connect();
    const got = await attempt.query(
      "select i from generate_series(0, 3) as i where pg_try_advisory_lock($1::int4, i)",
      [gateLockKeys(space).slot],
    );
    expect(got.rowCount).toBe(1);
    expect(await placesTaken(space)).toBe(4);
    expect(await placesTaken(space, backendOf(first.client))).toBe(3);
    await attempt.end();
  });

  it("si el dueño muere sin soltar nada, los lugares vuelven solos", async () => {
    const space = namespace();
    const child = spawn(process.execPath, ["--import", "tsx", FIXTURE, space, "4", "4"], {
      stdio: ["ignore", "pipe", "inherit"],
      env: process.env,
    });
    children.push(child);
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    await new Promise<void>((resolve, reject) => {
      child.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("listo")) resolve();
      });
      child.once("exit", (code) =>
        reject(new Error(`el hijo salió con ${code} sin tomar su reserva`)),
      );
    });
    expect(await placesTaken(space)).toBe(4);

    const waits: string[] = [];
    const waiting = acquireLease(2, {
      adminUrl,
      cap: 4,
      namespace: space,
      label: "la que espera al hijo",
      onWait: (reason) => waits.push(reason),
    });
    while (waits.length === 0) await sleep(20);
    // El hijo muere de golpe: sin `release`, sin aviso, sin plazo que cumplir.
    child.kill("SIGKILL");
    await exited;
    const lease = await waiting;
    leases.push(lease);
    expect(lease.size).toBe(2);
    expect(await placesTaken(space)).toBe(2);
  });

  it("si la conexión de la reserva se pierde, avisa y no deja lugares tomados", async () => {
    const space = namespace();
    const lease = await take(2, space, 4);
    const lost = new Promise<Error>((resolve) => lease.onLost(resolve));
    const admin = new Client({ connectionString: adminUrl });
    clients.push(admin);
    await admin.connect();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and classid = $1::oid",
      [gateLockKeys(space).slot >>> 0],
    );
    await admin.end();
    expect((await lost).message).toBeTruthy();
    expect(lease.lost).toBe(true);
    expect(await placesTaken(space)).toBe(0);
  });

  it("muchos que piden a la vez entran todos, nunca más de los que caben, y nadie se traba", async () => {
    const space = namespace();
    const cap = 6;
    const size = 2;
    let inside = 0;
    let mostInside = 0;
    let mostPlaces = 0;
    const one = async (n: number) => {
      const lease = await acquireLease(size, {
        adminUrl,
        cap,
        namespace: space,
        label: `pide-${n}`,
      });
      inside += 1;
      mostInside = Math.max(mostInside, inside);
      mostPlaces = Math.max(mostPlaces, await placesTaken(space));
      await sleep(30);
      inside -= 1;
      await lease.release();
    };
    await Promise.all(Array.from({ length: 10 }, (_, n) => one(n)));
    expect(mostInside).toBeLessThanOrEqual(cap / size);
    expect(mostPlaces).toBeLessThanOrEqual(cap);
    expect(mostInside).toBeGreaterThanOrEqual(1);
    expect(await placesTaken(space)).toBe(0);
  }, 60_000);

  it("una reserva grande no se queda sin lugar aunque lleguen chicas sin parar", async () => {
    const space = namespace();
    const cap = 6;
    const size = 2;
    const fits = cap / size;
    const bigName = `${GATE_APPLICATION_NAME}:la grande`;
    let bigInside = false;
    // Si la grande es la primera de la fila (tiene el candado de "primero", que solo toma quien pasó
    // al frente): las chicas ya no entran. La admisión no sirve para esto, porque también la toma,
    // unos milisegundos, cada intento común.
    let bigAtFront = false;
    let stop = false;
    // Lo que cuentan las chicas, para esperar hechos y no tiempos.
    let held = 0;
    let entries = 0;
    let refusals = 0;
    let entriesWhileBigInside = 0;
    // Una chica suelta su lugar solo cuando el tope está lleno y la que soltó antes ya fue
    // reemplazada por otra que esperaba, o cuando la grande ya está al frente (o se acabó la
    // prueba). Así nunca hay más de un lugar libre a la vez: sin la regla de pasar al frente, la
    // grande no puede juntar el tope entero. No hay pausas de reloj en la fila.
    let handedOff = 0;
    const mayRelease = () => {
      if (stop || bigAtFront) return true;
      if (held >= fits && entries > handedOff) {
        handedOff = entries;
        return true;
      }
      return false;
    };
    // Ocho que piden de a 2 una y otra vez: siempre hay alguna esperando el lugar que otra suelta.
    const churn = async (n: number) => {
      while (!stop) {
        const lease = await acquireLease(size, {
          adminUrl,
          cap,
          namespace: space,
          label: `chica-${n}`,
          starveAfterMs: 60_000,
          onWait: () => {
            refusals += 1;
          },
        });
        held += 1;
        entries += 1;
        if (bigInside) entriesWhileBigInside += 1;
        await until(mayRelease);
        held -= 1;
        await lease.release();
      }
    };
    const watcher = async () => {
      while (!stop) {
        bigAtFront = (await lockHolder(space, "head")) === bigName;
        await sleep(20);
      }
    };
    const churners = Array.from({ length: 8 }, (_, n) => churn(n));
    const watching = watcher();
    try {
      // La fila está en marcha: lugares que cambian de mano y chicas que esperan.
      await until(() => entries >= 8 && refusals >= 8);
      // La grande pide todo el tope. Pasados 200 ms de espera, pasa al frente de la fila. Hasta que
      // entre, ningún reloj decide nada: las chicas sueltan por los hechos de arriba, y si la
      // regla de pasar al frente se rompe, la grande no entra y la prueba acaba por el plazo de su
      // espera (la única medida de tiempo aquí, y solo corta lo que ya falló).
      const big = await acquireLease(cap, {
        adminUrl,
        cap,
        namespace: space,
        label: "la grande",
        starveAfterMs: 200,
        waitMs: 30_000,
      });
      bigInside = true;
      leases.push(big);
      // Entró con todos los lugares para ella.
      expect(await placesTaken(space)).toBe(cap);
      // Mientras está adentro, las chicas siguen pidiendo y esperando su turno: nadie entra.
      const refusalsInside = refusals;
      await until(() => refusals >= refusalsInside + 8);
      expect(entriesWhileBigInside).toBe(0);
      expect(await placesTaken(space)).toBe(cap);
      await big.release();
      bigInside = false;
      // Al soltar, las chicas siguen: nadie quedó trabado.
      const after = entries;
      await until(() => entries >= after + 3);
    } finally {
      stop = true;
      await Promise.all(churners);
      await watching;
    }
    expect(await placesTaken(space)).toBe(0);
  }, 60_000);

  it("una reserva más grande que el tope falla en seguida, con un error que lo dice", async () => {
    await expect(
      acquireLease(5, { adminUrl, cap: 4, namespace: namespace(), label: "la grande" }),
    ).rejects.toThrow(/la grande.*5 lugares.*4/);
    await expect(
      acquireLease(0, { adminUrl, cap: 4, namespace: namespace(), label: "la vacía" }),
    ).rejects.toThrow(ConnectionGateError);
  });

  it("si la espera se pasa de su plazo, el error dice quién tiene los lugares", async () => {
    const space = namespace();
    await take(4, space, 4, "duenio-de-los-lugares");
    await expect(
      acquireLease(1, { adminUrl, cap: 4, namespace: space, label: "la impaciente", waitMs: 400 }),
    ).rejects.toThrow(
      /la impaciente esperó.*mixto-test-gate:duenio-de-los-lugares: 4 \(sin hablar hace [\d.]+ s\)\. Tiene la admisión: nadie/,
    );
  });

  it("un tope que no deja margen en el servidor se rechaza con su motivo", async () => {
    await expect(
      acquireLease(1, {
        adminUrl,
        cap: 1000,
        namespace: namespace(),
        label: "el tope enorme",
      }),
    ).rejects.toThrow(/no cabe en este Postgres/);
    expect(DEFAULT_CONNECTION_CAP + MIN_HEADROOM).toBeLessThanOrEqual(97);
  });

  it("las llaves de la compuerta salen de un nombre y no chocan con las de las bases de prueba", () => {
    const keys = gateLockKeys();
    expect(keys.slot).not.toBe(keys.admission);
    expect(keys.slot).not.toBe(LOCK_NAMESPACE);
    expect(keys.admission).not.toBe(LOCK_NAMESPACE);
    expect(gateLockKeys("otro").slot).not.toBe(keys.slot);
  });

  it("al soltar, espera a que el servidor ya no tenga las conexiones del dueño", async () => {
    const space = namespace();
    const lease = await take(2, space, 4);
    const pg = new Client({
      connectionString: adminUrl,
      application_name: "prueba-compuerta-conexion",
    });
    clients.push(pg);
    await pg.connect();
    const pid = "processID" in pg && typeof pg.processID === "number" ? pg.processID : undefined;
    expect(typeof pid).toBe("number");
    const closing = pg.end();
    await lease.release(typeof pid === "number" ? [pid] : []);
    await closing;
    const probe = new Client({ connectionString: adminUrl });
    clients.push(probe);
    await probe.connect();
    const left = await probe.query("select 1 from pg_stat_activity where pid = $1", [pid]);
    expect(left.rowCount).toBe(0);
    await probe.end();
  });
});

describe("compuerta de conexiones: quien tiene la admisión se queda callado (ADR 0098)", () => {
  // Cada caso lanza un proceso hijo (que tarda en arrancar) y espera hechos de la base, no relojes:
  // el plazo de 60 s es el tope de la prueba, no lo que se mide. El plazo de la admisión (`stallMs`)
  // es de 500 ms para no esperar de más, y la prueba pasa igual con la máquina lenta: quien pierde
  // el turno por tardar vuelve a la fila.
  const STALL_MS = 500;

  it("un proceso detenido con la admisión no deja afuera a los demás: la base se la quita sola", async () => {
    const space = namespace();
    const cap = 6;
    const { child, occupant } = await stoppedHead(space, cap, 4, STALL_MS);
    // Se sueltan todos los lugares, y el detenido sigue con la admisión: nadie lo mata.
    await occupant.release();
    expect(await placesTaken(space)).toBe(0);
    const entered = await acquireLease(cap, {
      adminUrl,
      cap,
      namespace: space,
      label: "la que entra",
      stallMs: STALL_MS,
      // Falla con el motivo, y no cuelga 15 minutos, si la admisión no se suelta sola.
      waitMs: 45_000,
    });
    leases.push(entered);
    expect(await placesTaken(space)).toBe(cap);
    expect(child.lines).not.toContain("listo");
    expect(child.process.exitCode).toBeNull();
    // La reserva que entró no arrastra el plazo del turno: la conexión queda sin plazo.
    const shown = await entered.client.query<{ idle_in_transaction_session_timeout: string }>(
      "show idle_in_transaction_session_timeout",
    );
    expect(shown.rows[0]?.idle_in_transaction_session_timeout).toBe("0");
    expect(await lockHolder(space, "admission")).toBeNull();
    expect(await lockHolder(space, "head")).toBeNull();
  }, 60_000);

  it("el que estaba detenido, al despertar, se entera, vuelve a la fila y no entra de más", async () => {
    const space = namespace();
    const cap = 6;
    const { child, occupant } = await stoppedHead(space, cap, 4, STALL_MS);
    await occupant.release();
    const entered = await acquireLease(cap, {
      adminUrl,
      cap,
      namespace: space,
      label: "la que entra",
      stallMs: STALL_MS,
      waitMs: 45_000,
    });
    leases.push(entered);

    // Despierta con una conexión que la base ya cerró: lo cuenta y vuelve a pedir su reserva.
    const before = child.lines.length;
    child.process.kill("SIGCONT");
    await until(() =>
      child.lines.slice(before).some((line) => line.includes("perdió la conexión")),
    );
    expect(child.lines).not.toContain("listo");
    expect(child.process.exitCode).toBeNull();
    // Nunca hubo más de los lugares del tope, y todos son de quien entró.
    expect(await placesTaken(space)).toBe(cap);

    // Cuando los lugares se sueltan, entra: con una reserva de verdad, y entra solo él.
    await entered.release();
    await until(() => child.lines.includes("listo"));
    expect(await placesTaken(space)).toBe(4);
  }, 60_000);

  it("mientras espera, el aviso y el error nombran a quien tiene la admisión", async () => {
    const space = namespace();
    const cap = 6;
    await take(cap, space, cap, "los-que-llenan");
    // Un primero de la fila que está vivo y sigue hablando: tiene la admisión, no está detenido.
    const child = startChild(space, cap, 4, { starveAfterMs: 0 });
    const name = `${GATE_APPLICATION_NAME}:hijo-de-prueba`;
    await untilArmed(
      async () => (await lockHolder(space, "admission")) === name,
      "el hijo vivo no llegó a tener la admisión",
    );

    const waits: string[] = [];
    await expect(
      acquireLease(1, {
        adminUrl,
        cap,
        namespace: space,
        label: "la que espera",
        waitMs: 400,
        starveAfterMs: 60_000,
        onWait: (reason) => waits.push(reason),
      }),
    ).rejects.toThrow(
      new RegExp(
        `Tienen lugares: ${GATE_APPLICATION_NAME}:los-que-llenan: ${cap} \\(sin hablar hace [\\d.]+ s\\)\\. Tiene la admisión: ${name}`,
      ),
    );
    expect(waits.some((reason) => reason.includes(`otro proceso tiene la admisión: ${name}`))).toBe(
      true,
    );
    expect(child.lines).not.toContain("listo");
  }, 60_000);

  it("un plazo de la admisión que no es un entero desde 1 se rechaza con su motivo", async () => {
    for (const stallMs of [0, 1.5, -1]) {
      await expect(
        acquireLease(1, { adminUrl, cap: 4, namespace: namespace(), label: "el plazo", stallMs }),
      ).rejects.toThrow(/El plazo de la admisión de el plazo.*entero de milisegundos desde 1/);
    }
  });
});

describe("compuerta de conexiones: que los casos se armen (ADR 0102)", () => {
  it("un caso que no puede armarse falla diciendo por qué, no pasa sin probar nada", async () => {
    // El hijo no pasa al frente de la fila (espera mucho antes de hacerlo): nunca tiene la admisión
    // con el "primero", así que el caso no se arma. El límite de 1,5 s solo decide cuándo se rinde.
    await expect(
      stoppedHead(namespace(), 6, 4, 500, {
        child: { starveAfterMs: 1 << 30 },
        armLimitMs: 1500,
      }),
    ).rejects.toThrow(/el caso no se armó: el hijo no llegó a tener la admisión y el "primero"/);
  }, 60_000);

  it("la comprobación de después de detenerlo dice qué faltaba: la admisión, el primero o los lugares", async () => {
    const space = namespace();
    const cap = 4;
    // Nadie tiene nada: falta la admisión.
    expect(await unarmedReason(space, cap, { lines: [] })).toMatch(/no tenía la admisión.*nadie/);
    // Con el tope lleno y un hijo detenido con ambas cosas, el caso está armado. La base le quita la
    // admisión a quien lleva callado `stallMs`: aquí no tiene que pasar nunca (el hijo se mata al
    // final del archivo), así que el plazo es de una hora y no de medio segundo. Con 500 ms, las
    // dos comprobaciones de abajo dependían de que la máquina las alcanzara antes de que la base lo
    // cortara, y con la máquina cargada daban rojo (2 de 20 corridas).
    const armed = await stoppedHead(space, cap, 2, 3_600_000);
    expect(await unarmedReason(space, cap, armed.child)).toBeNull();
    // Si el hijo ya había entrado, no estaba esperando.
    expect(await unarmedReason(space, cap, { ...armed.child, lines: ["listo"] })).toMatch(
      /ya había entrado/,
    );
    // Si quien llena el tope soltó sus lugares, el caso ya no es el mismo.
    await armed.occupant.release();
    expect(await unarmedReason(space, cap, armed.child)).toMatch(/quien llena el tope tenía 0/);
  }, 60_000);
});

describe("compuerta de conexiones: el aviso de quien espera (ADR 0102)", () => {
  it("avisa al empezar a esperar y después cada vez más espaciado, sin llenar la salida", async () => {
    let clock = 1_000;
    const lines: string[] = [];
    const notifier = waitNotifier({
      label: "src/el-archivo.test.ts",
      size: 9,
      describe: async () => "quien-tiene-lugares: 72. Tiene la admisión: nadie",
      write: (line) => lines.push(line),
      now: () => clock,
    });
    const tick = async (afterMs: number, reason: string) => {
      clock += afterMs;
      notifier.onWait(reason);
      await notifier.idle();
    };
    await tick(0, "primero");
    // Los intentos siguientes (cada 100 a 800 ms) no repiten el aviso.
    for (let i = 0; i < 50; i += 1) await tick(500, `intento ${i}`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "src/el-archivo.test.ts espera su reserva de 9 lugares desde hace 0 s",
    );
    expect(lines[0]).toContain("quien-tiene-lugares: 72. Tiene la admisión: nadie");
    // Pasado el primer espacio, sale el segundo; el siguiente espacio es el doble.
    await tick(DEFAULT_NOTICE_MS, "segundo");
    expect(lines).toHaveLength(2);
    await tick(DEFAULT_NOTICE_MS, "no todavía");
    expect(lines).toHaveLength(2);
    await tick(DEFAULT_NOTICE_MS, "tercero");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain("tercero");
    // El espacio no pasa del tope aunque la espera sea larguísima.
    for (let i = 0; i < 6; i += 1) await tick(MAX_NOTICE_MS, "larga");
    const before = lines.length;
    await tick(MAX_NOTICE_MS - 1, "antes del tope");
    expect(lines).toHaveLength(before);
    await tick(1, "en el tope");
    expect(lines).toHaveLength(before + 1);
  });

  it("si no se puede leer quién tiene los lugares, el aviso sale igual con su motivo", async () => {
    const lines: string[] = [];
    const notifier = waitNotifier({
      label: "x",
      size: 2,
      describe: () => Promise.reject(new Error("sin base")),
      write: (line) => lines.push(line),
      now: () => 0,
    });
    notifier.onWait("el motivo");
    await notifier.idle();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("el motivo");
    expect(lines[0]).toContain("no se pudo leer");
  });

  it("en una corrida real, quien espera avisa quién tiene los lugares y quién la admisión", async () => {
    const space = namespace();
    const cap = 6;
    await take(cap, space, cap, "los-que-llenan");
    // Un primero de la fila vivo (tiene la admisión) y otro hijo que espera detrás, con el mismo
    // aviso que da cada archivo de pruebas (`acquireLeaseWithNotices`), cada 1 ms para no esperar.
    const first = startChild(space, cap, 4, { starveAfterMs: 0 });
    const name = `${GATE_APPLICATION_NAME}:hijo-de-prueba`;
    await untilArmed(
      async () => (await lockHolder(space, "admission")) === name,
      "el primero de la fila no llegó a tener la admisión",
    );
    const waiting = startChild(space, cap, 1, { starveAfterMs: 1 << 30, noticeMs: 1 });
    const notices = () => waiting.lines.filter((line) => line.startsWith("aviso|"));
    // El aviso sale al empezar a esperar y vuelve a salir después: es periódico, no uno solo.
    await untilArmed(() => notices().length >= 2, "el que espera no avisó dos veces");
    for (const line of notices().slice(0, 2)) {
      expect(line).toContain("hijo-de-prueba espera su reserva de 1 lugares");
      expect(line).toContain(`${GATE_APPLICATION_NAME}:los-que-llenan: ${cap}`);
      expect(line).toContain(`Tiene la admisión: ${name}`);
    }
    expect(waiting.lines).not.toContain("listo");
    expect(first.lines).not.toContain("listo");
  }, 60_000);
});

describe("compuerta de conexiones: el conteo de cada archivo", () => {
  // Estas pruebas provocan a propósito el aviso que el conteo escribe en la salida de errores.
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Corre `work` con otro presupuesto puesto, y deja el del archivo como estaba. */
  async function withBudget<T>(
    budget: ConnectionBudget | null,
    work: () => Promise<T>,
  ): Promise<T> {
    const before = activeBudget();
    setActiveBudget(budget);
    try {
      return await work();
    } finally {
      setActiveBudget(before);
    }
  }

  it("una conexión de más da un error que nombra el archivo, y no espera lugares", async () => {
    const budget = new ConnectionBudget("src/el-archivo-de-prueba.test.ts", 2, 100);
    await withBudget(budget, async () => {
      const opened = [
        new Client({ connectionString: adminUrl }),
        new Client({ connectionString: adminUrl }),
      ];
      for (const client of opened) await client.connect();
      const extra = new Client({ connectionString: adminUrl });
      const started = Date.now();
      await expect(extra.connect()).rejects.toThrow(ConnectionBudgetError);
      await expect(new Client({ connectionString: adminUrl }).connect()).rejects.toThrow(
        /src\/el-archivo-de-prueba\.test\.ts.*reserva es de 2.*ADR 0086/,
      );
      expect(Date.now() - started).toBeLessThan(5000);
      expect(budget.peak).toBe(2);
      await Promise.all(opened.map((client) => client.end()));
    });
  });

  it("el exceso queda anotado aunque quien lo pidió se trague el error", async () => {
    const budget = new ConnectionBudget("src/el-que-calla.test.ts", 1, 50);
    await withBudget(budget, async () => {
      const first = new Client({ connectionString: adminUrl });
      await first.connect();
      await new Client({ connectionString: adminUrl }).connect().catch(() => {});
      expect(budget.violations).toHaveLength(1);
      expect(budget.violations[0]).toMatch(/src\/el-que-calla\.test\.ts.*reserva es de 1/);
      await first.end();
    });
  });

  it("una conexión que acaba de cerrarse deja su lugar a la siguiente sin fallar", async () => {
    const budget = new ConnectionBudget("src/otro.test.ts", 1, 3000);
    await withBudget(budget, async () => {
      const first = new Client({ connectionString: adminUrl });
      await first.connect();
      const second = new Client({ connectionString: adminUrl });
      // Pide su lugar con el primero todavía abierto; entra cuando el primero termina de cerrar.
      const opening = second.connect();
      await sleep(50);
      expect(budget.open).toBe(1);
      await first.end();
      await opening;
      expect(budget.open).toBe(1);
      await second.end();
      expect(budget.peak).toBe(1);
    });
  });

  it("una conexión sin reserva falla con un error que dice qué falta, o por qué se perdió", async () => {
    await withBudget(null, async () => {
      await expect(new Client({ connectionString: adminUrl }).connect()).rejects.toThrow(
        /sin reserva.*compuerta de conexiones/,
      );
      setActiveBudget(null, "la reserva de un archivo se perdió (se cortó la red)");
      await expect(new Client({ connectionString: adminUrl }).connect()).rejects.toThrow(
        /sin reserva: la reserva de un archivo se perdió \(se cortó la red\)/,
      );
      expect(unreservedConnections()).toHaveLength(2);
    });
    // Lo anotado de la prueba no puede hacer fallar a este archivo al terminar.
    forgetUnreservedConnections();
  });

  it("una conexión que no llega a abrirse devuelve su lugar", async () => {
    const budget = new ConnectionBudget("src/tercero.test.ts", 1, 100);
    await withBudget(budget, async () => {
      const broken = new Client({
        connectionString: "postgres://postgres:malaclave@localhost:1/nada",
      });
      await expect(broken.connect()).rejects.toThrow();
      expect(budget.open).toBe(0);
      const good = new Client({ connectionString: adminUrl });
      await good.connect();
      await good.end();
    });
  });
});
