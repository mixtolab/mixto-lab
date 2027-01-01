/** What a person reads of a heat map (ADR 0193 and 0396). */
import type { WidgetInteractions, WidgetResult } from "@mixto/widgets";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpotCard } from "./card";
import Heatmap from "./component";
import type { Spot } from "./layout";
import { DEFAULT_OPTIONS, type HeatmapOptions } from "./options";
import { COLUMNS, ROWS, readMap, WHOLE } from "./read";
import { sayerOf } from "./say";
import {
  type Drawn,
  dimension,
  drawWith,
  ENVIRONMENT,
  mapOf,
  markup,
  measure,
  resultOf,
  roomOf,
  textOf,
} from "./testing";

let across = 900;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
beforeEach(() => {
  across = 900;
});

const draw = (main: WidgetResult, options: unknown = {}, more: Drawn = {}) =>
  drawWith((props) => <Heatmap {...props} />, main, options, more);
const count = (html: string, part: string) => html.split(part).length - 1;

const CALLS = mapOf([
  ["Mon", "Morning", 12],
  ["Mon", "Evening", 30],
  ["Tue", "Morning", 7],
  ["Tue", "Evening", null],
  ["Wed", "Morning", 21],
]);

describe("the heat map", () => {
  it("is a table with its rows from top to bottom as they arrive, and its figures", () => {
    const { html, text } = draw(CALLS);
    expect(html).toContain('<table aria-label="A measure where two dimensions cross"');
    expect(html.indexOf("Morning</th>")).toBeLessThan(html.indexOf("Evening</th>"));
    expect(html.indexOf("Morning</th>")).toBeGreaterThan(0);
    expect(text).toMatch(/Morning 12 7 21 40 Evening 30 – No value 30/);
    expect(count(html, "data-heat-cell")).toBe(4);
    expect(count(html, "data-heat-blank")).toBe(1);
  });

  it("says first where the highest and the lowest are, and what everything comes to", () => {
    const { text } = draw(CALLS);
    expect(text).toMatch(/Highest 30 Evening, Mon/);
    expect(text).toMatch(/Lowest 7 Morning, Tue/);
    expect(text).toMatch(/Total 70 35 per row/);
    const quiet = draw(CALLS, { facts: [], showScale: false }).text;
    expect(quiet).not.toMatch(/Highest|Lowest/);
  });

  it("says above what was chosen, in its order and with its name", () => {
    const facts = [
      { says: "whole", name: "All week" },
      { says: "low", name: " Quietest ", detail: false },
    ];
    const { text } = draw(CALLS, { facts, sums: "none", showScale: false });
    expect(text).toMatch(/^All week 70 35 per row Quietest 7 Mon Mon Tue/);
    expect(text).not.toMatch(/Highest|Lowest|Total/);
    // Which cell stands out is another choice: it does not take a figure away.
    expect(draw(CALLS, { mark: "low" }).text).toMatch(/Highest 30/);
  });

  it("counts what goes past a value and what does not", () => {
    const facts = [{ says: "rest" }, { says: "past" }, { says: "high", name: "Best" }];
    const under = { facts, paint: "under", limit: 12 };
    expect(draw(CALLS, under).text).toMatch(/^12 or more 3 of 4 Under 12 1 of 4 Best 30/);
    expect(draw(CALLS, { ...under, painted: "over" }).text).toMatch(
      /^12 or less 2 of 4 Over 12 2 of 4/,
    );
    // Without a value that splits there is nothing to count.
    expect(draw(CALLS, { facts }).text).toMatch(/^Best 30/);
  });

  it("the total has the name it was given, wherever it is said", () => {
    const { html, text } = draw(CALLS, { sumsName: "Calls" });
    expect(text).toMatch(/Calls 70/);
    expect(html).toContain('title="Calls"');
    expect(text).not.toContain("Total");
  });

  it("without bars, what each column comes to is one more row", () => {
    const { html, text } = draw(CALLS, { showBars: false });
    expect(html).not.toContain("data-heat-bar");
    // What is added is not in the scale of its cells.
    expect(html).not.toContain("data-heat-sum");
    expect(text).toMatch(/30 – No value 30 Total 42 7 21 70$/);
    expect(draw(CALLS, { showBars: false, sums: "rows" }).text).toMatch(/No value 30$/);
  });

  it("the names that were hidden are still heard", () => {
    const seen = (names: string) => {
      const { html } = draw(CALLS, { names });
      const heard = (name: string) => html.includes(`<span class="sr-only">${name}</span>`);
      return [html.includes("Morning</th>"), heard("Morning"), html.includes("Mon</span></span>")];
    };
    expect(seen("both")).toEqual([true, false, true]);
    expect(seen("rows")).toEqual([true, false, false]);
    expect(seen("columns")).toEqual([false, true, true]);
    expect(seen("none")).toEqual([false, true, false]);
  });

  it("says it in Spanish too", () => {
    const { text } = draw(CALLS, {}, { language: "es" });
    expect(text).toMatch(/Más alto 30 Evening, Mon/);
    expect(text).toMatch(/Total 70 35 por fila/);
  });

  it("with an average says what was asked for, in cells of the same scale", () => {
    const share = measure("seen", {
      label: "Attendance",
      agg: "avg",
      type: "decimal",
      format: "percent",
    });
    const rows = [
      ["Mar", "1st", 0.958_123],
      ["Apr", "1st", 0.712_349],
      ["Mar", "2nd", 0.9],
      ["Apr", "2nd", 0.84],
    ];
    const asked = {
      [ROWS]: resultOf(
        [dimension("where"), share],
        [
          ["1st", 0.9012],
          ["2nd", 0.8034],
        ],
        { y: ["where"], value: ["seen"] },
      ),
      [COLUMNS]: resultOf(
        [dimension("when"), share],
        [
          ["Mar", 0.93],
          ["Apr", 0.77],
        ],
        { x: ["when"], value: ["seen"] },
      ),
      [WHOLE]: resultOf([share], [[0.8567]], { value: ["seen"] }),
    };
    const chosen = { paint: "under", limit: 0.85, decimals: 1 };
    const { html, text } = draw(mapOf(rows, share), chosen, { extra: asked });
    expect(text).toMatch(/Under 85% 2 of 4/);
    expect(text).toMatch(/Average 85\.7% of everything/);
    expect(count(html, 'data-heat-sum="row"')).toBe(2);
    expect(count(html, 'data-heat-sum="column"')).toBe(2);
    expect(count(html, 'data-heat-sum="whole"')).toBe(1);
    // The ends of the scale are written like the figures, and not with all their decimals.
    expect(text).toMatch(/71\.2% 85% 95\.8%/);
    // Nobody asked for it: nothing takes its place.
    const without = draw(mapOf(rows, share), chosen);
    expect(without.html).not.toContain("data-heat-sum");
    expect(without.text).not.toMatch(/Average/);
  });

  it("figures on both sides of zero are not one a paler shade of the other", () => {
    const { html, text } = draw(
      mapOf([
        ["a", "x", -40],
        ["b", "x", 50],
        ["a", "y", 10],
        ["b", "y", 5],
      ]),
    );
    expect(text).toMatch(/Under 0 1 of 4/);
    expect(html).toContain("data-heat-limit");
  });

  it("says what is not drawn", () => {
    const twice = mapOf([...CALLS.rows, ["Mon", "Morning", 99], ["Thu", "Night", 1]]);
    const { text } = draw(twice, { maxColumns: 3, maxRows: 2 });
    expect(text).toContain("1 repeated cell is not drawn: the first one counts.");
    expect(text).toMatch(/1 more column/);
    const none = draw(mapOf([["Mon", "Morning", null]]));
    expect(none.html).not.toContain("<table");
    expect(none.text).not.toBe("");
  });

  it("on a phone the figures that do not fit in the cells are still heard", () => {
    across = 340;
    const hours = mapOf(
      ["Mon", "Tue"].flatMap((day, y) =>
        Array.from({ length: 24 }, (_, x) => [x, day, 100 + x + y]),
      ),
      measure("seen"),
      dimension("when", { type: "integer" }),
    );
    const { html } = draw(hours);
    expect(html).toContain('<span class="sr-only">123</span>');
    expect(html).not.toMatch(/<td[^>]*>123</);
  });

  it("no name of the data is shown as the database has it", () => {
    const raw = draw(mapOf(CALLS.rows, measure("net_calls_total"))).html;
    expect(raw).not.toContain("net_calls_total");
  });
});

describe("the name of the map says how to choose in it (ADR 0205)", () => {
  const interactions: WidgetInteractions = {
    events: { select: { writes: ["metric"], selects: [], clears: [], opens: false } },
    variables: {},
    emit: () => {},
  };

  it("with interactions in `select`, by a click or a tap", () => {
    const label = (more: Drawn) =>
      /<table aria-label="([^"]*)"/.exec(draw(CALLS, {}, more).html)?.[1];
    expect(label({ interactions })).toMatch(/not with the keyboard yet\.$/);
    expect(label({ interactions, language: "es" })).toMatch(/con el teclado, todavía no\.$/);
    expect(label({})).toBe("A measure where two dimensions cross");
  });

  it("hears it around what arrives, which is cut until it does", () => {
    const { html } = draw(CALLS, {}, { interactions });
    expect(html).toMatch(/<div class="relative cursor-pointer"><div data-enter="line"/);
    expect(draw(CALLS).html).not.toContain("relative cursor-pointer");
  });
});

/** The card of a place, with the texts of the app. */
function Card({
  main,
  spot,
  chosen,
}: {
  main: WidgetResult;
  spot: Spot;
  chosen: Partial<HeatmapOptions>;
}) {
  const reading = readMap(main, {}, DEFAULT_OPTIONS);
  const say = sayerOf({
    reading,
    chosen: DEFAULT_OPTIONS,
    write: writers({ environment: ENVIRONMENT, reasonText: (reason) => reason }),
    environment: ENVIRONMENT,
    t: useTranslations("widgets.heatmap"),
    shared: useTranslations("widgets.shared"),
  });
  return (
    <SpotCard spot={spot} reading={reading} say={say} chosen={{ ...DEFAULT_OPTIONS, ...chosen }} />
  );
}

describe("what is said of a place", () => {
  const said = (spot: Spot, main = CALLS, chosen: Partial<HeatmapOptions> = {}) =>
    textOf(markup(<Card main={main} spot={spot} chosen={chosen} />));

  it("names its row and its column, and compares it with both", () => {
    // Of what each one comes to on its own: 40 in 3 cells, and 42 in 2.
    expect(said({ x: 0, y: 0 })).toBe(
      "Morning, Mon Seen 12 Average, Morning 13.3 -1.3 Average, Mon 21 -9",
    );
  });

  it("of a whole row, or a whole column, what it comes to and its ends", () => {
    expect(said({ x: null, y: 0 })).toBe(
      "Morning Total 40 Of the total 57.1% Highest: Wed 21 Lowest: Tue 7",
    );
    expect(said({ x: 2, y: null })).toMatch(/^Wed Total 21 .* Highest: Morning 21$/);
  });

  it("leaves out what was not wanted in it", () => {
    expect(said({ x: 0, y: 0 }, CALLS, { showUsual: false })).toBe("Morning, Mon Seen 12");
    const row = { x: null, y: 0 };
    expect(said(row, CALLS, { showShare: false })).toBe(
      "Morning Total 40 Highest: Wed 21 Lowest: Tue 7",
    );
    expect(said(row, CALLS, { showEnds: false })).toBe("Morning Total 40 Of the total 57.1%");
  });

  it("writes an average as precise as it is, and money as its currency does", () => {
    const read = (agg: number[], more: object = {}) =>
      said(
        { x: 0, y: 0 },
        mapOf(
          [...agg.map((value, x) => [`c${x}`, "x", value]), ["c0", "y", 1]],
          measure("seen", more),
        ),
      );
    expect(read([3, 2, 5])).toContain("Average, x 3.33 -0.33");
    expect(read([1200, 851, 900])).toContain("Average, x 984 +216");
    expect(read([0.04, 0.01], { type: "decimal" })).toContain("Average, x 0.025 +0.015");
    const euros = { type: "decimal", format: "currency", currency: "EUR" };
    expect(read([3, 2, 5], euros)).toContain("Average, x €3.33 -€0.33");
    // One that says how many decimals it has is compared with those.
    const degrees = { type: "decimal", agg: "max", unit: "°C", decimals: 1 };
    expect(read([10.7, 2.567], degrees)).toContain("Highest, c0 10.7 °C the same");
    // What only the noise of a calculation tells apart is the same, and a large one is not cut.
    expect(read([0.3, 0.1 + 0.2, 0.3], { type: "decimal" })).toContain("Average, x 0.3 the same");
    expect(read([2_000_000_000_003, 2_000_000_000_000])).toContain(" +1.5 ");
    // Abbreviated, as all the others of its map.
    expect(read([5_000_000, 2_400_000], euros)).toContain("Average, x €3.7M +€1.3M");
  });

  it("without a value it says so, and one that is the same says that it is", () => {
    expect(said({ x: 1, y: 1 })).toBe("Evening, Tue No value");
    const even = mapOf([
      ["a", "x", 5],
      ["b", "x", 5],
      ["a", "y", 1],
    ]);
    // With equal ones in its row there is nothing to be told apart by it.
    expect(said({ x: 0, y: 0 }, even)).toMatch(/Average, a 3 \+2$/);
  });
});
