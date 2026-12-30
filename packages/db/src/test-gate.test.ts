/**
 * The test connection gate (ADR 0086), against the real test Postgres.
 *
 * Each case uses its own key space and a small cap, so as not to spend slots of the real run. The
 * gate's connections are outside the file's budget (they are of another reservation): their margin
 * is declared in this package's Vitest configuration.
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
 * How many slots of the space someone has taken, or only the `holder` connection, looked at from
 * another connection. With a reservation waiting, the total is not fixed: each of its attempts
 * takes the free slots for an instant and, if they are not enough, releases them.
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

/** The number with which the server knows an already open connection. */
function backendOf(client: Client): number {
  if ("processID" in client && typeof client.processID === "number") return client.processID;
  throw new Error("la conexión no tiene número de proceso: no está abierta");
}

/** Who holds today a transaction lock of the space (admission or the "first"), if anyone. */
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

/** Waits for a fact (not a time): looks again until it holds. The limit is the test's. */
async function until(fact: () => Promise<boolean> | boolean): Promise<void> {
  while (!(await fact())) await sleep(20);
}

interface Child {
  readonly process: ChildProcess;
  /** Each line the child wrote to its output, in order. */
  readonly lines: string[];
}

/**
 * Launches the gate child and gathers what it reports. It does not wait for it to get in: each test looks
 * at that.
 */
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

/** Stops the child with `SIGSTOP` and waits for the system to say it is stopped (state `T`). */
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

/**
 * The most waited for a case to be set up before saying it was not set up (it fails, it does not pass
 * empty).
 */
const ARM_LIMIT_MS = 50_000;

/**
 * Waits for a fact that sets up the case to hold; if it does not hold within the limit, the case was
 * not set up and it says so. The limit is not measured: it only decides when a test that cannot be
 * set up stops waiting and fails with its reason, instead of using up its deadline with an
 * unexplained "timed out".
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
 * Why a child stopped with admission and the "first" is not as the case needs, or `null` if it is.
 * It is looked at **after** stopping it: the child had admission and the "first" when it was stopped
 * (if the database took them away before the system stopped it, it no longer has them), it has not
 * got in yet and whoever fills the cap still has their slots.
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
 * A child that moved to the front of the queue (with admission and the "first") while another holds all
 * the slots, and that is left stopped with them in hand. Returns the child and who holds the slots.
 *
 * If the case is not set up, it fails saying so; it never returns an empty case. If the database took
 * admission from the child before the system stopped it (the machine froze it longer than the
 * deadline), it wakes it and sets it up again: that is the only retry, and the case is checked each
 * time.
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
    // It already tried and did not get in (1 of the 2 it asks for is left), and it keeps not
    // failing.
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
    // A half attempt: it took the free slot and has not released it yet.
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
    // The child dies suddenly: without `release`, without notice, without a deadline to meet.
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
    // If the big one is the first in the queue (it has the "first" lock, which only whoever moved to
    // the front takes): the small ones no longer get in. Admission does not serve for this, because
    // each ordinary attempt also takes it, for a few milliseconds.
    let bigAtFront = false;
    let stop = false;
    // What the small ones report, to wait for facts and not times.
    let held = 0;
    let entries = 0;
    let refusals = 0;
    let entriesWhileBigInside = 0;
    // A small one releases its slot only when the cap is full and the one released before was
    // already replaced by another that was waiting, or when the big one is already at the front (or
    // the test is over). That way there is never more than one free slot at once: without the rule
    // of moving to the front, the big one cannot gather the whole cap. There are no clock pauses in
    // the queue.
    let handedOff = 0;
    const mayRelease = () => {
      if (stop || bigAtFront) return true;
      if (held >= fits && entries > handedOff) {
        handedOff = entries;
        return true;
      }
      return false;
    };
    // Eight asking for 2 again and again: there is always one waiting for the slot another
    // releases.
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
      // The queue is running: slots changing hands and small ones waiting.
      await until(() => entries >= 8 && refusals >= 8);
      // The big one asks for the whole cap. After 200 ms of waiting, it moves to the front of the
      // queue. Until it gets in, no clock decides anything: the small ones release by the facts
      // above, and if the rule of moving to the front breaks, the big one does not get in and the
      // test ends by the deadline of its wait (the only measure of time here, and it only cuts what
      // already failed).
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
      // It got in with all the slots for itself.
      expect(await placesTaken(space)).toBe(cap);
      // While it is inside, the small ones keep asking and waiting their turn: nobody gets in.
      const refusalsInside = refusals;
      await until(() => refusals >= refusalsInside + 8);
      expect(entriesWhileBigInside).toBe(0);
      expect(await placesTaken(space)).toBe(cap);
      await big.release();
      bigInside = false;
      // On releasing, the small ones go on: nobody was left stuck.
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
  // Each case launches a child process (which takes a while to start) and waits for database facts,
  // not clocks: the 60 s deadline is the test cap, not what is measured. The admission deadline
  // (`stallMs`) is 500 ms so as not to wait too much, and the test passes just the same with a slow
  // machine: whoever loses the turn for taking long goes back to the queue.
  const STALL_MS = 500;

  it("un proceso detenido con la admisión no deja afuera a los demás: la base se la quita sola", async () => {
    const space = namespace();
    const cap = 6;
    const { child, occupant } = await stoppedHead(space, cap, 4, STALL_MS);
    // All the slots are released, and the stopped one keeps admission: nobody kills it.
    await occupant.release();
    expect(await placesTaken(space)).toBe(0);
    const entered = await acquireLease(cap, {
      adminUrl,
      cap,
      namespace: space,
      label: "la que entra",
      stallMs: STALL_MS,
      // It fails with the reason, and does not hang 15 minutes, if admission is not released on its
      // own.
      waitMs: 45_000,
    });
    leases.push(entered);
    expect(await placesTaken(space)).toBe(cap);
    expect(child.lines).not.toContain("listo");
    expect(child.process.exitCode).toBeNull();
    // The reservation that got in does not drag the turn deadline along: the connection is left
    // without a deadline.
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

    // It wakes with a connection the database already closed: it reports it and asks for its
    // reservation again.
    const before = child.lines.length;
    child.process.kill("SIGCONT");
    await until(() =>
      child.lines.slice(before).some((line) => line.includes("perdió la conexión")),
    );
    expect(child.lines).not.toContain("listo");
    expect(child.process.exitCode).toBeNull();
    // There were never more than the cap's slots, and all belong to whoever got in.
    expect(await placesTaken(space)).toBe(cap);

    // When the slots are released, it gets in: with a real reservation, and only it gets in.
    await entered.release();
    await until(() => child.lines.includes("listo"));
    expect(await placesTaken(space)).toBe(4);
  }, 60_000);

  it("mientras espera, el aviso y el error nombran a quien tiene la admisión", async () => {
    const space = namespace();
    const cap = 6;
    await take(cap, space, cap, "los-que-llenan");
    // A first of the queue that is alive and still talking: it holds admission, it is not stopped.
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
    // The child does not move to the front of the queue (it waits long before doing so): it never
    // holds admission with the "first", so the case is not set up. The 1.5 s limit only decides
    // when it gives up.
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
    // Nobody has anything: admission is missing.
    expect(await unarmedReason(space, cap, { lines: [] })).toMatch(/no tenía la admisión.*nadie/);
    // With the cap full and a child stopped with both things, the case is set up. The database takes
    // admission from whoever has been silent for `stallMs`: here it must never happen (the child is
    // killed at the end of the file), so the deadline is an hour and not half a second. With 500 ms,
    // the two checks below depended on the machine reaching them before the database cut it, and
    // with the machine loaded they went red (2 of 20 runs).
    const armed = await stoppedHead(space, cap, 2, 3_600_000);
    expect(await unarmedReason(space, cap, armed.child)).toBeNull();
    // If the child had already got in, it was not waiting.
    expect(await unarmedReason(space, cap, { ...armed.child, lines: ["listo"] })).toMatch(
      /ya había entrado/,
    );
    // If whoever fills the cap released their slots, the case is no longer the same.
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
    // The following attempts (every 100 to 800 ms) do not repeat the notice.
    for (let i = 0; i < 50; i += 1) await tick(500, `intento ${i}`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "src/el-archivo.test.ts espera su reserva de 9 lugares desde hace 0 s",
    );
    expect(lines[0]).toContain("quien-tiene-lugares: 72. Tiene la admisión: nadie");
    // Past the first gap, the second comes out; the next gap is double.
    await tick(DEFAULT_NOTICE_MS, "segundo");
    expect(lines).toHaveLength(2);
    await tick(DEFAULT_NOTICE_MS, "no todavía");
    expect(lines).toHaveLength(2);
    await tick(DEFAULT_NOTICE_MS, "tercero");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain("tercero");
    // The gap does not exceed the cap even if the wait is very long.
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
    // A live first of the queue (it holds admission) and another child waiting behind, with the
    // same notice each test file gives (`acquireLeaseWithNotices`), every 1 ms so as not to wait.
    const first = startChild(space, cap, 4, { starveAfterMs: 0 });
    const name = `${GATE_APPLICATION_NAME}:hijo-de-prueba`;
    await untilArmed(
      async () => (await lockHolder(space, "admission")) === name,
      "el primero de la fila no llegó a tener la admisión",
    );
    const waiting = startChild(space, cap, 1, { starveAfterMs: 1 << 30, noticeMs: 1 });
    const notices = () => waiting.lines.filter((line) => line.startsWith("aviso|"));
    // The notice comes out on starting to wait and comes out again later: it is periodic, not a
    // single one.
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
  // These tests deliberately provoke the notice the count writes to the error output.
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Runs `work` with another budget set, and leaves the file's as it was. */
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
      // Asks for its slot with the first still open; it gets in when the first finishes closing.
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
    // What the test noted cannot make this file fail on finishing.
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
