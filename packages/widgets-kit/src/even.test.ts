import type { WidgetColumn } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORM, type ValueForm } from "./choices";
import { evened, evenWriter, listWriter } from "./even";
import { writers } from "./numbers";

const column = (more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name: "figure",
  type: "decimal",
  role: "measure",
  ...more,
});
const ratio = column({ divided: true });
const of = (values: readonly unknown[], one = ratio, form = DEFAULT_FORM) =>
  evened(one, form, values).decimals ?? null;

describe("the decimals of a column (ADR 0455)", () => {
  it("of a division are those of its largest figure, for all of them", () => {
    expect(of([1.1, 0.979, 1.23])).toBe(2);
    expect(of([120.456, 0.3333, 15])).toBe(2);
    expect(of([0.334, 0.0512])).toBe(3);
    expect(of([0.0123, 0.0045])).toBe(4);
    expect(of([-1.256, 0.5])).toBe(2);
  });

  it("are no more than some figure needs", () => {
    expect(of([3, 12, 7])).toBe(0);
    expect(of([1.5, 2, 0.5])).toBe(1);
    expect(of(["3.00", "2.50"])).toBe(1);
    expect(of([0, 0])).toBe(0);
  });

  it("are one more if a figure that is not zero would be read as zero", () => {
    expect(of([12.34, 0.004])).toBe(3);
    // With one more it is still read as zero: the others do not pay for it.
    expect(of([12.34, 0.00001])).toBe(2);
  });

  it("of a percentage are counted as it is read", () => {
    const percent = { ...ratio, format: "percent" as const };
    expect(of([0.12345, 0.5], percent)).toBe(2);
    expect(of([0.25, 0.5], percent)).toBe(0);
    expect(of([0.001234, 0.0005], percent)).toBe(3);
    expect(of([0.12345, 0.5], ratio, { ...DEFAULT_FORM, format: "percent" })).toBe(2);
  });

  it("of a datum are those of the one that brings the most, so that none loses any", () => {
    expect(of([1.5, 2, 3.25], column())).toBe(2);
    expect(of(["10.50", "3.00"], column())).toBe(1);
    expect(of(["9007199254740993.125", 1], column())).toBe(3);
    // The noise of adding in a computer is not a decimal anybody brought.
    expect(of([0.1 + 0.2, 1], column())).toBe(1);
    expect(of([1 / 3, 1], column())).toBe(10);
    expect(of([1.5e-7, 1], column())).toBe(8);
  });

  it("are found in a table of any length", () => {
    expect(of(Array.from({ length: 200_000 }, (_, row) => row / 7))).toBe(2);
  });

  it("are not touched if somebody chose them, or if something else says them", () => {
    const values = [1.1, 0.979];
    expect(of(values, { ...ratio, decimals: 1 })).toBe(1);
    expect(of(values, { ...ratio, decimals: 0 })).toBe(0);
    expect(of(values, ratio, { ...DEFAULT_FORM, decimals: 4 })).toBeNull();
    expect(of(values, { ...ratio, format: "currency" })).toBeNull();
    expect(of([null, "", undefined])).toBeNull();
    expect(of(["a", "b"], column({ type: "text" }))).toBeNull();
  });
});

describe("the decimals of the shortened figures of a column (ADR 0455)", () => {
  const environment = { locale: "en-US", timeZone: "UTC", currency: "USD", weekStart: 1 as const };
  const write = writers({ environment, reasonText: (reason) => `(${reason})` });
  const always: ValueForm = { ...DEFAULT_FORM, abbreviate: "always" };
  const written = (values: readonly unknown[], form: ValueForm = always, one = column()) =>
    values.map(evenWriter(write, one, form, values));

  it("are one for all of them if any has it, and none if all are round", () => {
    expect(written([40_000_000, 29_900_000, "13000000", 862_000])).toEqual([
      "40.0M",
      "29.9M",
      "13.0M",
      "862.0K",
    ]);
    expect(written([40_000_000, 13_000_000])).toEqual(["40M", "13M"]);
    // What is not written is not a decimal: 13.04 million reads 13.
    expect(written([40_000_000, 13_040_000])).toEqual(["40M", "13M"]);
  });

  it("and so are those of an amount and of a percentage", () => {
    const money = column({ format: "currency" });
    expect(written([200_000_000, 197_900_000], always, money)).toEqual(["$200.0M", "$197.9M"]);
    const percent = column({ format: "percent" });
    expect(written([0.4, 0.334], always, percent)).toEqual(["40.0%", "33.4%"]);
  });

  it("do not touch what is written whole, nor what is missing", () => {
    // From a million on: what is under it goes whole.
    expect(written([1_250_000, 2_000_000, 53], DEFAULT_FORM)).toEqual(["1.3M", "2.0M", "53"]);
    expect(written([1_250_000, 2_000_000], { ...always, abbreviate: "never" })).toEqual([
      "1,250,000",
      "2,000,000",
    ]);
    expect(written([null, 1_250_000])).toEqual(["(missing)", "1.3M"]);
    // A year is never shortened.
    expect(written([2026, 1999.5], always, column({ format: "plain" }))).toEqual([
      "2026",
      "1999.5",
    ]);
  });

  it("are the chosen ones if somebody chose them", () => {
    expect(written([40_000_000, 29_900_000], { ...always, decimals: 2 })).toEqual([
      "40.00M",
      "29.90M",
    ]);
  });
});

describe("the figures of a list, as those of a column (ADR 0474)", () => {
  const environment = { locale: "en-US", timeZone: "UTC", currency: "USD", weekStart: 1 as const };
  const write = writers({ environment, reasonText: (reason) => `(${reason})` });

  it("have the same decimals, and so do the differences on their own", () => {
    const values = [1.1, 0.979, 1.23];
    const list = listWriter(write, ratio, DEFAULT_FORM, values, [0.1, -0.021, null]);
    expect(values.map(list.value)).toEqual(["1.10", "0.98", "1.23"]);
    expect([0.1, -0.021].map(list.difference)).toEqual(["+0.10", "-0.02"]);
  });

  it("have one size and one decimal if they are large, and the sign if it is asked", () => {
    const values = [40_000_000, 29_900_000, 862_000];
    const list = listWriter(write, column(), DEFAULT_FORM, values, [2_000_000, -3_000_000]);
    expect(values.map(list.value)).toEqual(["40.0M", "29.9M", "862.0K"]);
    // The differences are all round: they do not take the decimal of the figures.
    expect([2_000_000, -3_000_000].map(list.difference)).toEqual(["+2M", "-3M"]);
    const signed = listWriter(write, column(), DEFAULT_FORM, [5, -2], [], true);
    expect([5, -2].map(signed.value)).toEqual(["+5", "-2"]);
  });

  it("are written as before without a column that says what they are", () => {
    expect(listWriter(write, undefined, DEFAULT_FORM, [3]).value(3)).toBe("3");
  });
});
