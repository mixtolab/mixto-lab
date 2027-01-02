import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inTurns } from "./in-turns";

describe("un trabajo largo por partes", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Each part takes three milliseconds. */
  function* work(done: number[]) {
    for (let part = 0; part < 10; part += 1) {
      vi.setSystemTime(Date.now() + 3);
      vi.spyOn(performance, "now").mockReturnValue(Date.now());
      done.push(part);
      yield;
    }
  }

  it("suelta la pantalla antes de un cuadro, sigue donde quedó y termina", () => {
    vi.spyOn(performance, "now").mockReturnValue(Date.now());
    const done: number[] = [];
    inTurns(work(done));
    // Nothing is done in the turn of whoever asked for it.
    expect(done).toEqual([]);
    vi.runOnlyPendingTimers();
    expect(done).toEqual([0, 1, 2]);
    vi.runAllTimers();
    expect(done).toHaveLength(10);
  });

  it("si ya no hace falta, no sigue", () => {
    vi.spyOn(performance, "now").mockReturnValue(Date.now());
    const done: number[] = [];
    const drop = inTurns(work(done));
    vi.runOnlyPendingTimers();
    drop();
    vi.runAllTimers();
    expect(done).toEqual([0, 1, 2]);
  });
});
