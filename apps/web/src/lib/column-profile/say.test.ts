import type { DatasetColumnType } from "@mixto/core";
import type { FormattedColumn } from "@mixto/core/format";
import { describe, expect, it } from "vitest";
import type { ColumnProfile } from "./profile";
import { periodText, sayColumn } from "./say";

const environment = { locale: "es", timeZone: "America/Santiago", currency: "EUR" };
const plain = (text: string) => text.replace(/[\u00a0\u202f\u2009]/g, " ");

const said = (
  type: DatasetColumnType,
  profile: Partial<ColumnProfile>,
  column: Partial<FormattedColumn> & { measure?: boolean } = {},
) => {
  const found = sayColumn(
    { name: "c", type, filled: 100, distinct: 40, ...profile },
    { type, measure: true, ...column },
    environment,
  );
  return JSON.parse(plain(JSON.stringify(found)));
};

describe("what is said of a column beside its name", () => {
  it("says between which values a figure moves, with its unit once", () => {
    expect(said("float", { range: { from: -5.7321, to: 25.9 } }, { unit: "°C" })).toEqual({
      kind: "range",
      from: "-5,73",
      to: "25,9 °C",
    });
    expect(said("integer", { range: { from: 0, to: 480 } })).toEqual({
      kind: "range",
      from: "0",
      to: "480",
    });
  });

  it("keeps the decimals the column says, and shortens what would not fit", () => {
    const share = { format: "percent", decimals: 1 } as const;
    expect(said("float", { range: { from: 0.361, to: 0.99 } }, share)).toEqual({
      kind: "range",
      from: "36,1",
      to: "99,0 %",
    });
    const long = said("decimal", { range: { from: "1250000.50", to: "98000000.00" } });
    expect(long.kind).toBe("range");
    expect(`${long.from}${long.to}`.length).toBeLessThanOrEqual(18);
  });

  it("says between which months dates go, and between which days within one", () => {
    expect(said("date", { range: { from: "2025-01-04", to: "2026-12-29" } })).toEqual({
      kind: "period",
      text: "ene 2025 – dic 2026",
    });
    expect(said("date", { range: { from: "2026-12-04", to: "2026-12-29" } }).text).toMatch(
      /^4.29 dic 2026$/,
    );
  });

  it("reads an instant in the zone of the workspace", () => {
    // At 02:00 in UTC it is still the last day of the year before.
    expect(periodText("2026-01-01T02:00:00Z", "2026-06-10T12:00:00Z", environment)).toMatch(
      /^dic 2025/,
    );
    expect(periodText("2026-01-01T02:00:00", "2026-06-10T12:00:00", environment)).toMatch(/^ene/);
    expect(periodText("ayer", "2026-06-10", environment)).toBeNull();
  });

  it("says into how many a name separates, or that it tells each row apart", () => {
    const top = [
      { value: "Norte", count: 60 },
      { value: "Sur", count: 40 },
    ];
    expect(said("text", { distinct: 2, top })).toEqual({ kind: "distinct", count: 2 });
    expect(said("text", { distinct: 100, top })).toEqual({ kind: "allDistinct" });
    // A number that is there to separate, as a code.
    const code = { range: { from: 1, to: 9000 }, distinct: 12 };
    expect(said("integer", code, { measure: false })).toEqual({ kind: "distinct", count: 12 });
  });

  it("says the value when it is always the same, and that it is empty when it has none", () => {
    expect(said("text", { distinct: 1, top: [{ value: "Norte", count: 100 }] })).toEqual({
      kind: "always",
      value: "Norte",
    });
    expect(said("integer", { distinct: 1, range: { from: 7, to: 7 } })).toEqual({
      kind: "always",
      value: "7",
    });
    // Which one it is was not counted.
    expect(said("text", { distinct: 1 })).toEqual({ kind: "distinct", count: 1 });
    expect(said("text", { filled: 0, distinct: 0, top: [] })).toEqual({ kind: "empty" });
  });

  it("says which part is true of what is true or false", () => {
    const top = [
      { value: false, count: 75 },
      { value: true, count: 25 },
    ];
    expect(said("boolean", { distinct: 2, top })).toEqual({ kind: "yes", share: 0.25 });
    expect(said("boolean", { distinct: 1, top: [{ value: false, count: 100 }] })).toEqual({
      kind: "yes",
      share: 0,
    });
    expect(said("boolean", { distinct: 2 })).toBeNull();
  });
});
