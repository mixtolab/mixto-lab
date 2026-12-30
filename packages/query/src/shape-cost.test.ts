/**
 * The per-row cost of the shape engine (ADR 0175): the day filter compares the instant against the
 * day edges instead of formatting it, and the exact division of `share` and `ratio` does not use
 * big integers when they are not needed. What is tested is that the result does not change, against
 * what asking the zone for each instant's day gives, and that the expensive is not done where it is
 * not needed.
 */
import type { CommonType, Row } from "@mixto/connectors";
import type { PageShape } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarDateIn } from "./dates";
import { type ShapeContext, shapeResult } from "./shape";
import { type Exact, quotientExact } from "./shape-values";

type PageFilter = NonNullable<PageShape["filters"]>[number];

const MINUTE = 60_000;
const DAY = 86_400_000;

const context = (timezone: string): ShapeContext => ({ timezone, locale: "es", variables: {} });

/** What the one-day filters over one instant per row give, compared with the zone itself. */
function kept(zone: string, instants: readonly string[], filter: PageFilter): string[] {
  const rows: Row[] = instants.map((instant) => [instant]);
  const result = shapeResult(
    { columns: [{ name: "momento", type: "datetime" as CommonType }], rows, truncated: false },
    { shape: { filters: [filter] }, slots: { campos: ["momento"] } },
    context(zone),
  );
  return result.rows.map((row) => String(row[0]));
}

const dayOf = (zone: string, instant: string): string => calendarDateIn(zone, new Date(instant));

/** One instant every `step` ms between two ends, written as a source delivers it. */
function instantsBetween(from: number, to: number, step: number): string[] {
  const out: string[] = [];
  for (let at = from; at < to; at += step) out.push(new Date(at).toISOString().replace(".000", ""));
  return out;
}

const filterOf = (op: "eq" | "gte" | "lte" | "gt" | "lt", day: string): PageFilter => ({
  field: "momento",
  op,
  value: { kind: "value", value: day },
});

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ORACLE = {
  eq: (c: number) => c === 0,
  gte: (c: number) => c >= 0,
  lte: (c: number) => c <= 0,
  gt: (c: number) => c > 0,
  lt: (c: number) => c < 0,
};

/**
 * Zones with the largest offsets, with daylight saving (also the one that changes at midnight) and
 * with a skipped day (Apia, 2011-12-30: there `eq` brings nothing).
 */
const ZONES = [
  ["Etc/GMT+12", "2026-03-10"],
  ["Pacific/Kiritimati", "2026-03-10"],
  ["America/Santiago", "2026-04-04"],
  ["America/Sao_Paulo", "2018-02-18"],
  ["Australia/Lord_Howe", "2026-04-05"],
  ["Asia/Kolkata", "2026-03-10"],
  ["Pacific/Apia", "2011-12-30"],
  ["Pacific/Apia", "2011-12-31"],
] as const;

describe("el filtro por día compara contra los bordes del día en la zona", () => {
  for (const [zone, day] of ZONES) {
    it(`da lo que da preguntar el día a ${zone}, cada 15 minutos alrededor del ${day}`, () => {
      const middle = Date.parse(`${day}T00:00:00Z`);
      const instants = instantsBetween(middle - 4 * DAY, middle + 5 * DAY, 15 * MINUTE);
      let seen = 0;
      for (const op of ["eq", "gte", "lte", "gt", "lt"] as const) {
        const expected = instants.filter((instant) =>
          ORACLE[op](compare(dayOf(zone, instant), day)),
        );
        seen += expected.length;
        expect(kept(zone, instants, filterOf(op, day))).toEqual(expected);
      }
      // With the oracle empty in all of them, the test would prove nothing.
      expect(seen).toBeGreaterThan(0);
    });
  }

  it("el primer y el último día del calendario no se pasan del año 1 ni del 9999", () => {
    const first = instantsBetween(
      Date.parse("0001-01-01T00:00:00Z"),
      Date.parse("0001-01-04T00:00:00Z"),
      3_600_000,
    );
    const last = instantsBetween(
      Date.parse("9999-12-29T00:00:00Z"),
      Date.parse("9999-12-31T23:59:59Z"),
      3_600_000,
    );
    for (const [zone, instants, day] of [
      ["Pacific/Kiritimati", first, "0001-01-01"],
      ["Etc/GMT+12", last, "9999-12-31"],
    ] as const) {
      const expected = instants.filter((instant) => {
        try {
          return dayOf(zone, instant) === day;
        } catch {
          return false;
        }
      });
      expect(kept(zone, instants, filterOf("eq", day))).toEqual(expected);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("un instante lejos de los bordes no se formatea: solo los de al lado piden la zona", () => {
    const zone = "America/Santiago";
    const start = Date.parse("2026-01-01T00:00:00Z");
    // One instant every 6 hours for two years: 2,920 rows, a different second each.
    const instants = instantsBetween(start, start + 730 * DAY, 6 * 3_600_000);
    const from = "2026-03-01";
    const to = "2026-06-30";
    const between: PageFilter = {
      field: "momento",
      op: "between",
      value: { kind: "value", value: [from, to] },
    };
    const near = (day: string) => {
      const edge = Date.parse(`${day}T00:00:00Z`);
      return instants.filter((i) => Date.parse(i) >= edge - DAY && Date.parse(i) < edge + 2 * DAY);
    };
    const nearCount = new Set([...near(from), ...near(to)]).size;
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const result = kept(zone, instants, between);
    // The result is that of asking the day of each one.
    expect(result).toEqual(
      instants.filter((i) => {
        const day = dayOf(zone, i);
        return day >= from && day <= to;
      }),
    );
    // The oracle's count also formats: only the engine run is measured.
    formatted.mockClear();
    kept(zone, instants, between);
    expect(nearCount).toBeGreaterThan(0);
    expect(formatted.mock.calls.length).toBeLessThanOrEqual(nearCount);
    expect(formatted.mock.calls.length).toBeLessThan(instants.length / 10);
  });
});

/** The quotient as the engine calculated it before: big integers and a single rounding. */
function reference(a: Exact, b: Exact): number | null {
  if (b.coefficient === 0n) return null;
  const shift = 60;
  const quotient = (a.coefficient * 10n ** BigInt(shift)) / b.coefficient;
  const value = Number(`${quotient}e${b.scale - a.scale - shift}`);
  return Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
}

describe("la división exacta de share y ratio", () => {
  const exact = (coefficient: bigint, scale: number): Exact => ({ coefficient, scale });

  it("0.3 / 0.1 da 3, y un tercio es el número más cercano a un tercio", () => {
    expect(quotientExact(exact(3n, 1), exact(1n, 1))).toBe(3);
    expect(quotientExact(exact(1n, 0), exact(3n, 0))).toBe(1 / 3);
    expect(quotientExact(exact(-1n, 0), exact(3n, 0))).toBe(-1 / 3);
    expect(quotientExact(exact(0n, 2), exact(-5n, 0))).toBe(0);
    expect(Object.is(quotientExact(exact(0n, 2), exact(-5n, 0)), 0)).toBe(true);
  });

  it("con divisor cero es nulo, y con un entero que no cabe en un número sigue exacto", () => {
    expect(quotientExact(exact(5n, 0), exact(0n, 3))).toBeNull();
    const big = 2n ** 80n + 1n;
    expect(quotientExact(exact(big, 0), exact(big, 0))).toBe(1);
    expect(quotientExact(exact(big * 3n, 0), exact(big, 0))).toBe(3);
  });

  it("da lo mismo que el cociente con enteros grandes, con cifras y escalas de todo tamaño", () => {
    // A fixed and repeatable count: no randomness.
    let seed = 20_261_126n;
    const next = (): bigint => {
      seed = (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % 2n ** 64n;
      return seed;
    };
    for (let i = 0; i < 20_000; i += 1) {
      const digitsA = Number(next() % 20n) + 1;
      const digitsB = Number(next() % 20n) + 1;
      const a = exact(
        (next() % 10n ** BigInt(digitsA)) * (next() % 2n === 0n ? 1n : -1n),
        Number(next() % 30n),
      );
      const b = exact(
        (next() % 10n ** BigInt(digitsB)) * (next() % 2n === 0n ? 1n : -1n),
        Number(next() % 30n),
      );
      expect(quotientExact(a, b)).toBe(reference(a, b));
    }
  });
});
