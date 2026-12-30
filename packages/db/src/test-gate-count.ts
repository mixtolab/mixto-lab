/**
 * The connection count of each test process (ADR 0086). A single choke point: the `connect` of
 * `pg.Client`, through which all the connections of the run go (the `pg.Pool` pools,
 * `createDatabase`, the store's read pool, the loose clients of a test). There is a single version
 * of `pg` in the repo, so it is the same module for everyone.
 *
 * Each test file has a reservation of slots (`test-gate.ts`) and a connection budget equal to it,
 * minus the slot of the reservation connection. If the file asks for one more than it has, **the
 * error shows and names the file**: it does not wait for new slots halfway, because waiting with
 * slots already taken is what can deadlock everyone (ADR 0086).
 *
 * The only thing it waits for is its own: a connection that already closed (its `end` has not
 * arrived yet) leaves its slot to the next in milliseconds, and a pool that closes one connection
 * and opens another goes through there. That wait is short and depends on nobody else.
 *
 * This file is only used by test code.
 */
import { Client } from "pg";
import { ConnectionGateError, isGateClient } from "./test-gate";

/**
 * How long a new connection waits for one of its own, already closed, to leave its slot, before
 * failing.
 */
export const DEFAULT_GRACE_MS = 1500;

export class ConnectionBudgetError extends ConnectionGateError {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionBudgetError";
  }
}

interface Waiter {
  wake(): void;
}

/** What a test file may have open at once. */
export class ConnectionBudget {
  private inUse = 0;
  private peakInUse = 0;
  private readonly waiters: Waiter[] = [];
  private readonly pids = new Set<number>();
  private readonly overruns: string[] = [];

  constructor(
    /** Who it is: the test file, for the messages. */
    readonly label: string,
    /** How many connections it may have open at once. */
    readonly limit: number,
    private readonly graceMs: number = DEFAULT_GRACE_MS,
  ) {}

  get peak(): number {
    return this.peakInUse;
  }

  get open(): number {
    return this.inUse;
  }

  /**
   * Each time the file asked for more than it reserved. It is noted even if the caller swallows the
   * error (an empty `catch`, a pool that turns it into another error): the setup fails the file
   * with this on finishing.
   */
  get violations(): readonly string[] {
    return this.overruns;
  }

  /** The server processes this file opened, to wait for them to leave on releasing. */
  backendPids(): number[] {
    return [...this.pids];
  }

  noteBackend(pid: number | null | undefined): void {
    if (typeof pid === "number" && pid > 0) this.pids.add(pid);
  }

  /** Takes a slot and returns how to release it (only once). */
  async reserve(): Promise<() => void> {
    const deadline = Date.now() + this.graceMs;
    while (this.inUse >= this.limit) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || !(await this.waitForRelease(remaining))) {
        const message =
          `${this.label} abrió la conexión ${this.limit + 1} y su reserva es de ${this.limit}. ` +
          "No espera más lugares: con lugares tomados, esperar por otros puede trabar a toda la corrida. " +
          "Cierre antes las conexiones que no usa, o suba la reserva de este archivo en el " +
          "`vitest.config.ts` de su paquete (`connectionGate`, `files`). Ver el ADR 0086.";
        if (!this.overruns.includes(message)) this.overruns.push(message);
        console.error(`[mixto test] ${message}`);
        throw new ConnectionBudgetError(message);
      }
    }
    this.inUse += 1;
    this.peakInUse = Math.max(this.peakInUse, this.inUse);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.inUse -= 1;
      this.waiters.shift()?.wake();
    };
  }

  /** Waits for someone to release a slot; `false` if the time passed without it happening. */
  private waitForRelease(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        wake: () => {
          clearTimeout(timer);
          resolve(true);
        },
      };
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        resolve(false);
      }, ms);
      this.waiters.push(waiter);
    });
  }
}

/**
 * The budget of the file running now in this process (`null`: there is no reservation). It lives in
 * `globalThis`: if the module were loaded twice, both copies talk about the same `connect`.
 */
interface CounterState {
  active: ConnectionBudget | null;
  installed: boolean;
  /**
   * Why there is no budget: the reservation was lost, or was already released. `null`: there never
   * was one.
   */
  inactiveReason: string | null;
  /**
   * Connections requested without a reservation (they are noted even if whoever asked swallows the
   * error).
   */
  unreserved: string[];
}
const STATE_KEY = Symbol.for("mixto.testGate.counter");
function counterState(): CounterState {
  const holder = globalThis as unknown as Record<symbol, CounterState | undefined>;
  let state = holder[STATE_KEY];
  if (!state) {
    state = { active: null, installed: false, inactiveReason: null, unreserved: [] };
    holder[STATE_KEY] = state;
  }
  return state;
}

export function setActiveBudget(budget: ConnectionBudget | null, inactiveReason?: string): void {
  const state = counterState();
  state.active = budget;
  state.inactiveReason = budget === null ? (inactiveReason ?? null) : null;
}

/** Erases what was noted: only for the gate tests, which ask without a reservation on purpose. */
export function forgetUnreservedConnections(): void {
  counterState().unreserved.length = 0;
}

/** The connections requested without a reservation in this process. */
export function unreservedConnections(): readonly string[] {
  return counterState().unreserved;
}

export function activeBudget(): ConnectionBudget | null {
  return counterState().active;
}

type ConnectCallback = ((err: Error) => void) | ((err: null, client: Client) => void);
type AnyCallback = (error: Error | null, client?: Client) => void;
const originalConnect = Client.prototype.connect;

function gatedConnect(this: Client): Promise<Client>;
function gatedConnect(this: Client, callback: ConnectCallback): void;
function gatedConnect(this: Client, callback?: ConnectCallback): Promise<Client> | undefined {
  const done = (async () => {
    let release: (() => void) | null = null;
    const active = counterState().active;
    if (!isGateClient(this)) {
      if (active === null) {
        const state = counterState();
        const message =
          "Una prueba abrió una conexión a la base sin reserva: " +
          (state.inactiveReason ??
            "el archivo no pasó por la compuerta de conexiones (`setupFiles` de la configuración de " +
              "Vitest de su paquete)") +
          ". Ver el ADR 0086.";
        if (!state.unreserved.includes(message)) state.unreserved.push(message);
        console.error(`[mixto test] ${message}`);
        throw new ConnectionGateError(message);
      }
      release = await active.reserve();
      this.once("end", release);
    }
    try {
      await new Promise<void>((resolve, reject) => {
        originalConnect.call(this, (error: Error | null | undefined) => {
          if (error) reject(error);
          else resolve();
        });
      });
      if ("processID" in this && typeof this.processID === "number")
        active?.noteBackend(this.processID);
    } catch (error) {
      release?.();
      throw error;
    }
    return this;
  })();
  if (callback === undefined) return done;
  const respond = callback as AnyCallback;
  done.then(
    (client) => respond(null, client),
    (error: Error) => respond(error),
  );
  return undefined;
}

/** Puts the count on the `connect` of `pg.Client`. It can be called more than once. */
export function installConnectionCounter(): void {
  const state = counterState();
  if (state.installed) return;
  state.installed = true;
  Client.prototype.connect = gatedConnect;
}
