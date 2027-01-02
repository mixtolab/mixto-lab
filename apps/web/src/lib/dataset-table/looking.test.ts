import { type DatasetColumn, type DatasetColumnType, plainColumn } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { sketchOf } from "./column-sketch";
import {
  barsOf,
  datetimesSeen,
  type Look,
  lookAt,
  rowsLooked,
  sameLook,
  withBar,
  withLook,
} from "./looking";
import { sayLook } from "./say-look";

const rows = [
  ["Rain", 3, "2026-01-05"],
  ["Sun", 9, "2026-02-05"],
  ["Rain", 12, "2026-02-25"],
  [null, null, null],
  ["Snow", 1, "2027-12-05"],
];
const columns: readonly { name: string; type: DatasetColumnType }[] = [
  { name: "sky", type: "text" },
  { name: "heat", type: "integer" },
  { name: "day", type: "date" },
];
const look = (at: number, first: number, last = first): Look => {
  const column = columns[at];
  const found =
    column === undefined
      ? null
      : lookAt(
          at,
          column,
          sketchOf(rows.length, (row) => rows[row]?.[at], column.type),
          [first, last],
        );
  if (found === null) throw new Error("nothing to look at");
  return found;
};
const seen = (...looks: Look[]) => [...rowsLooked({ columns, rows }, looks)];

describe("the rows that are looked at", () => {
  it("are those of the bar that was touched, or of the stretch", () => {
    expect(seen(look(0, 0))).toEqual([0, 2]);
    expect(seen(look(1, 0, 2))).toEqual([0, 4]);
    expect(seen(look(2, 1))).toEqual([1, 2]);
  });

  it("meet everything that was chosen, and are all of them with nothing chosen", () => {
    expect(seen(look(0, 0), look(2, 1))).toEqual([2]);
    expect(seen()).toHaveLength(rows.length);
  });

  it("never say that a row without a value is in", () => {
    expect(seen(look(1, 0, 11))).not.toContain(3);
  });

  it("are the same said again over other rows", () => {
    const other = [
      ["Snow", 2, null],
      ["Rain", 2, null],
    ];
    const chosen = look(0, 0);
    expect([...rowsLooked({ columns, rows: other }, [chosen])]).toEqual([1]);
    expect(
      barsOf(
        chosen,
        sketchOf(other.length, (row) => other[row]?.[0], "text"),
      ),
    ).toHaveLength(1);
  });
});

describe("what was chosen of a column", () => {
  it("is one thing per column, the last one that was said", () => {
    const [sky, heat] = [look(0, 0), look(1, 0)];
    const both = withLook(withLook([], 0, sky), 1, heat);
    expect(both).toHaveLength(2);
    expect(withLook(both, 0, look(0, 1)).map((one) => one.at)).toEqual([0, 1]);
    expect(withLook(both, 0, null)).toEqual([heat]);
    expect(sameLook(sky, look(0, 0))).toBe(true);
    expect(sameLook(sky, look(0, 1))).toBe(false);
  });

  it("takes one more name or leaves it, and a stretch reaches up to where it is asked", () => {
    const names = sketchOf(rows.length, (row) => rows[row]?.[0], "text");
    const two = withBar(look(0, 0), names, 2);
    expect(two?.of).toMatchObject({ values: ["Rain", "Snow"] });
    expect(two === null ? null : withBar(two, names, 0)?.of).toMatchObject({ values: ["Snow"] });
    expect(withBar(look(0, 0), names, 0)).toBeNull();
    const heats = sketchOf(rows.length, (row) => rows[row]?.[1], "integer");
    expect(withBar(look(1, 1), heats, 3)?.of).toMatchObject({ from: 2, to: 5 });
  });
});

describe("how it is said", () => {
  const environment = { locale: "es", words: "es", timeZone: "America/Santiago" };
  const said = (one: Look, column: DatasetColumn) => sayLook(one, column, environment);
  const stretch = (
    type: "date" | "datetime" | "time" | "integer" | "decimal",
    from: string | number,
    to: string | number | null,
    unit: Look["unit"] = "month",
  ) =>
    said(
      { at: 0, unit, of: { kind: "stretch", column: "x", type, from, to } },
      plainColumn("x", type),
    );

  it("names one or two values, and counts more", () => {
    const sky = plainColumn("sky", "text");
    expect(said(look(0, 0), sky)).toEqual({ kind: "text", text: "Rain" });
    expect(said(look(0, 0, 1), sky)).toEqual({ kind: "either", one: "Rain", other: "Sun" });
    expect(said(look(0, 0, 2), sky)).toEqual({ kind: "many", count: 3 });
  });

  it("says whole months and years as such, and days when they are not", () => {
    expect(stretch("date", "2026-07-01", "2026-08-01")).toEqual({ kind: "text", text: "jul 2026" });
    expect(stretch("date", "2025-01-01", "2026-01-01")).toEqual({ kind: "text", text: "2025" });
    expect(stretch("date", "2026-07-06", "2026-07-13", "week")).toEqual({
      kind: "text",
      text: "6–12 jul 2026",
    });
    // Its midnight is not that of UTC.
    expect(stretch("datetime", "2026-07-01T04:00:00Z", "2026-08-01T04:00:00Z")).toEqual({
      kind: "text",
      text: "jul 2026",
    });
  });

  it("says up to which whole number it reaches, and where a stretch of the others ends", () => {
    expect(stretch("integer", 10, 20, "number")).toEqual({ kind: "range", from: "10", to: "19" });
    expect(stretch("integer", 10, 11, "number")).toEqual({ kind: "text", text: "10" });
    expect(stretch("decimal", 10, 12.5, "number")).toEqual({
      kind: "range",
      from: "10",
      to: "12,5",
    });
  });

  it("says the hours with their day only if they have one", () => {
    expect(stretch("time", "08:00:00", "09:00:00", "clock")).toMatchObject({ kind: "range" });
    const moment = stretch("datetime", "2026-07-01T12:00:00Z", "2026-07-01T12:30:00Z", "clock");
    expect(JSON.stringify(moment)).toMatch(/1 jul 2026.*8:00.*8:30/);
  });
});

describe("the dates with time that are seen", () => {
  it("say if they are an instant or the time of a clock, and nothing without a value", () => {
    expect(
      datetimesSeen({
        columns: [
          { name: "day", type: "date" },
          { name: "at", type: "datetime" },
          { name: "clock", type: "datetime" },
          { name: "never", type: "datetime" },
          { name: "start", type: "datetime", calculated: true },
        ],
        rows: [
          ["2026-01-05", null, "2026-01-05T10:00:00", null],
          ["2026-01-05", "2026-01-05T13:00:00Z", null, null],
        ],
        own: [() => "2026-01-05T00:00:00"],
      }),
    ).toEqual({ at: "instant", clock: "wall", start: "wall" });
  });
});
