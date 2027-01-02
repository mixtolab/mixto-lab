/** What the bars of version 3 ask the chart for, and what is written around them (ADR 0336). */
import { checkChartOption } from "@mixto/charts";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { ACCENTS } from "@mixto/widgets-kit/choices";
import { measureOf } from "@mixto/widgets-kit/figures";
import { writers } from "@mixto/widgets-kit/numbers";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { seriesOption } from "@mixto/widgets-kit/series";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { cutTo, stepFor } from "./limit";
import { type BarContrast, barPlan, chosenIn, contrastsIn, partsIn, seenIn } from "./model";
import { readOptions } from "./options";
import { columnsThatFit, type RowColumn, Rows } from "./rows";
import { rowColumns, type Sayer, sayRows, within } from "./said";
import { axisPlan, type BarsAsked, barsPlan, columnsPlan } from "./upright";

const environment = { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const measure = (name: string): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: "sum",
});
const months: WidgetResult = {
  columns: [{ name: "month", type: "date", role: "dimension" }, measure("sold"), measure("goal")],
  rows: [
    ["2031-01-01", 10, 8],
    ["2031-02-01", 5, 9],
    ["2031-03-01", 7, 7],
  ],
  slots: { axis: ["month"], values: ["sold", "goal"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
};
/** The same months, against those of the year before. */
const compared: WidgetResult = {
  ...months,
  slots: { axis: ["month"], values: ["sold"] },
  comparison: {
    measures: ["sold"],
    values: [["9"], ["9"], ["9"]],
    against: { kind: "previous_year" },
    periods: {
      current: { from: "2031-01-01", to: "2031-03-31" },
      comparison: { from: "2030-01-01", to: "2030-03-31" },
      inProgress: false,
    },
  },
};
const names: WidgetResult = {
  ...months,
  columns: [{ name: "place", type: "text", role: "dimension" }, measure("sold"), measure("goal")],
  rows: [
    ["north", 10, 8],
    ["south", 30, 20],
    ["east", 20, 25],
    [null, 40, 50],
  ],
  slots: { axis: ["place"], values: ["sold", "goal"] },
  restRow: 3,
  rowsBeforeLimit: 4,
};

function read(main: WidgetResult, options: object, told: number | null = null) {
  const chosen = readOptions(options);
  const parts = partsIn(main, chosen);
  const seen = seenIn(parts, chosen, 0, write.comparable);
  const [first] = seen.shown;
  if (!first) throw new Error("no series");
  const { references } = chosen.marks;
  const contrasts = contrastsIn(
    main,
    [first],
    first.own,
    seen.quiet,
    references,
    write.comparable,
    { period: null, reference: "reference" },
  );
  const contrast = chosenIn(contrasts, null, references);
  const asked: BarsAsked = {
    keys: measureOf(main, "axis", 0),
    seen,
    told: told === null ? null : (seen.shown[told] ?? null),
    contrast,
    beside: new Map<string, BarContrast>(),
    chosen,
    goodWhen: chosen.goodWhen,
    restName: "Others",
  };
  return { asked, chosen, contrasts, contrast, seen, plan: barPlan(main, chosen) };
}
const each = (count: number) => Array.from({ length: count }, (_, at) => ({ from: at, to: at }));

describe("what the bars are painted against", () => {
  it("is the goal, which is not one more series beside them", () => {
    const { asked, plan } = read(months, { styles: ["solid", "target"] });
    const [bar, ...others] = barsPlan(asked, { groups: each(3), level: "row" }, plan, null).series;
    expect(others).toEqual([]);
    expect(bar?.pieces).toMatchObject({ kind: "goal", against: [8, 9, 7], full: [2] });
    // On an axis the goal is still said when it is pointed at, but no other bar is drawn.
    const drawn = axisPlan(asked, 3, plan, null);
    expect(drawn.series.map(({ type, unseen }) => [type, unseen ?? false])).toEqual([
      ["bar", false],
      ["line", true],
    ]);
    expect(() => checkChartOption(seriesOption(months, drawn))).not.toThrow();
  });

  it("a goal takes the color chosen for its series, and it is gray without one", () => {
    const pieces = (colors: readonly string[]) => {
      const { asked, plan } = read(months, { styles: ["solid", "target"], colors });
      const groups = { groups: each(3), level: "row" as const };
      const [bar] = barsPlan(asked, groups, plan, null).series;
      return [bar?.color, bar?.pieces?.place];
    };
    expect(pieces(["auto", "chart4"])).toEqual(["chart1", 3]);
    expect(pieces([])).toEqual(["chart1", undefined]);
    expect(pieces(["chart2"])).toEqual(["chart2", undefined]);
  });

  it("the other period takes its own color, wherever it is said", () => {
    const against = (color?: "chart5") => {
      const [first] = partsIn(compared, readOptions({}));
      if (!first) throw new Error("no series");
      const period = { name: "last year", lead: "last year" };
      const names = { period, color, reference: "reference" };
      const comparable = write.comparable;
      const [what] = contrastsIn(compared, [first], first.own, [], [], comparable, names);
      return {
        what,
        said: sayRows("sold", first.own, [first], what ?? null, null, sayer({}, true)),
      };
    };
    const { what, said } = against("chart5");
    expect(what).toMatchObject({ kind: "compared", color: "chart5", values: ["9", "9", "9"] });
    expect(said?.base?.swatch).toContain("bg-chart-5");
    expect(against().said?.base?.swatch).not.toMatch(/bg-chart-\d/);
  });

  it("whatever is chosen can be drawn, with a goal or without a single row", () => {
    const nothing = { ...months, rows: [], rowsBeforeLimit: 0 };
    const chosen = [
      {},
      { bySign: true, goodWhen: "down" },
      { lastIsOpen: true },
      { fill: "full", lastInFull: false },
      { stacked: true },
      { horizontal: true },
    ];
    for (const main of [months, names, nothing]) {
      for (const styles of [["solid", "target"], ["solid", "muted"], []]) {
        for (const one of chosen) {
          const { asked, plan } = read(main, { ...one, styles });
          const count = main.rows.length;
          const drawn = [
            axisPlan(asked, count, plan, null),
            barsPlan(asked, { groups: each(count), level: "row" }, plan, null),
          ];
          for (const it of drawn) {
            const said = JSON.stringify({ ...one, styles, count });
            expect(() => checkChartOption(seriesOption(main, it)), said).not.toThrow();
          }
        }
      }
    }
  });

  it("a chart made before is asked for as it was, whatever it had", () => {
    const upgrade = widget.upgrades?.[2];
    if (!upgrade) throw new Error("no upgrade");
    const two = { ...months.slots };
    const single = { ...months, slots: { ...two, values: ["sold"] } };
    const marks = {
      references: [{ label: "Least", kind: "value", value: 6 }],
      valueBands: [{ label: "Fine", from: 5, to: 9 }],
      annotations: [{ label: "Peak", at: "2031-01-01", series: 0 }],
    };
    for (const [main, before] of [
      [single, {}],
      [single, { bySign: true, showValueAxis: false }],
      [single, marks],
      [months, {}],
      [months, { stacked: true, names: ["Sold", "Goal"] }],
      [months, { horizontal: true, ...marks }],
      [months, { stacked: true, horizontal: true }],
      [names, {}],
    ] as const) {
      const { options } = upgrade({ options: before });
      const { asked, plan } = read(main, options as object);
      const drawn = seriesOption(main, axisPlan(asked, main.rows.length, plan, null));
      const was = {
        ...plan,
        // Said out loud, they are what each one had without saying it: its place in the palette,
        // the ends of its values and one more bar for the others.
        series: plan.series.map((part, at) => ({ ...part, color: ACCENTS[at] })),
        reach: { from: null, to: null },
        rest: { name: "Others", drawn: "bar" as const },
      };
      expect(drawn, JSON.stringify(before)).toEqual(seriesOption(main, was));
    }
  });

  it("only what was chosen goes in full, also when all of them would", () => {
    for (const fill of ["soft", "full"]) {
      const { asked, plan } = read(months, { styles: ["solid", "target"], fill });
      const drawn = barsPlan(asked, { groups: each(3), level: "row" }, plan, { from: 1, to: 1 });
      expect(drawn.series[0]?.pieces?.full, fill).toEqual([1]);
    }
    const { asked, plan } = read(months, { styles: ["solid", "target"], fill: "full" });
    const all = barsPlan(asked, { groups: each(3), level: "row" }, plan, null);
    expect(all.series[0]?.pieces?.full).toBe(true);
  });

  it("among names, the last one is not the one of now", () => {
    const { asked, plan } = read(names, { styles: ["solid", "target"] });
    const [bar] = barsPlan(asked, { groups: each(4), level: "row" }, plan, null).series;
    expect(bar?.pieces?.full).toEqual([]);
  });

  it("the part that is told apart goes at the base, in full, and the others behind", () => {
    const { asked, plan } = read(months, { stacked: true }, 1);
    const drawn = barsPlan(asked, { groups: each(3), level: "row" }, plan, null).series;
    expect(drawn.map(({ name, pieces }) => [name, pieces?.full, pieces?.strength])).toEqual([
      ["goal", true, "part"],
      ["sold", undefined, "behind"],
    ]);
  });

  it("how far the axis goes and what the others are called are those of the page", () => {
    const { asked, plan } = read(names, { axisMin: -5, axisMax: 90, rest: "none" });
    const drawn = barsPlan(
      { ...asked, restName: "The rest" },
      { groups: each(4), level: "row" },
      plan,
      null,
    );
    expect(drawn.reach).toEqual({ from: -5, to: 90 });
    expect(drawn.rest).toEqual({ name: "The rest", drawn: "none" });
  });
});

describe("the axes of the page", () => {
  const drawn = (options: object) => {
    const { asked, plan } = read(months, { figures: "axis", ...options });
    const option = seriesOption(months, axisPlan(asked, 3, plan, null));
    expect(() => checkChartOption(option)).not.toThrow();
    return { xAxis: option.xAxis, yAxis: option.yAxis };
  };
  const said = {
    axisMin: 4,
    axisMax: 60,
    valueTitle: "Trips",
    categoryTitle: "Month",
    showCategories: false,
    gridLines: false,
  };

  it("say their title, up to where they go, and what is seen of them, also sideways", () => {
    const { xAxis, yAxis } = drawn(said);
    const lying = drawn({ ...said, horizontal: true });
    for (const [names, values] of [
      [xAxis, yAxis],
      [lying.yAxis, lying.xAxis],
    ]) {
      expect(names).toMatchObject({ type: "category", name: "Month", axisLabel: { show: false } });
      expect(values).toMatchObject({ name: "Trips", splitLine: { show: false } });
      // An end that cut the bars would say another amount: they only make the axis longer.
      expect(values).toMatchObject({ reach: { from: 4, to: 60 } });
      expect(values).not.toHaveProperty("min");
      expect(values).not.toHaveProperty("max");
    }
  });

  it("of which nothing was said are left as they were", () => {
    const { xAxis, yAxis } = drawn({});
    for (const axis of [xAxis, yAxis]) {
      expect(axis).not.toHaveProperty("name");
      expect(axis).not.toHaveProperty("splitLine");
      expect(axis).not.toHaveProperty("axisLabel");
    }
  });

  it("go beside the columns too, if both are asked for", () => {
    const scaleOf = (figures: string) => {
      const { asked, plan, chosen, contrasts } = read(months, { figures });
      const upright = { ...asked, view: months, own: null, contrasts, tried: [] };
      const more = { onContrast: () => {}, onTell: () => {} };
      const split = { names: "w-16" as const, after: null, start: 64, end: 0 };
      const shape = { groups: each(3), level: "row" as const, split };
      return columnsPlan({ ...upright, ...more, chosen }, shape, plan, null, 20).columns;
    };
    expect(scaleOf("both")).toEqual({ start: 64, inset: 20, scale: true });
    expect(scaleOf("columns")).toMatchObject({ scale: false });
  });
});

const sayer = (options: object, dated: boolean): Sayer => ({
  chosen: readOptions(options),
  goodWhen: "up",
  write,
  shared: (key, values) => (values ? `${key} ${Object.values(values).join(" ")}` : key),
  when: (range) => (range === null ? "" : `${range.from}-${range.to}`),
  against: (contrast) => contrast,
  dated,
  whole: () => undefined,
});

describe("what is said over some bars", () => {
  it("is of all of them, or only of those that were chosen", () => {
    const { contrast } = read(months, { styles: ["solid", "target"] });
    const own = measureOf(months, "values", 0);
    const all = sayRows("Sold", own, [], contrast, null, sayer({}, true));
    expect(all?.value).toBe(22);
    const chosen = sayRows("Sold", own, [], contrast, { from: 1, to: 1 }, sayer({}, true));
    expect(chosen?.value).toBe(5);
    expect(within(own, { from: 1, to: 2 }).values).toEqual([5, 7]);
  });

  it("a level of each one is not a total they are measured against", () => {
    const { contrast } = read(
      { ...months, slots: { ...months.slots, values: ["sold"] } },
      { references: [{ label: "Least", kind: "value", value: 6 }] },
    );
    const own = measureOf(months, "values", 0);
    expect(contrast?.kind).toBe("limit");
    expect(JSON.stringify(sayRows("Sold", own, [], contrast, null, sayer({}, true)))).not.toContain(
      "Least",
    );
    expect(
      JSON.stringify(sayRows("Sold", own, [], contrast, { from: 0, to: 0 }, sayer({}, true))),
    ).toContain("Least");
  });
});

describe("the bars that lie", () => {
  const room = (width: number): PlotRoom => ({
    width,
    inset: 20,
    names: [64, 80, 96, 112, 128, 144],
    margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
    widthOf: (text) => text.length * 7,
  });
  function columnsOf(options: object): readonly RowColumn[] {
    const { seen, contrasts } = read(names, { styles: ["solid", "target"], ...options });
    const own = { name: "Sold", measure: measureOf(names, "values", 0) };
    return rowColumns(names, seen, null, own, contrasts, sayer(options, false), {
      share: "Share",
      called: readOptions(options).words.difference,
      versus: (name) => `vs ${name}`,
    });
  }
  const draw = (options: object = {}, most = 12) =>
    renderToStaticMarkup(
      <Rows
        view={names}
        names={["North", "South", "East", "Others"]}
        columns={columnsOf(options)}
        tint="text-chart-1"
        strong={false}
        signs={null}
        reach={Math.abs(readOptions(options).axes.maximum ?? 0)}
        rest={readOptions(options).rest}
        most={most}
        named={readOptions(options).axes.showCategories}
        ruled={readOptions(options).axes.gridLines}
        chosen={null}
        onChoose={() => {}}
        texts={{
          caption: "Sold by place",
          head: "Place",
          sortBy: (name) => `Sort by ${name}`,
          others: (count) => `${count} more`,
          all: "See all",
          fewer: "See fewer",
        }}
      />,
    );
  const said = (html: string) =>
    html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  it("say their figure, their change, their share and what they go against", () => {
    const columns = columnsOf({});
    expect(columns.map(({ name }) => name)).toEqual(["Sold", "vs goal", "Share", "goal"]);
    expect(columns.map(({ text }) => text(0))).toEqual(["10", "+25%", "10.0%", "8"]);
    // Of several together, the change is that of what they add up to.
    expect(columns[1]?.together([0, 1])).toBe("+43%");
  });

  it("their change is called as it was written", () => {
    const columns = columnsOf({ differenceName: "Gap" });
    expect(columns.map(({ name }) => name)).toEqual(["Sold", "Gap", "Share", "goal"]);
  });

  it("the figures that are not wanted are not there", () => {
    const columns = columnsOf({ differences: "none", showShare: false });
    expect(columns.map(({ name }) => name)).toEqual(["Sold", "goal"]);
    expect(columnsOf({ changeDecimals: 2 })[1]?.text(1)).toBe("+50.00%");
  });

  it("the first one stays, and the others go while they fit", () => {
    const columns = columnsOf({});
    expect(columnsThatFit(columns, 4, room(100))).toBe(1);
    expect(columnsThatFit(columns, 4, room(900))).toBe(columns.length);
  });

  it("the ones that do not fit at first are said, and asked for", () => {
    expect(said(draw({}, 2))).toMatch(/2 more/);
    expect(said(draw({}, 2))).toContain("See all");
    expect(said(draw())).not.toContain("See all");
  });

  it("go as far as the page says, so that two charts can be read side by side", () => {
    const longest = (html: string) => /data-share="([^"]*)"/g.exec(html)?.[1];
    expect(longest(draw())).toBe("33.3");
    expect(longest(draw({ axisMax: 100 }))).toBe("10");
    expect(longest(draw({ axisMax: 5 }))).toBe("33.3");
  });

  it("without names or lines, the names are still heard", () => {
    const bare = draw({ showCategories: false, gridLines: false });
    expect(said(bare)).toBe(said(draw()));
    expect(bare).toMatch(/<span class="sr-only">North<\/span>/);
    expect(bare).not.toContain("border-border/60");
    expect(draw()).toContain("border-border/60");
  });

  it("are a table: whoever does not see it hears the head of each figure", () => {
    const html = draw();
    expect(html).toContain("<caption");
    expect(html.match(/<th[^>]*scope="col"/g)?.length).toBe(5);
    expect(html.match(/<th[^>]*scope="row"/g)?.length).toBe(4);
  });
});

it("what a level is called is cut only where it does not fit", () => {
  const widthOf = (text: string) => text.length * 7;
  expect(cutTo("Maximum", 49, widthOf)).toBe("Maximum");
  expect(cutTo("The longest wait", 70, widthOf)).toBe("The longe…");
  expect(cutTo("The longest wait", 35, widthOf)).toBe("The…");
  expect(cutTo("Maximum", 3, widthOf)).toBe("");
});

describe("the step of a level that is moved", () => {
  it("is a round one for what the bars go from and to, however big or small", () => {
    expect(stepFor(100)).toBe(1);
    expect(stepFor(45)).toBe(0.5);
    expect(stepFor(120_000)).toBe(2000);
    expect(stepFor(0.03)).toBeCloseTo(0.0005);
    expect(stepFor(0)).toBe(1);
  });
});
