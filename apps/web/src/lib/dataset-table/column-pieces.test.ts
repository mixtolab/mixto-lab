import type { DatasetColumnType } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { isLess, type PieceRules, piecesOf, placeOf, SKETCH_BARS } from "./column-pieces";

function cut(type: DatasetColumnType, min: unknown, max: unknown, rules?: PieceRules) {
  const [low, high] = [placeOf(min, type), placeOf(max, type)];
  if (low === null || high === null) throw new Error("no place");
  const found = piecesOf(type, [low, min], high, rules);
  if (found === null) throw new Error("not cut");
  return found;
}

describe("the pieces a column is cut in", () => {
  it("are round numbers, as few as needed to fit", () => {
    expect(cut("decimal", "0.2", "1.1").edges.slice(0, 3)).toEqual([0.2, 0.25, 0.3]);
    expect(cut("integer", 3, 997).edges.slice(0, 3)).toEqual([0, 50, 100]);
    expect(cut("decimal", "-7.5", "-7.1").edges[0]).toBe(-7.5);
    expect(cut("float", 1e-9, 9e-9)).toMatchObject({ unit: "number" });
    expect(cut("decimal", "1000000", "250000000").end).toBe(260000000);
  });

  it("hold every value, each one in the piece it says", () => {
    for (const [min, max] of [
      [0.1, 0.7],
      [-3.3, 12.9],
      [1e-7, 3e-7],
      [99.99, 100.01],
      [0, 1e12],
    ] as const) {
      const { edges, end, of } = cut("float", min, max);
      expect(edges.length).toBeLessThanOrEqual(SKETCH_BARS);
      for (let step = 0; step <= 97; step += 1) {
        const value = Math.min(max, min + ((max - min) * step) / 97);
        const piece = of(value, value);
        expect(Number(edges[piece])).toBeLessThanOrEqual(value);
        expect(Number(edges[piece + 1] ?? end)).toBeGreaterThan(value);
      }
    }
  });

  it("are days, weeks, months, quarters or years, whole ones", () => {
    const unit = (min: string, max: string) => cut("date", min, max).unit;
    expect(unit("2026-03-01", "2026-03-20")).toBe("day");
    expect(unit("2026-03-01", "2026-06-20")).toBe("week");
    expect(unit("2025-01-09", "2026-12-20")).toBe("month");
    expect(unit("2022-01-09", "2026-12-20")).toBe("quarter");
    expect(unit("2010-01-09", "2026-12-20")).toBe("year");
    expect(cut("date", "2025-01-09", "2026-12-20")).toMatchObject({
      edges: expect.arrayContaining(["2025-01-01", "2026-12-01"]),
      end: "2027-01-01",
    });
    expect(cut("date", "1703-05-01", "2026-12-20").edges[0]).toBe("1700-01-01");
    // There is no day after the last one that can be written.
    expect(cut("date", "9999-12-01", "9999-12-31").end).toBeNull();
  });

  it("start the week where the workspace does", () => {
    expect(cut("date", "2026-03-04", "2026-06-20").edges[0]).toBe("2026-03-02");
    expect(cut("date", "2026-03-04", "2026-06-20", { weekStart: 7 }).edges[0]).toBe("2026-03-01");
  });

  it("are the days and hours of the zone for a moment of the world", () => {
    const zone = { timeZone: "America/Santiago" };
    const days = cut("datetime", "2026-07-01T12:00:00Z", "2026-07-09T12:00:00Z", zone);
    expect(days.unit).toBe("day");
    expect(days.edges[0]).toBe("2026-07-01T04:00:00Z");
    const hours = cut("datetime", "2026-07-01T12:10:00Z", "2026-07-01T20:10:00Z", zone);
    expect([hours.unit, hours.edges[0], hours.edges[1]]).toEqual([
      "clock",
      "2026-07-01T12:00:00Z",
      "2026-07-01T12:30:00Z",
    ]);
  });

  it("read a time of no place as it is written", () => {
    const { edges, unit } = cut("datetime", "2026-07-01T00:30:00", "2026-07-09T23:00:00");
    expect([unit, edges[0]]).toEqual(["day", "2026-07-01T00:00:00"]);
  });

  it("are hours of a clock, and the last one reaches the end of the day", () => {
    const { edges, end } = cut("time", "08:05:00", "23:40:00");
    expect([edges[0], edges[1], end]).toEqual(["08:00:00", "09:00:00", null]);
  });

  it("are one, with nothing after it, when all of it is the same", () => {
    expect(cut("decimal", "5.5", "5.5")).toMatchObject({ edges: ["5.5"], end: null });
    expect(cut("integer", 7, 7)).toMatchObject({ edges: [7], end: 8 });
  });

  it("put a number with more digits than a place has on the side it is", () => {
    const codes = ["120000000000000007", "120000000000000028", "120000000000000700"];
    const { edges, of } = cut("integer", codes[0], codes[2]);
    const pieceOf = (value: string) => of(Number(value), value);
    for (const code of codes) {
      const [from, to] = [edges[pieceOf(code)], edges[pieceOf(code) + 1]];
      expect(BigInt(String(from)) <= BigInt(code), code).toBe(true);
      if (to !== undefined) expect(BigInt(code) < BigInt(String(to)), code).toBe(true);
    }
    expect(isLess("0.12345678901234567", "0.12345678901234568")).toBe(true);
    expect(isLess("-1234567890123456.5", "-1234567890123456.4")).toBe(true);
    expect(isLess("1000000000000000000000", 1e21)).toBe(false);
    expect(isLess("999999999999999999999.5", 1e21)).toBe(true);
  });

  it("are none when two numbers cannot be told apart", () => {
    expect(piecesOf("float", [9007199254740992, 9007199254740992], 9007199254740994)).toBeNull();
  });
});
