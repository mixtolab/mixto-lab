/**
 * Los plazos del pool en las pruebas, sin reloj (punto 3; ADR 0115).
 *
 * Una prueba del plazo de una sentencia o de una conexión necesita que algo no responda, y que el
 * plazo lo corte. Con un plazo corto de verdad (300 ms), todo lo sano que la prueba hace por el
 * mismo pool (abrir la conexión, `begin`, un `insert`, `select 1`) corre contra ese plazo, y un
 * proceso ocupado un rato lo corta: al volver Node atiende primero el reloj y después la red, así
 * que una sentencia que ya había respondido se da por vencida. Dos sentencias de una misma
 * transacción comparten además el plazo de la conexión, así que lo sano no se puede apartar de lo
 * que se traba con un alcance distinto.
 *
 * Esto separa las dos cosas. Quien lo usa le da al pool plazos que ningún reloj real alcanza (horas)
 * y le dice al reloj de aquí cuáles son: los relojes que el pool arma con esos plazos no corren,
 * quedan guardados. Lo sano nunca los dispara, por lenta que esté la máquina. Lo que no responde
 * (el intermediario trabado, `startStallingProxy`) espera a que la prueba suelte su plazo
 * (`fire`), después de ver (`armed`) que el pool lo armó con el plazo que la regla manda. Así la
 * prueba mira la regla (qué plazo lleva cada sentencia) y no cuánto tarda.
 *
 * Solo toma los relojes cuyo plazo es uno de los que se le dieron: el resto de los relojes del
 * proceso (los de Vitest, los del pool que no son de estos plazos) pasa tal cual. Cada plazo tiene
 * que ser un número que ningún otro reloj de la prueba use.
 *
 * Este archivo solo lo usa el código de pruebas.
 */

/** Un reloj armado con uno de los plazos controlados, que todavía no corrió ni se canceló. */
interface Armed {
  readonly ms: number;
  readonly run: () => void;
}

export interface DeadlineClock {
  /** Los plazos de los relojes armados ahora, del más viejo al más nuevo. */
  pending(): number[];
  /** Todos los plazos que se armaron desde el último `forget`, también los que ya se cancelaron. */
  history(): number[];
  /** Olvida lo armado hasta ahora (la historia y los relojes pendientes). */
  forget(): void;
  /**
   * Espera el hecho de que haya algún reloj armado y devuelve sus plazos. Sin límite de tiempo: lo
   * corta el plazo de la prueba, que se acaba si lo que la prueba espera nunca ocurre.
   */
  armed(): Promise<number[]>;
  /**
   * Lo mismo, hasta que los plazos armados cumplan `fact`. Para cuando el pool arma otros relojes
   * antes del de la sentencia (pedir una conexión arma el suyo y lo cancela al obtenerla).
   */
  until(fact: (pending: number[]) => boolean): Promise<number[]>;
  /** Suelta el plazo de todos los relojes armados con `ms`, como si hubiera pasado. */
  fire(ms: number): number;
  /** Devuelve los relojes de verdad. */
  restore(): void;
}

/** Algo que `clearTimeout` y los que miran el reloj (`unref`) aceptan como si fuera de Node. */
class HeldTimer {
  unref(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  hasRef(): boolean {
    return true;
  }
  refresh(): this {
    return this;
  }
  [Symbol.toPrimitive](): number {
    return -1;
  }
}

export function controlDeadlines(limits: readonly number[]): DeadlineClock {
  const controlled = new Set(limits);
  if (controlled.size === 0 || limits.some((ms) => !Number.isSafeInteger(ms) || ms < 1_000)) {
    throw new TypeError("controlDeadlines: pass whole numbers of at least 1000 ms");
  }
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const pending = new Map<HeldTimer, Armed>();
  let history: number[] = [];

  const set = (handler: unknown, ms?: number, ...args: unknown[]): unknown => {
    if (ms === undefined || !controlled.has(ms) || typeof handler !== "function") {
      return Reflect.apply(realSet, globalThis, [handler, ms, ...args]);
    }
    const timer = new HeldTimer();
    history.push(ms);
    pending.set(timer, { ms, run: () => Reflect.apply(handler, undefined, args) });
    return timer;
  };
  const clear = (timer: unknown): void => {
    if (timer instanceof HeldTimer) {
      pending.delete(timer);
      return;
    }
    Reflect.apply(realClear, globalThis, [timer]);
  };
  globalThis.setTimeout = set as unknown as typeof setTimeout;
  globalThis.clearTimeout = clear as unknown as typeof clearTimeout;

  return {
    pending: () => [...pending.values()].map((armed) => armed.ms),
    history: () => [...history],
    forget() {
      pending.clear();
      history = [];
    },
    async until(fact) {
      for (;;) {
        const now = [...pending.values()].map((armed) => armed.ms);
        if (fact(now)) return now;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    },
    armed() {
      return this.until((now) => now.length > 0);
    },
    fire(ms) {
      const due = [...pending].filter(([, armed]) => armed.ms === ms);
      for (const [timer, armed] of due) {
        pending.delete(timer);
        armed.run();
      }
      return due.length;
    },
    restore() {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
      pending.clear();
    },
  };
}
