/** What the gallery draws before adding (ADR 0373). */
import { validatePage } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { emptyPageDocument } from "./document";
import { addWidget, initialPicks, previewDocument, type WidgetChoice } from "./insert-widget";
import type { EditorDataset, EditorWidgetType } from "./model";

const dataset: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000001",
  name: "Invented sales",
  columns: [
    { name: "region", type: "text", label: null },
    { name: "amount", type: "decimal", label: null, role: "measure" },
  ],
  parameters: [],
};

const size = { phone: { w: 12, h: 4 }, tablet: { w: 6, h: 4 }, desktop: { w: 6, h: 4 } };
const type: EditorWidgetType = {
  type: "invented",
  version: 1,
  name: { es: "Inventado", en: "Invented" },
  description: { es: "Inventado", en: "Invented" },
  category: "series",
  data: {
    required: true,
    model: false,
    compare: false,
    trend: null,
    totals: null,
    asked: { compare: [], trend: [] },
    slots: [
      {
        name: "value",
        label: { es: "Valor", en: "Value" },
        min: 1,
        max: 1,
        roles: ["measure"],
        types: ["decimal"],
      },
    ],
  },
  sizes: size,
  minSizes: size,
  writes: [],
  optionSchema: {},
};

const choice = (title: string): WidgetChoice => ({
  title,
  dataset,
  fields: initialPicks(type, dataset),
  typeName: "Invented",
});

const widgetsOf = (document: Record<string, unknown>) =>
  document.widgets as { id: string; title?: string; layout: Record<string, unknown> }[];

/** A page with `count` widgets, one under another. */
function pageWith(count: number) {
  let document = emptyPageDocument("Invented page");
  for (let i = 0; i < count; i += 1) {
    document = addWidget(document, type, choice(`Number ${i}`));
  }
  return document;
}

describe("previewDocument", () => {
  it.each([0, 1, 40])("draws only the new widget, at the top, of a page with %i", (count) => {
    const page = pageWith(count);
    const before = structuredClone(page);
    const drawn = previewDocument(page, type, choice("New"));
    expect(widgetsOf(drawn)).toHaveLength(1);
    expect(widgetsOf(drawn)[0]?.title).toBe("New");
    expect(widgetsOf(drawn)[0]?.layout).toEqual(widgetsOf(pageWith(1))[0]?.layout);
    expect(validatePage(drawn).ok).toBe(true);
    expect(page).toEqual(before);
  });

  it("keeps the id and the data the widget will have once added", () => {
    const page = pageWith(2);
    const added = widgetsOf(addWidget(page, type, choice("New"))).at(-1);
    const { layout: _place, ...expected } = added ?? { layout: {} };
    const { layout: _top, ...drawn } = widgetsOf(previewDocument(page, type, choice("New")))[0] ?? {
      layout: {},
    };
    expect(drawn).toEqual(expected);
  });
});
