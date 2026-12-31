/** What the gallery proposes before anything is touched, over data (ADR 0374). */
import { validatePage } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { emptyPageDocument } from "./document";
import { previewDocument } from "./insert-widget";
import type { EditorDataset, EditorModel, EditorSlot, EditorWidgetType } from "./model";
import { PROPOSED_COMPARISON, proposedChoice } from "./proposed-choice";

const column = (name: string, type: "text" | "decimal" | "integer" | "date", role?: "measure") => ({
  name,
  type,
  label: null,
  ...(role === undefined ? {} : { role }),
});

const sales: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000001",
  name: "Invented sales",
  columns: [
    column("region", "text"),
    column("amount", "decimal", "measure"),
    column("day", "date"),
  ],
  parameters: [],
};

const size = { phone: { w: 12, h: 4 }, tablet: { w: 6, h: 4 }, desktop: { w: 6, h: 4 } };
const slot = (name: string, roles: EditorSlot["roles"], min = 1): EditorSlot => ({
  name,
  label: { es: name, en: name },
  min,
  max: 1,
  roles,
  types: ["text", "decimal", "integer", "date"],
});

function widget(
  slots: readonly EditorSlot[],
  more: Partial<NonNullable<EditorWidgetType["data"]>> = {},
  category = "series",
): EditorWidgetType {
  return {
    type: "invented",
    version: 1,
    name: { es: "Inventado", en: "Invented" },
    description: { es: "Inventado", en: "Invented" },
    category,
    data: {
      required: true,
      model: false,
      compare: false,
      trend: null,
      totals: null,
      asked: { compare: [], trend: [] },
      slots: [...slots],
      ...more,
    },
    sizes: size,
    minSizes: size,
    writes: [],
    optionSchema: {},
  };
}

const bars = widget([slot("label", ["dimension"]), slot("value", ["measure"])]);
const propose = (type: EditorWidgetType, dataset: EditorDataset = sales) =>
  proposedChoice(type, { dataset }, "Invented");

describe("proposedChoice", () => {
  it("proposes a field for each required slot, and it can be drawn", () => {
    const choice = propose(bars);
    expect(choice?.fields).toEqual({
      label: [{ column: "region", agg: null }],
      value: [{ column: "amount", agg: "sum" }],
    });
    if (!choice) return;
    const drawn = previewDocument(emptyPageDocument("Invented page"), bars, choice);
    expect(validatePage(drawn).ok).toBe(true);
  });

  it("starts with what the form starts with: a comparison and a date to follow", () => {
    const period = {
      name: "period",
      type: "date_range" as const,
      label: null,
      required: false,
      needsValue: false,
      choices: [],
      column: "day",
    };
    const type = widget([slot("value", ["measure"])], {
      compare: true,
      trend: { max: 1 } as never,
    });
    const choice = propose(type, { ...sales, parameters: [period as never] });
    expect(choice?.compare).toEqual({ against: PROPOSED_COMPARISON, rangeParam: "period" });
    expect(choice?.trend).toBe("day");
  });

  it("proposes nothing when no column says it can be added up", () => {
    const codes = { ...sales, columns: [column("region", "text"), column("code", "integer")] };
    expect(propose(bars, codes)).toBeNull();
  });

  it("proposes nothing over a dataset without columns", () => {
    expect(propose(bars, { ...sales, columns: [] })).toBeNull();
  });

  it("proposes the single column of a dataset that has only one", () => {
    const one = { ...sales, columns: [column("amount", "decimal", "measure")] };
    expect(propose(widget([slot("value", ["measure"])]), one)?.fields.value).toHaveLength(1);
    expect(propose(bars, one)).toBeNull();
  });

  it("proposes the same from the first columns of the widest dataset", () => {
    const wide = {
      ...sales,
      columns: Array.from({ length: 500 }, (_, i) =>
        i % 2 === 0 ? column(`name_${i}`, "text") : column(`total_${i}`, "decimal", "measure"),
      ),
    };
    expect(propose(bars, wide)?.fields).toEqual({
      label: [{ column: "name_0", agg: null }],
      value: [{ column: "total_1", agg: "sum" }],
    });
  });

  it("leaves out controls, content, what reads no data and what would read no field", () => {
    expect(propose(widget([slot("value", ["measure"])], {}, "controls"))).toBeNull();
    expect(propose({ ...bars, data: null })).toBeNull();
    expect(propose(widget([slot("value", ["measure"])], {}, "content"))).toBeNull();
    expect(propose(widget([slot("value", ["measure"], 0)], { required: false }))).toBeNull();
  });

  it("asks a model only of the types that can, and only if it has a metric", () => {
    const model = (role: "measure" | "dimension"): EditorModel => ({
      id: "0197a000-0000-7000-8000-000000000002",
      name: "Invented model",
      currencies: [],
      fields: [
        {
          name: "total",
          label: "Total",
          role,
          type: "decimal",
          levels: [],
          levelRequired: false,
          money: false,
        } as never,
      ],
    });
    const asks = widget([slot("value", ["measure"])], { model: true });
    const source = { model: model("measure") };
    expect(proposedChoice(asks, source, "Invented")?.model?.picks).toEqual({ value: ["total"] });
    expect(proposedChoice(bars, source, "Invented")).toBeNull();
    expect(proposedChoice(asks, { model: model("dimension") }, "Invented")).toBeNull();
  });
});
