/**
 * The total of a table over a model (ADR 0403): what its rows do not add up to is asked of the source.
 * It was declared by nobody, so the row of totals was left
 * empty under a snapshot, a ratio and a distinct count that the source knew.
 */
import { pageDocument } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { preparePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { buildModel, uuidOf } from "./testing/model-fixture";
import { modelWholes } from "./wholes";
import { buildWidgetRegistry } from "./widgets";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const current = registry.get("table")?.manifest.version ?? 0;
const model = buildModel(
  { zone: "America/Santiago", weekStart: 1, yearStartMonth: 1, currency: "XAA" },
  ({ measures }) => {
    const ratio = parseFormula("[venta] / [boletas]", { kind: "model" });
    if (!ratio.ok) throw new Error("Not a formula");
    measures.por_boleta = { value: { kind: "formula", formula: ratio.formula } };
  },
);

/** The wholes a table saved with that version may need, as the viewer prepares it. */
function wholesOf(version: number, measures: readonly string[], options: object) {
  const box = { x: 0, y: 0, w: 12, h: 6 };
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
          id: "brands",
          type: "table",
          typeVersion: version,
          title: "Brands",
          layout: { phone: box, tablet: box, desktop: box },
          options,
          modelData: {
            model: "shop",
            measures,
            by: [{ dimension: "marca" }],
            slots: { columns: ["marca", ...measures] },
          },
        },
      ],
    },
    registry,
  );
  if (!page.ok) throw new Error(JSON.stringify(page.problems));
  const [table] = page.widgets;
  if (table?.status !== "ready") throw new Error(JSON.stringify(table));
  return table.wholes ?? {};
}
const asked = (version: number, measures: readonly string[], options: object = {}) =>
  modelWholes(
    model,
    { measures, by: [{ dimension: "marca" }], limit: null, sort: [{ field: "marca" }] },
    { columns: ["marca", ...measures] },
    wholesOf(version, measures, options),
  );

describe("the total of a table over a model", () => {
  it.each([
    ["a snapshot", "existencias"],
    ["a ratio", "por_boleta"],
    ["a distinct count", "boletas"],
  ])("is asked of the source for %s, with every measure and without cuts", (_, measure) => {
    const measures = ["unidades", measure];
    expect(asked(current, measures)).toEqual([
      {
        name: "totals",
        question: { measures, by: [], limit: null, sort: [] },
        slots: { columns: measures },
      },
    ]);
  });

  it("is not asked for when the rows add up to it", () => {
    expect(asked(current, ["unidades", "venta"])).toEqual([]);
  });

  it("is asked for the same in a table saved with a version that already showed it", () => {
    for (let version = 8; version <= current; version += 1) {
      expect(asked(version, ["existencias"]).map(({ name }) => name)).toEqual(["totals"]);
    }
  });

  it("is not asked for in one that does not show it, as those saved before (ADR 0463)", () => {
    for (let version = 4; version < 8; version += 1) {
      expect(asked(version, ["existencias"])).toEqual([]);
    }
    expect(asked(current, ["existencias"], { showTotals: false })).toEqual([]);
  });
});
