/**
 * El conteo de conexiones de cada proceso de pruebas (ADR 0086). Un solo punto de paso: el
 * `connect` de `pg.Client`, por donde pasan todas las conexiones de la corrida (los pools de
 * `pg.Pool`, `createDatabase`, el pool de lectura del almacén, los clientes sueltos de una prueba).
 * Hay una sola versión de `pg` en el repo, así que es el mismo módulo para todos.
 *
 * Cada archivo de pruebas tiene una reserva de lugares (`test-gate.ts`) y un presupuesto de
 * conexiones igual a ella, menos el lugar de la conexión de la reserva. Si el archivo pide una más
 * de las que tiene, **el error se ve y nombra el archivo**: no espera lugares nuevos a mitad de
 * camino, porque esperar con lugares ya tomados es lo que puede trabar a todos (ADR 0086).
 *
 * Lo único que espera es lo propio: una conexión que ya se cerró (su `end` todavía no llegó) deja
 * su lugar a la siguiente en milisegundos, y un pool que cierra una conexión y abre otra pasa por
 * ahí. Esa espera es corta y no depende de nadie más.
 *
 * Este archivo solo lo usa el código de pruebas.
 */
import { Client } from "pg";
import { ConnectionGateError, isGateClient } from "./test-gate";

/** Cuánto espera una conexión nueva a que una propia ya cerrada deje su lugar, antes de fallar. */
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

/** Lo que un archivo de pruebas puede tener abierto a la vez. */
export class ConnectionBudget {
  private inUse = 0;
  private peakInUse = 0;
  private readonly waiters: Waiter[] = [];
  private readonly pids = new Set<number>();
  private readonly overruns: string[] = [];

  constructor(
    /** Quién es: el archivo de pruebas, para los mensajes. */
    readonly label: string,
    /** Cuántas conexiones puede tener abiertas a la vez. */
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
   * Cada vez que el archivo pidió más de lo que reservó. Queda anotado aunque quien llamó se trague
   * el error (un `catch` vacío, un pool que lo convierte en otro error): el arranque falla el
   * archivo con esto al terminar.
   */
  get violations(): readonly string[] {
    return this.overruns;
  }

  /** Los procesos del servidor que abrió este archivo, para esperar a que se vayan al soltar. */
  backendPids(): number[] {
    return [...this.pids];
  }

  noteBackend(pid: number | null | undefined): void {
    if (typeof pid === "number" && pid > 0) this.pids.add(pid);
  }

  /** Toma un lugar y devuelve cómo soltarlo (una sola vez). */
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

  /** Espera a que alguien suelte un lugar; `false` si pasó el tiempo sin que pasara. */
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
 * El presupuesto del archivo que corre ahora en este proceso (`null`: no hay reserva). Vive en
 * `globalThis`: si el módulo se cargara dos veces, las dos copias hablan del mismo `connect`.
 */
interface CounterState {
  active: ConnectionBudget | null;
  installed: boolean;
  /** Por qué no hay presupuesto: la reserva se perdió, o ya se soltó. `null`: nunca hubo. */
  inactiveReason: string | null;
  /** Conexiones que se pidieron sin reserva (quedan anotadas aunque quien pidió se trague el error). */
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

/** Borra lo anotado: solo para las pruebas de la compuerta, que piden sin reserva a propósito. */
export function forgetUnreservedConnections(): void {
  counterState().unreserved.length = 0;
}

/** Las conexiones que se pidieron sin reserva en este proceso. */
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

/** Pone el conteo en el `connect` de `pg.Client`. Se puede llamar más de una vez. */
export function installConnectionCounter(): void {
  const state = counterState();
  if (state.installed) return;
  state.installed = true;
  Client.prototype.connect = gatedConnect;
}
