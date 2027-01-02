/**
 * The figure in the title of a line, some bars or both (ADR 0426): what its rows do not give is asked
 * of the source, and only while the title says it. A page of sums asks for what it asked before.
 */
import { pageDocument } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { preparePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { buildModel, uuidOf } from "./testing/model-fixture";
import { modelWholes, shapeWholes } from "./wholes";
import { buildWidgetRegistry } from "./widgets";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const model = buildModel(
  { zone: "America/Santiago", weekStart: 1, yearStartMonth: 1, currency: "XAA" },
  ({ measures }) => {
    const ratio = parseFormula("[venta] / [boletas]", { kind: "model" });
    if (!ratio.ok) throw new Error("Not a formula");
    measures.por_boleta = { value: { kind: "formula", formula: ratio.formula } };
  },
);

/** The slot each type draws its measures in. */
const TYPES = [
  ["line-chart", "values"],
  ["bar-chart", "values"],
  ["combo-chart", "lines"],
] as const;
const slotsOf = (type: string, slot: string, measures: readonly string[]) => ({
  axis: ["marca"],
  ...(type === "combo-chart" ? { bars: ["unidades"] } : {}),
  [slot]: [...measures],
});

/** The wholes a chart may need, as the viewer prepares it. */
function wholesOf(
  type: string,
  slots: Readonly<Record<string, readonly string[]>>,
  options: object,
) {
  const box = { x: 0, y: 0, w: 12, h: 6 };
  const measures = Object.entries(slots).flatMap(([slot, names]) => (slot === "axis" ? [] : names));
  const page = preparePageWidgets(
    {
      schemaVersion: pageDocument.currentVersion,
      title: "Brands",
      datasets: {},
      models: { shop: { id: uuidOf(99) } },
      measures: {},
      variables: {},
      widgets: [
        {
          id: "chart",
          type,
          typeVersion: registry.get(type)?.manifest.version ?? 0,
          title: "Brands",
          layout: { phone: box, tablet: box, desktop: box },
          options,
          modelData: { model: "shop", measures, by: [{ dimension: "marca" }], slots },
        },
      ],
    },
    registry,
  );
  if (!page.ok) throw new Error(JSON.stringify(page.problems));
  const [chart] = page.widgets;
  if (chart?.status !== "ready") throw new Error(JSON.stringify(chart));
  return { wholes: chart.wholes ?? {}, measures };
}

const asked = (
  type: string,
  slot: string,
  names: readonly string[],
  options: object = {},
  limit: { rest: boolean } | null = null,
) => {
  const slots = slotsOf(type, slot, names);
  const { wholes, measures } = wholesOf(type, slots, options);
  const question = { measures, by: [{ dimension: "marca" }], limit, sort: [{ field: "marca" }] };
  return modelWholes(model, question, slots, wholes);
};

describe.each(TYPES)("the figure in the title of a %s, over a model", (type, slot) => {
  it.each([
    ["a ratio", "por_boleta"],
    ["a distinct count", "boletas"],
    ["a snapshot", "existencias"],
  ])("is asked of the source for %s, without cuts", (_, measure) => {
    const [whole, another] = asked(type, slot, [measure]);
    expect(another).toBeUndefined();
    expect(whole?.name).toBe("whole");
    expect(whole?.question).toMatchObject({ by: [], limit: null, sort: [] });
    expect(whole?.question.measures).toContain(measure);
    expect(whole?.slots).not.toHaveProperty("axis");
  });

  it("is not asked for when the rows give it, nor while the title says nothing", () => {
    expect(asked(type, slot, ["venta"])).toEqual([]);
    // A cap of rows: what is drawn adds up to what is said of it.
    expect(asked(type, slot, ["venta"], {}, { rest: false })).toEqual([]);
    expect(asked(type, slot, ["por_boleta"], { headline: "none" })).toEqual([]);
  });
});

describe("the figure of a title over a dataset", () => {
  const shape = (agg: "sum" | "max" | "avg") => ({
    shape: {
      groupBy: ["marca"],
      measures: [{ name: "figure", agg, field: "monto" }],
    },
    slots: { axis: ["marca"], values: ["figure"] },
  });
  const { wholes } = wholesOf("line-chart", slotsOf("line-chart", "values", ["por_boleta"]), {});
  const needs = (agg: "sum" | "max" | "avg", compared: boolean) => [
    ...shapeWholes(shape(agg), wholes, new Map([["figure", agg]]), undefined, compared).keys(),
  ];

  it("compared or not, a sum and a highest ask for what they asked before", () => {
    for (const compared of [false, true]) {
      expect(needs("sum", compared)).toEqual([]);
      expect(needs("max", compared)).toEqual([]);
      expect(needs("avg", compared)).toEqual(["whole"]);
    }
  });

  it("the whole of some parts is still asked for with its comparison (ADR 0404)", () => {
    const parts = { whole: { cuts: {} } };
    const of = (compared: boolean) =>
      shapeWholes(shape("sum"), parts, new Map([["figure", "sum"]]), undefined, compared).size;
    expect([of(false), of(true)]).toEqual([0, 1]);
  });
});
