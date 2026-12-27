import { describe, expect, it } from "vitest";
import { createUuidv7Generator, isUuid, uuidv7, uuidv7Time } from "./ids";

describe("uuidv7", () => {
  it("produce UUID versión 7 válidos", () => {
    const id = uuidv7();
    expect(isUuid(id)).toBe(true);
    expect(id[14]).toBe("7");
    expect("89ab").toContain(id[19]);
  });

  it("guarda el instante en que se creó", () => {
    const before = Date.now();
    const at = uuidv7Time(uuidv7());
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());

    const fixed = Date.UTC(2031, 4, 6, 7, 8, 9, 10);
    expect(uuidv7Time(createUuidv7Generator(() => fixed)())).toBe(fixed);
  });

  it("queda en orden creciente aunque se creen en el mismo milisegundo", () => {
    const next = createUuidv7Generator(() => Date.UTC(2031, 0, 1));
    const ids = Array.from({ length: 5000 }, next);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("sigue en orden si el reloj retrocede", () => {
    const times = [5000, 4000, 4000, 6000];
    let i = 0;
    const next = createUuidv7Generator(() => times[i++] ?? 6000);
    const ids = [next(), next(), next(), next()];
    expect([...ids].sort()).toEqual(ids);
    expect(ids.map(uuidv7Time)).toEqual([5000, 5000, 5000, 6000]);
  });

  it("un generador con reloj propio no altera el de la app", () => {
    const future = Date.UTC(2200, 0, 1);
    createUuidv7Generator(() => future)();
    expect(uuidv7Time(uuidv7())).toBeLessThan(future);
  });

  it("rechaza un reloj fuera de rango", () => {
    expect(() => createUuidv7Generator(() => -1)()).toThrow(RangeError);
    expect(() => createUuidv7Generator(() => Number.NaN)()).toThrow(RangeError);
    expect(() => createUuidv7Generator(() => 2 ** 48)()).toThrow(RangeError);
  });

  it("rechaza lo que no es UUID", () => {
    expect(isUuid("abc")).toBe(false);
    expect(() => uuidv7Time("abc")).toThrow();
  });
});
