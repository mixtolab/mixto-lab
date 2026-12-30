/**
 * The clock of the pool test deadlines (`test-deadlines.ts`): what it takes, what it lets through,
 * and that a busy process does not make it run. It does not touch the database.
 */
import { afterEach, describe, expect, it } from "vitest";
import { controlDeadlines, type DeadlineClock } from "./test-deadlines";

const LIMIT = 7_000_001;
let clock: DeadlineClock | undefined;

afterEach(() => {
  clock?.restore();
  clock = undefined;
});

/** Keeps the Node thread busy `ms`, without serving clocks or network. */
function busy(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

describe("el reloj de los plazos de las pruebas", () => {
  it("guarda los relojes con sus plazos, y solo se disparan cuando la prueba lo pide", () => {
    clock = controlDeadlines([LIMIT]);
    let ran = 0;
    setTimeout(() => {
      ran += 1;
    }, LIMIT);
    expect(clock.pending()).toEqual([LIMIT]);
    expect(ran).toBe(0);
    expect(clock.fire(LIMIT + 1)).toBe(0);
    expect(clock.fire(LIMIT)).toBe(1);
    expect(ran).toBe(1);
    expect(clock.pending()).toEqual([]);
    expect(clock.history()).toEqual([LIMIT]);
  });

  it("un reloj cancelado ya no corre, y queda en la historia", () => {
    clock = controlDeadlines([LIMIT]);
    let ran = 0;
    const timer = setTimeout(() => {
      ran += 1;
    }, LIMIT);
    clearTimeout(timer);
    expect(clock.fire(LIMIT)).toBe(0);
    expect(ran).toBe(0);
    expect(clock.history()).toEqual([LIMIT]);
  });

  it("los demás relojes del proceso pasan tal cual", async () => {
    clock = controlDeadlines([LIMIT]);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(clock.history()).toEqual([]);
  });

  it("un plazo guardado no corre solo, ni con el proceso ocupado", async () => {
    clock = controlDeadlines([LIMIT]);
    let ran = false;
    setTimeout(() => {
      ran = true;
    }, LIMIT);
    busy(500);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(ran).toBe(false);
    expect(clock.pending()).toEqual([LIMIT]);
  });

  it("espera el hecho de que algo se arme, y al restaurar vuelve el reloj de verdad", async () => {
    clock = controlDeadlines([LIMIT]);
    const waiting = clock.armed();
    setTimeout(() => {}, LIMIT);
    expect(await waiting).toEqual([LIMIT]);
    const held = globalThis.setTimeout;
    clock.restore();
    expect(globalThis.setTimeout).not.toBe(held);
    clock = undefined;
  });

  it("no acepta un plazo que un reloj de la prueba podría usar", () => {
    expect(() => controlDeadlines([])).toThrow(TypeError);
    expect(() => controlDeadlines([300])).toThrow(TypeError);
    expect(() => controlDeadlines([1.5])).toThrow(TypeError);
  });
});
