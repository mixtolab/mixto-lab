/** What arrives is put as parts of something, whatever way it comes (ADR 0441). */
import { describe, expect, it } from "vitest";
import { belowZero, shapeOf } from "./shape";
import { barsData, CLASS, type Given, MEASURES, ONE, SEVERAL, SOLD, ZONE } from "./testing";

const shaped = (given: Given) => shapeOf(barsData(given), (number) => `Series ${number}`);

describe("what arrives, as parts", () => {
  it("split once, are those of a single bar", () => {
    const { kind, parts, cells, sourceOf } = shaped(ONE);
    expect(kind).toBe("one");
    expect(cells).toBeNull();
    expect(parts.main.slots).toEqual({ category: ["class"], value: ["sold"] });
    expect(sourceOf(2)).toEqual({ row: 2, field: "sold" });
  });

  it("split twice, are a bar each one", () => {
    const { kind, cells, apart, gathers } = shaped(SEVERAL);
    expect(kind).toBe("several");
    expect(cells?.slots).toEqual({ category: ["class"], within: ["zone"], value: ["sold"] });
    expect({ apart, gathers }).toEqual({ apart: false, gathers: true });
  });

  it("puts each measure in a row of its own, with its name and where it comes from", () => {
    const { kind, cells, sourceOf } = shaped(MEASURES);
    expect(kind).toBe("several");
    const [part, figure] = [cells?.slots.category?.[0], cells?.slots.value?.[0]];
    const place = (name: string | undefined) =>
      cells?.columns.findIndex((column) => column.name === name) ?? -1;
    expect(cells?.rows.map((row) => [row[0], row[place(part)], row[place(figure)]])).toEqual([
      ["North", "Online", 30],
      ["North", "In store", 60],
      ["North", "By phone", 10],
      ["South", "Online", 20],
      ["South", "In store", 70],
      ["South", "By phone", 30],
    ]);
    expect(sourceOf(4)).toEqual({ row: 1, field: "store" });
  });

  it("calls a measure without a name by its place, never by its name in the source", () => {
    const values = [SOLD, { ...SOLD, name: "net_cost", label: undefined } as typeof SOLD];
    const { parts } = shaped({ values, rows: [["North", 3, 4]] });
    expect(JSON.stringify(parts.main.rows)).toContain("Series 2");
    expect(JSON.stringify(parts.main.rows)).not.toContain("net_cost");
  });

  it("compares the measures only when what each one was is known", () => {
    const given: Given = {
      ...MEASURES,
      compared: true,
      rows: [["North", 30, 60, 10, 20, 70, 10]],
    };
    const found = shaped(given).cells?.comparison;
    expect(found && "values" in found ? found.values : null).toEqual([[20], [70], [10]]);
  });

  it("does not split what does not add up", () => {
    const share = { ...SOLD, agg: "avg" as const };
    expect(shaped({ ...SEVERAL, values: [share] }).apart).toBe(true);
    // Two measures of a row are side by side because somebody put them there.
    const values = (MEASURES.values ?? []).map((one) => ({ ...one, agg: "avg" as const }));
    expect(shaped({ ...MEASURES, values }).apart).toBe(false);
    const rows = [...MEASURES.rows, ["North", 1, 2, 3]];
    expect(shaped({ ...MEASURES, values, rows }).apart).toBe(true);
  });

  it("counts what is below zero, which is in no bar", () => {
    const rows = [
      ["North", "Shoes", 5],
      ["North", "Bags", -2],
      ["South", "Bags", null],
    ];
    expect(belowZero(barsData({ category: ZONE, series: CLASS, rows }).main)).toBe(1);
    expect(belowZero(barsData({ ...MEASURES, rows: [["North", -1, 2, -3]] }).main)).toBe(2);
  });
});
