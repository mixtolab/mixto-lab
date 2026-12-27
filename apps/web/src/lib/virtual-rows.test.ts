import { describe, expect, it } from "vitest";
import { rowWindow } from "./virtual-rows";

const base = { viewportHeight: 320, rowHeight: 32, total: 1000, overscan: 5 };

describe("filas que se pintan", () => {
  it("al inicio pinta lo que se ve y un poco más", () => {
    expect(rowWindow({ ...base, scrollTop: 0 })).toEqual({
      start: 0,
      end: 15,
      offsetTop: 0,
      totalHeight: 32_000,
    });
  });

  it("en el medio deja un margen a cada lado y el desfase de lo de arriba", () => {
    const w = rowWindow({ ...base, scrollTop: 3200 });
    expect(w.start).toBe(95);
    expect(w.end).toBe(115);
    expect(w.offsetTop).toBe(95 * 32);
  });

  it("al final no pasa del total", () => {
    const w = rowWindow({ ...base, scrollTop: 32_000 - 320 });
    expect(w.end).toBe(1000);
    expect(w.start).toBeLessThan(w.end);
  });

  it("pinta pocas filas aunque haya muchas", () => {
    const w = rowWindow({ ...base, total: 1_000_000, scrollTop: 123_456 });
    expect(w.end - w.start).toBeLessThan(30);
    expect(w.totalHeight).toBe(32_000_000);
  });

  it("con pocas filas las pinta todas, y sin filas no pinta ninguna", () => {
    expect(rowWindow({ ...base, total: 3, scrollTop: 0 })).toMatchObject({ start: 0, end: 3 });
    expect(rowWindow({ ...base, total: 0, scrollTop: 0 })).toMatchObject({
      start: 0,
      end: 0,
      totalHeight: 0,
    });
  });

  it("aguanta valores raros", () => {
    const w = rowWindow({ scrollTop: -50, viewportHeight: -1, rowHeight: 0, total: 10 });
    expect(w.start).toBe(0);
    expect(w.end).toBeLessThanOrEqual(10);
  });
});
