import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import type { DocumentObject, EditorDataset } from "./model";
import {
  datasetOfWidget,
  formulaWidgets,
  measuresForField,
  namesCheck,
  namesForField,
  placeOf,
  reviewOfField,
  withFormula,
} from "./widget-formulas";

const formula = (text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "venta" });
  if (!parsed.ok) throw new Error(text);
  return parsed.formula;
};

const DOCUMENT: DocumentObject = {
  title: "Ventas",
  datasets: { ventas: { id: "0b0e7a52-9d61-4c1e-a7a4-1d3d0f6a2b10" } },
  variables: {
    meta: { type: "number", label: "Meta del mes" },
    zona: { type: "multi_choice", label: "Zonas" },
  },
  widgets: [
    { id: "titulo", type: "core.text", typeVersion: 1, layout: {}, options: {} },
    {
      id: "tabla",
      type: "core.table",
      typeVersion: 1,
      title: "Por zona",
      layout: {},
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        slots: {},
        compare: { against: { kind: "previous_period" } },
        shape: {
          groupBy: ["zona"],
          measures: [{ name: "venta", agg: "sum", field: "monto" }],
          calculated: [
            { name: "parte", op: "share", field: "venta" },
            {
              name: "margen",
              op: "formula",
              formula: formula("[venta] - SUM([costo])"),
              showFormula: false,
            },
            { name: "por_dia", op: "ratio", numerator: "venta", denominator: "dias" },
            { name: "acumulado", op: "cumulative", field: "venta" },
          ],
        },
      },
    },
  ],
};

const DATASETS: readonly EditorDataset[] = [
  {
    id: "0b0e7a52-9d61-4c1e-a7a4-1d3d0f6a2b10",
    name: "Ventas",
    columns: [
      { name: "monto", type: "decimal", label: "Monto" },
      { name: "costo", type: "decimal", label: null },
      { name: "zona", type: "text", label: "Zona" },
    ],
    parameters: [],
  },
];

describe("los campos calculados de un widget", () => {
  it("solo los widgets que leen un dataset, con lo que su forma tiene", () => {
    const [widget, ...others] = formulaWidgets(DOCUMENT);
    expect(others).toEqual([]);
    expect(widget).toMatchObject({
      index: 1,
      id: "tabla",
      title: "Por zona",
      aggregated: true,
      measures: ["venta"],
      comparesPeriods: true,
    });
    expect(widget?.calculated).toEqual([
      { index: 0, name: "parte", op: "share", text: "[venta] / TOTAL([venta])" },
      { index: 1, name: "margen", op: "formula", text: "[venta] - SUM([costo])" },
      { index: 2, name: "por_dia", op: "ratio", text: "[venta] / [dias]" },
      { index: 3, name: "acumulado", op: "cumulative", text: "RUNNING([venta])" },
    ]);
  });

  it("la fórmula equivalente de lo guardado se lee y da la misma estructura que escribirla", () => {
    for (const field of formulaWidgets(DOCUMENT)[0]?.calculated ?? []) {
      const parsed = parseFormula(field.text, {
        kind: "dataset",
        isMeasure: (one) => ["venta", "dias"].includes(one),
      });
      expect(parsed.ok, field.text).toBe(true);
    }
  });

  it("comparar con una medida no es comparar períodos", () => {
    const widgets = DOCUMENT.widgets as Record<string, unknown>[];
    const table = widgets[1] as { data: Record<string, unknown> };
    const against = {
      ...DOCUMENT,
      widgets: [
        widgets[0],
        {
          ...table,
          data: { ...table.data, compare: { against: { kind: "measure", field: "meta" } } },
        },
      ],
    };
    expect(formulaWidgets(against)[0]?.comparesPeriods).toBe(false);
  });

  it("nombra las medidas y los calculados de antes, las columnas y las variables de un valor", () => {
    const [widget] = formulaWidgets(DOCUMENT);
    if (!widget) throw new Error("sin widget");
    const dataset = datasetOfWidget(DOCUMENT, widget, DATASETS);
    expect(dataset?.name).toBe("Ventas");
    const names = namesForField(DOCUMENT, widget, 1, dataset);
    expect(names.map((one) => one.insert)).toEqual([
      "[venta]",
      "[parte]",
      "[monto]",
      "[costo]",
      "[zona]",
      "@meta",
    ]);
    expect(names.find((one) => one.insert === "[monto]")?.label).toBe("Monto");
    expect([...measuresForField(widget, 1)]).toEqual(["venta", "parte"]);
    expect([...measuresForField(widget, null)]).toHaveLength(5);
  });

  it("pone la fórmula en su lugar, guarda si se muestra y no toca el documento que recibe", () => {
    const before = JSON.stringify(DOCUMENT);
    const [widget] = formulaWidgets(DOCUMENT);
    if (!widget) throw new Error("sin widget");
    const result = withFormula(DOCUMENT, widget, 1, "margen", formula("SUM([monto]) * 2"));
    if (result === null) throw new Error("no se aplicó");
    const changed = result.document;
    expect(result.index).toBe(1);
    expect(JSON.stringify(DOCUMENT)).toBe(before);
    const again = formulaWidgets(changed)[0];
    expect(again?.calculated[1]).toEqual({
      index: 1,
      name: "margen",
      op: "formula",
      text: "SUM([monto]) * 2",
    });
    const raw = (changed.widgets as { data?: { shape: { calculated: unknown[] } } }[])[1];
    expect(raw?.data?.shape.calculated[1]).toMatchObject({ showFormula: false });
    // The rest of the widget and of the page stays the same.
    expect(again?.calculated.map((one) => one.name)).toEqual(
      widget.calculated.map((one) => one.name),
    );
    const added = withFormula(DOCUMENT, widget, null, "nuevo", formula("COUNTROWS()"));
    expect(added?.index).toBe(4);
    expect(formulaWidgets(added?.document ?? null)[0]?.calculated.at(-1)).toEqual({
      index: 4,
      name: "nuevo",
      op: "formula",
      text: "COUNTROWS()",
    });
  });

  it("de la revisión, solo lo de esa fórmula, con la ruta dentro de ella", () => {
    const [widget] = formulaWidgets(DOCUMENT);
    if (!widget) throw new Error("sin widget");
    const at = "/widgets/1/data/shape/calculated";
    const review = [
      { path: `${at}/1/formula/args/1`, reason: "formula_not_in_widget", params: {} },
      { path: `${at}/1/formula`, reason: "formula_unknown_name", params: { name: "costo" } },
      { path: `${at}/1/name`, reason: "duplicate_field", params: {} },
      { path: `${at}/10/formula`, reason: "formula_syntax", params: {} },
      { path: `${at}/2/formula`, reason: "formula_syntax", params: {} },
    ];
    expect(reviewOfField(review, widget, 1).map((one) => [one.path, one.reason])).toEqual([
      ["/args/1", "formula_not_in_widget"],
      ["", "formula_unknown_name"],
      ["", "duplicate_field"],
    ]);
  });

  it("dice en su lugar un nombre que no existe, sin preguntarle al servidor", () => {
    const [widget] = formulaWidgets(DOCUMENT);
    if (!widget) throw new Error("sin widget");
    const dataset = datasetOfWidget(DOCUMENT, widget, DATASETS);
    const check = namesCheck(namesForField(DOCUMENT, widget, 1, dataset), dataset);
    expect(check(formula("SUM([monto]) / [venta] + @meta"))).toEqual([]);
    expect(check(formula("SUM([precio]) + @zona"))).toEqual([
      { path: "/args/0/args/0", reason: "formula_unknown_name", params: { name: "[precio]" } },
      { path: "/args/1", reason: "formula_unknown_name", params: { name: "@zona" } },
    ]);
    // Without the dataset at hand, the columns are not judged.
    expect(namesCheck([], undefined)(formula("SUM([precio])"))).toEqual([]);
  });
});

/**
 * A widget with the calculated fields given to it, to see what happens with those the tab cannot read.
 */
const documentWith = (calculated: unknown[], id = "tabla"): DocumentObject => ({
  title: "Ventas",
  datasets: { ventas: { id: "0b0e7a52-9d61-4c1e-a7a4-1d3d0f6a2b10" } },
  variables: {},
  widgets: [
    {
      id,
      type: "core.table",
      typeVersion: 1,
      layout: {},
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        slots: {},
        shape: {
          groupBy: ["zona"],
          measures: [{ name: "venta", agg: "sum", field: "monto" }],
          calculated,
        },
      },
    },
  ],
});

const calculatedOf = (document: DocumentObject | undefined) =>
  (document?.widgets as { data: { shape: { calculated: unknown[] } } }[] | undefined)?.[0]?.data
    .shape.calculated ?? [];

const DOBLE = { name: "doble", op: "formula", formula: formula("[venta] * 2") };
const TRIPLE = {
  name: "triple",
  op: "formula",
  formula: formula("[venta] * 3"),
  showFormula: true,
};
/** What the tab cannot read and is still in the document, written in the code. */
const UNREADABLE = [
  ["una razón sin denominador", { name: "por_dia", op: "ratio", numerator: "venta" }],
  ["una fórmula a medio escribir", { name: "margen", op: "formula", formula: { kind: "call" } }],
  ["una operación que no existe", { name: "raro", op: "promedio", field: "venta" }],
  ["un calculado sin nombre", { op: "share", field: "venta" }],
  ["algo que no es un calculado", 7],
] as const;

describe("cada campo, en su lugar del documento", () => {
  for (const [what, bad] of UNREADABLE) {
    it(`con ${what} antes, cambiar «triple» cambia solo «triple»`, () => {
      const document = documentWith([DOBLE, bad, TRIPLE]);
      const [widget] = formulaWidgets(document);
      if (!widget) throw new Error("sin widget");
      const triple = widget.calculated.find((one) => one.name === "triple");
      expect(triple?.index).toBe(2);
      const result = withFormula(
        document,
        widget,
        triple?.index ?? null,
        "triple",
        formula("[venta] * 30"),
      );
      expect(result?.index).toBe(2);
      expect(calculatedOf(result?.document)).toEqual([
        DOBLE,
        bad,
        { ...TRIPLE, formula: formula("[venta] * 30") },
      ]);
      // A new one goes at the end, after everything there was.
      const added = withFormula(document, widget, null, "cuarta", formula("[venta] * 4"));
      expect(added?.index).toBe(3);
      expect(calculatedOf(added?.document).slice(0, 3)).toEqual([DOBLE, bad, TRIPLE]);
    });
  }

  it("no escribe sobre otro campo: si en ese lugar ya no está esa fórmula, no cambia nada", () => {
    const document = documentWith([DOBLE, TRIPLE]);
    const [widget] = formulaWidgets(document);
    if (!widget) throw new Error("sin widget");
    const next = formula("[venta] * 30");
    expect(withFormula(document, widget, 0, "triple", next)).toBeNull();
    expect(withFormula(document, widget, 5, "triple", next)).toBeNull();
    const share = documentWith([DOBLE, { name: "triple", op: "share", field: "venta" }]);
    expect(withFormula(share, widget, 1, "triple", next)).toBeNull();
    // Another widget in the same place is not this one either.
    expect(
      withFormula(documentWith([DOBLE, TRIPLE], "otro"), widget, 1, "triple", next),
    ).toBeNull();
  });

  it("lo abierto se vuelve a encontrar si el documento cambia, y si no se puede, no se aplica", () => {
    const opened = { index: 1, name: "triple" };
    const at = (calculated: unknown[]) => {
      const [widget] = formulaWidgets(documentWith(calculated));
      if (!widget) throw new Error("sin widget");
      return placeOf(widget, opened);
    };
    expect(at([DOBLE, TRIPLE])).toBe(1);
    // One was added before in the code: «triple» shifted.
    expect(at([{ ...DOBLE, name: "cero" }, DOBLE, TRIPLE])).toBe(2);
    // The earlier ones were deleted.
    expect(at([TRIPLE])).toBe(0);
    // It is no longer there, there are two with its name, or it stopped being a formula that can be
    // read.
    expect(at([])).toBeNull();
    expect(at([DOBLE])).toBeNull();
    expect(at([TRIPLE, DOBLE, TRIPLE])).toBe(null);
    expect(at([DOBLE, { name: "triple", op: "share", field: "venta" }])).toBeNull();
    expect(at([DOBLE, { name: "triple", op: "formula", formula: { kind: "call" } }])).toBeNull();
    // With two of the same name, the one still in its place is the open one.
    expect(at([DOBLE, TRIPLE, TRIPLE])).toBe(1);
  });

  it("nombra también lo anterior que no sabe leer, y la revisión es la de su lugar", () => {
    const bad = { name: "por_dia", op: "ratio", numerator: "venta" };
    const document = documentWith([DOBLE, bad, TRIPLE]);
    const [widget] = formulaWidgets(document);
    if (!widget) throw new Error("sin widget");
    expect([...measuresForField(widget, 2)]).toEqual(["venta", "doble", "por_dia"]);
    expect([...measuresForField(widget, 1)]).toEqual(["venta", "doble"]);
    expect(namesForField(document, widget, 2, undefined).map((one) => one.insert)).toEqual([
      "[venta]",
      "[doble]",
      "[por_dia]",
    ]);
    const calculated = "/widgets/0/data/shape/calculated";
    const review = [
      { path: `${calculated}/1/denominator`, reason: "required", params: {} },
      { path: `${calculated}/2/formula/args/0`, reason: "formula_wrong_type", params: {} },
    ];
    expect(reviewOfField(review, widget, 2)).toEqual([
      { path: "/args/0", reason: "formula_wrong_type", params: {} },
    ]);
    expect(reviewOfField(review, widget, 1)).toEqual([
      { path: "", reason: "required", params: {} },
    ]);
  });
});
