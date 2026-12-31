/** Which columns fit under their figures, and what is given up first when they do not (ADR 0336). */
import type { WidgetColumn } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "./choices";
import { type ColumnsTried, type Contrast, type FiguresAsked, figuresView } from "./figures";
import { writers } from "./numbers";
import type { PlotRoom } from "./plot-columns";

const environment = { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const column: WidgetColumn = { name: "n", type: "integer", role: "measure", agg: "sum" };
/** A box of `width`, where each letter takes seven. */
const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});
const texts = {
  difference: "Difference",
  versus: (name: string) => `vs ${name}`,
  inPoints: (name: string) => `${name} (pp)`,
  choose: (name: string) => `Draw ${name}`,
  thousands: (unit: string | undefined) => (unit ? `thousands of ${unit}` : "thousands"),
  inPercent: "%",
};
const values = [21400, 20100, 23800, 22950];
const before: Contrast = {
  key: "comparison",
  name: "last year",
  lead: "last year",
  position: null,
  column,
  values: [19800, 20900, 22100, 22400],
};
const each = values.map((_, at) => ({ from: at, to: at }));
const heads = ["Jan", "Feb", "Mar", "Apr"].map((text) => ({ text, full: text }));
const rows: ColumnsTried = { groups: each, heads, corner: "2031" };
const halves: ColumnsTried = {
  groups: [
    { from: 0, to: 1 },
    { from: 2, to: 3 },
  ],
  heads: heads.slice(0, 2),
  corner: null,
};

/** A first column of one row, and another of three. */
const uneven = (byRows: boolean): ColumnsTried => ({
  groups: [
    { from: 0, to: 0 },
    { from: 1, to: 3 },
  ],
  heads: heads.slice(0, 2),
  corner: null,
  byRows,
});

const askedFor = (
  columns: readonly ColumnsTried[],
  of: Partial<FiguresAsked> = {},
): FiguresAsked => ({
  lines: [{ key: "own", name: "Trips", swatch: undefined, projected: null, column, values }],
  contrasts: [before],
  chosen: before,
  choose: () => {},
  differences: "both",
  showValues: true,
  columnDays: "auto",
  changeDecimals: null,
  goodWhen: "up",
  form: DEFAULT_FORM,
  keys: ["a", "b", "c", "d"],
  axis: { name: "month", type: "text", role: "dimension" },
  margins: { left: null, right: null },
  columns,
  ...of,
});

function viewIn(
  width: number,
  columns: readonly ColumnsTried[] = [rows],
  of = column,
  beside: readonly string[] = [],
) {
  const asked = askedFor(columns, {
    lines: [{ key: "own", name: "Trips", swatch: undefined, projected: null, column: of, values }],
  });
  const view = figuresView(asked, roomOf(width), write, environment, texts, beside);
  return (
    view && {
      start: view.split.start,
      columns: view.groups.length,
      rows: [...view.above, ...view.below].map(({ name, unit, figures }) => [
        name,
        unit,
        figures[0]?.text,
      ]),
    }
  );
}

describe("columns as wide as the rows they take", () => {
  it("ask for more room when one takes few rows, and go in thousands before being cut", () => {
    const first = (byRows: boolean) => viewIn(240, [uneven(byRows)])?.rows[0]?.[2];
    expect(first(false)).toBe("21,400");
    expect(first(true)).toBe("21.4");
    expect(viewIn(600, [uneven(true)])?.rows[0]?.[2]).toBe("21,400");
  });
});

describe("what the rows of a difference are called", () => {
  const goal: Contrast = { ...before, key: "goal", name: "goal", position: 1 };
  const names = (of: Partial<FiguresAsked>, called?: string) => {
    const asked = askedFor([rows], { contrasts: [before], ...of });
    const view = figuresView(asked, roomOf(900), write, environment, { ...texts, called });
    return view?.below.map(({ name }) => name);
  };

  it("with nothing written, each one says what it goes against", () => {
    expect(names({ differences: "both" })).toEqual(["Difference", "vs last year"]);
    expect(names({ differences: "percent" })).toEqual(["vs last year"]);
  });

  it("the only one takes the name that was written, as an amount or as a percentage", () => {
    expect(names({ differences: "percent" }, "Change")).toEqual(["Change"]);
    expect(names({ differences: "amount" }, "Change")).toEqual(["Change"]);
  });

  it("with more than one, each says against what: two rows cannot be called the same", () => {
    expect(names({ differences: "both" }, "Change")).toEqual(["Difference", "vs last year"]);
    expect(names({ differences: "percent", contrasts: [before, goal] }, "Change")).toEqual([
      "vs last year",
      "vs goal",
    ]);
  });
});

describe("the figures of some columns", () => {
  it("are written whole where they fit", () => {
    expect(viewIn(600)?.rows).toEqual([
      ["Trips", undefined, "21,400"],
      ["Difference", undefined, "+1,600"],
      ["vs last year", undefined, "+8%"],
    ]);
  });

  it("go in thousands where they do not, and the name says it once", () => {
    expect(viewIn(250)?.rows).toEqual([
      ["Trips", "thousands", "21.4"],
      ["Difference", "thousands", "+1.6"],
      ["vs last year", "%", "+8"],
    ]);
  });

  it("with almost no room the names give up theirs, and never what the figures are in", () => {
    const view = viewIn(192);
    expect(view?.rows).toEqual([
      ["Thousands", undefined, "21"],
      ["Difference", undefined, "+2"],
      ["vs last year", "%", "+8"],
    ]);
  });

  it("a name that breaks in lines already counts its own padding", () => {
    // Four columns of 72 and names of 112: nothing is left over.
    const broken = { ...rows, needs: [72, 72, 72, 72] };
    expect(viewIn(400, [broken])).toMatchObject({
      start: 112,
      rows: [["Trips", undefined, "21,400"], expect.anything(), expect.anything()],
    });
  });

  const eleven = Array.from({ length: 11 }, (_, at) => at % 4);
  const many: ColumnsTried = {
    groups: eleven.map((at) => ({ from: at, to: at })),
    heads: eleven.map((at) => heads[at] ?? { text: "", full: "" }),
    corner: null,
  };

  it("a name that is cut in any case does not leave the figures in thousands", () => {
    const long = { ...before, lead: "x", name: "the longest wait that the rules allow for" };
    const seen = (contrast: Contrast) => {
      const asked = askedFor([many], { contrasts: [contrast], chosen: contrast });
      const view = figuresView(asked, roomOf(650), write, environment, texts);
      return [view?.split.start, view?.above[0]?.name, view?.above[0]?.figures[0]?.text];
    };
    expect(seen(before)).toEqual([112, "Trips", "21,400"]);
    expect(seen(long)).toEqual(seen(before));
  });

  it("the names under the bars are cut only if whole they do not fit", () => {
    expect(viewIn(390, [many])?.start).toBe(112);
    expect(viewIn(350, [many])?.start).toBe(96);
  });

  it("with less than that, other columns are tried, and then there are none", () => {
    expect(viewIn(150, [rows, halves])?.columns).toBe(2);
    expect(viewIn(110)).toBeNull();
  });

  it("a scale beside them has its own room, however long what it writes is", () => {
    const wide = viewIn(900, [rows], column, ["1,000,000,000"]);
    expect(wide?.start).toBeGreaterThan(viewIn(900)?.start ?? 0);
  });

  it("the unit goes with the thousands", () => {
    const energy = { ...column, unit: "kWh" };
    expect(viewIn(330, [rows], energy)?.rows[0]?.[1]).toMatch(/kWh/);
  });
});
