import {
  PAGE_PROBLEM_REASONS,
  pageDocument,
  STRUCTURE_PROBLEM_REASONS,
  validatePage,
} from "@mixto/core";
import { writtenNumbers } from "@mixto/core/format";
import { WIDGET_PAGE_PROBLEM_REASONS } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PAGE_REFERENCE_REASONS } from "@/server/page-references";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { type CompletionSources, suggest } from "./complete";
import { emptyPageDocument, sameDocument, slugFromName, writeDocument } from "./document";
import {
  addWidget,
  initialPicks,
  nextPick,
  parameterInput,
  pendingParameters,
  pickOf,
  placeBox,
} from "./insert-widget";
import { cursorContext, rangeOfPointer, readJson, valueOfNode } from "./json-tree";
import type { EditorDataset, EditorSlot, EditorWidgetType } from "./model";

/** The text with `|` where the cursor is. */
function at(marked: string) {
  const position = marked.indexOf("|");
  return { text: marked.slice(0, position) + marked.slice(position + 1), position };
}

const sources: CompletionSources = {
  pageSchema: z.toJSONSchema(pageDocument.versions[pageDocument.currentVersion] as z.ZodType, {
    target: "draft-2020-12",
    io: "input",
  }),
  widgets: [],
  datasets: [
    {
      id: "0197a000-0000-7000-8000-000000000001",
      name: "Ventas inventadas",
      columns: [{ name: "region", type: "text", label: null }],
      parameters: [],
    },
  ],
};

const suggestions = (marked: string) => {
  const { text, position } = at(marked);
  const context = cursorContext(text, position);
  if (context === null) return [];
  return suggest(sources, valueOfNode(readJson(text)), context).map((s) => s.label);
};

describe("la dirección y el texto de una página", () => {
  it("propone una dirección a partir del nombre", () => {
    expect(slugFromName("  Ventas del Año / Región  ")).toBe("ventas-del-ano-region");
    expect(slugFromName("¡!")).toBe("");
  });

  it("una página recién creada es válida", () => {
    expect(validatePage(emptyPageDocument("Nueva")).ok).toBe(true);
  });

  it("ni los espacios ni el orden de las claves cuentan como cambio", () => {
    const document = emptyPageDocument("Nueva");
    const shuffled = JSON.stringify(Object.fromEntries(Object.entries(document).reverse()));
    expect(sameDocument(shuffled, writeDocument(document))).toBe(true);
    expect(sameDocument(writeDocument(emptyPageDocument("Otra")), shuffled)).toBe(false);
  });
});

describe("lectura tolerante del texto", () => {
  it("lleva al campo que señala un JSON Pointer, o a lo más cercano", () => {
    const text = '{ "widgets": [ { "id": "a" }, { "id": "b" } ] }';
    const slice = (pointer: string) => {
      const { from, to } = rangeOfPointer(text, pointer);
      return text.slice(from, to);
    };
    expect(slice("/widgets/1/id")).toBe('"id": "b"');
    expect(slice("/widgets/1/falta")).toBe('{ "id": "b" }');
  });

  it("nunca lanza con un texto a medio escribir", () => {
    const whole = writeDocument(emptyPageDocument('Con "comillas" y \\ barras'));
    for (let length = 0; length <= whole.length; length += 1) {
      const text = whole.slice(0, length);
      expect(() => cursorContext(text, length)).not.toThrow();
    }
    expect(() => readJson("[[[[}}}}]{,,,::")).not.toThrow();
  });
});

describe("lo que se ofrece al escribir", () => {
  it("las claves que faltan, sin las que ya están", () => {
    const found = suggestions('{ "title": "x", "|" }');
    expect(found).toContain("widgets");
    expect(found).not.toContain("title");
  });

  it("los datasets publicados en el id de una fuente", () => {
    expect(suggestions('{ "datasets": { "v": { "id": "|" } } }')).toEqual([
      "0197a000-0000-7000-8000-000000000001",
    ]);
  });

  it("las columnas del dataset del widget al agrupar", () => {
    const found = suggestions(
      '{ "datasets": { "v": { "id": "0197a000-0000-7000-8000-000000000001" } },' +
        ' "widgets": [ { "data": { "dataset": "v", "shape": { "groupBy": ["|"] } } } ] }',
    );
    expect(found).toEqual(["region"]);
  });

  it("las columnas también en una entrada con nivel, y su nombre en los espacios (ADR 0332)", () => {
    const widget = (rest: string) =>
      '{ "datasets": { "v": { "id": "0197a000-0000-7000-8000-000000000001" } },' +
      ` "widgets": [ { "data": { "dataset": "v", ${rest} } } ] }`;
    expect(suggestions(widget('"shape": { "groupBy": [{ "field": "|" }] }'))).toEqual(["region"]);
    const level = '"shape": { "groupBy": [{ "field": "region", "level": "|" }] }';
    expect(suggestions(widget(level))).toContain("month");
    const slot = '"shape": { "groupBy": [{ "field": "region", "level": "month" }] },';
    expect(suggestions(widget(`${slot} "slots": { "x": ["|"] }`))).toEqual(["region"]);
  });
});

describe("lo que propone la galería", () => {
  const dataset = {
    id: "0197a000-0000-7000-8000-000000000001",
    name: "Ventas inventadas",
    columns: [
      { name: "region", type: "text" as const, label: null },
      { name: "monto", type: "decimal" as const, label: null },
    ],
    parameters: [],
  };
  const slot = {
    name: "columns",
    label: { es: "Columnas", en: "Columns" },
    min: 1,
    max: 20,
    roles: ["dimension" as const, "measure" as const],
    types: ["text" as const, "decimal" as const],
  };
  const type = (category: string, max = slot.max) => ({
    type: "inventado",
    version: 1,
    name: { es: "Inventado", en: "Invented" },
    description: { es: "Inventado", en: "Invented" },
    category,
    data: {
      required: true,
      model: true,
      compare: false,
      trend: null,
      totals: null,
      asked: { compare: [], trend: [] },
      slots: [{ ...slot, max }],
    },
    sizes: { phone: { w: 12, h: 4 }, tablet: { w: 6, h: 4 }, desktop: { w: 6, h: 4 } },
    minSizes: { phone: { w: 6, h: 3 }, tablet: { w: 4, h: 3 }, desktop: { w: 4, h: 3 } },
    writes: [],
    optionSchema: {},
  });

  it("una tabla parte con todas las columnas, sin agregar", () => {
    expect(initialPicks(type("tables"), dataset).columns).toEqual([
      { column: "region", agg: null },
      { column: "monto", agg: null },
    ]);
  });

  it("lo demás parte con un campo en cada ranura obligatoria", () => {
    expect(initialPicks(type("series"), dataset).columns).toEqual([
      { column: "region", agg: null },
    ]);
  });

  describe("with two dates and a period", () => {
    const column = (name: string, of: "date" | "text") => ({ name, type: of, label: null });
    const period = {
      name: "period",
      type: "date_range" as const,
      itemType: null,
      needsValue: true,
      hasDefault: false,
      label: null,
      choices: [],
    };
    const proposed = (category: string, moved?: string) => {
      const of = type(category, 1);
      const axis = { ...slot, max: 1, types: ["date" as const, "text" as const] };
      return initialPicks(
        { ...of, data: { ...of.data, slots: [axis] } },
        {
          ...dataset,
          columns: [column("day", "date"), column("week", "date"), column("store", "text")],
          parameters: [moved === undefined ? period : { ...period, column: moved }],
        },
      ).columns;
    };

    it("takes the one the period moves, wherever it comes", () => {
      expect(proposed("series", "week")).toEqual([{ column: "week", agg: null }]);
      expect(proposed("series", "day")).toEqual([{ column: "day", agg: null }]);
    });

    it("takes the first one if the dataset does not say which it moves", () => {
      expect(proposed("series")).toEqual([{ column: "day", agg: null }]);
    });

    it("starts the options of a control with what is not a date", () => {
      expect(proposed("controls", "week")).toEqual([{ column: "store", agg: null }]);
    });
  });
});

describe("what the gallery does not propose adding up (ADR 0326)", () => {
  type Column = EditorDataset["columns"][number];
  const column = (name: string, type: Column["type"], declared: Partial<Column> = {}): Column => ({
    name,
    type,
    label: null,
    role: type === "text" || type === "date" ? "dimension" : "measure",
    ...declared,
  });
  const dataset = (...columns: Column[]): EditorDataset => ({
    id: "0197a000-0000-7000-8000-000000000001",
    name: "Invented sales",
    columns,
    parameters: [],
  });
  const slot = (...roles: ("dimension" | "measure")[]): EditorSlot => ({
    name: "value",
    label: { es: "Valor", en: "Value" },
    min: 1,
    max: 3,
    roles,
    types: ["integer", "decimal", "float", "text", "date"],
  });
  const measure = slot("measure");
  const category = slot("dimension");
  const id = column("id", "integer");

  it("passes over an identifier that comes first", () => {
    const data = dataset(id, column("amount", "decimal"));
    expect(nextPick(measure, data, [])).toEqual({ column: "amount", agg: "sum" });
  });

  it("takes a whole number that the dataset declares as a measure in any way", () => {
    for (const declared of [{ format: "number" }, { unit: "kg" }, { decimals: 0 }] as const) {
      const data = dataset(id, column("units", "integer", declared));
      expect(nextPick(measure, data, [])).toEqual({ column: "units", agg: "sum" });
    }
  });

  it("asks when nothing says which column is a measure", () => {
    const unknown = [
      dataset(id),
      dataset(id, column("quantity", "integer")),
      dataset(column("region", "text"), column("day", "date")),
      dataset(column("year", "integer", { format: "plain" })),
      dataset(column("rate", "decimal", { format: "plain" })),
      dataset(column("code", "decimal", { role: "dimension" })),
    ];
    for (const data of unknown) expect(nextPick(measure, data, [])).toBeNull();
  });

  it("does not repeat an identifier once the measures are taken", () => {
    const data = dataset(id, column("amount", "decimal"));
    const taken = [{ column: "amount", agg: "sum" as const }];
    expect(nextPick(measure, data, taken)).toEqual({ column: "amount", agg: "sum" });
  });

  it("proposes no identifier as category, and puts words before declared numbers", () => {
    expect(nextPick(category, dataset(id), [])).toBeNull();
    const year = column("year", "integer", { role: "dimension" });
    expect(nextPick(category, dataset(id, year), [])).toEqual({ column: "year", agg: null });
    const region = column("region", "text");
    expect(nextPick(category, dataset(id, year, region), [])).toEqual({
      column: "region",
      agg: null,
    });
  });

  it("groups or adds in a slot that takes both, by what the column is", () => {
    const both = slot("dimension", "measure");
    const data = dataset(id, column("amount", "decimal"), column("region", "text"));
    expect(nextPick(both, data, [])).toEqual({ column: "amount", agg: "sum" });
    expect(nextPick(both, dataset(id, column("region", "text")), [])).toEqual({
      column: "region",
      agg: null,
    });
  });

  it("proposes nothing to be what another is looked at against", () => {
    const goal: EditorSlot = { ...measure, name: "goal", goalOf: { slot: "value" } };
    const data = dataset(column("made", "decimal"), column("lent", "decimal"));
    const asked = (min: number) =>
      initialPicks(
        {
          type: "invented",
          version: 1,
          name: { es: "Inventado", en: "Invented" },
          description: { es: "Inventado", en: "Invented" },
          category: "indicators",
          data: {
            required: true,
            model: true,
            compare: false,
            trend: null,
            totals: null,
            asked: { compare: [], trend: [] },
            slots: [measure, { ...goal, min }],
          },
          sizes: { phone: { w: 12, h: 4 }, tablet: { w: 6, h: 4 }, desktop: { w: 6, h: 4 } },
          minSizes: { phone: { w: 6, h: 3 }, tablet: { w: 4, h: 3 }, desktop: { w: 4, h: 3 } },
          writes: [],
          optionSchema: {},
        },
        data,
      );
    for (const min of [0, 1]) {
      expect(asked(min)).toEqual({ value: [{ column: "made", agg: "sum" }] });
    }
    // Neither on asking for one more: with a single figure it would be that same one.
    expect(nextPick(goal, data, [])).toBeNull();
    expect(nextPick({ ...goal, min: 0 }, dataset(column("made", "decimal")), [])).toBeNull();
  });

  it("groups a chosen identifier where the slot allows it", () => {
    expect(pickOf(slot("dimension", "measure"), id)).toEqual({ column: "id", agg: null });
    expect(pickOf(measure, id)).toEqual({ column: "id", agg: "sum" });
  });
});

describe("cada problema que puede llegar tiene su frase", () => {
  const reasons = [
    ...STRUCTURE_PROBLEM_REASONS,
    ...PAGE_PROBLEM_REASONS,
    ...WIDGET_PAGE_PROBLEM_REASONS,
    ...PAGE_REFERENCE_REASONS,
  ];
  for (const [language, messages] of Object.entries({ es, en })) {
    it(`en ${language}`, () => {
      const known = new Set(Object.keys(messages.pages.problem));
      expect([...new Set(reasons)].filter((reason) => !known.has(reason))).toEqual([]);
    });

    it(`en ${language}, sin huecos: el editor no les pasa parámetros`, () => {
      const open = Object.entries(messages.pages.problem).filter(([, text]) => text.includes("{"));
      expect(open.map(([reason]) => reason)).toEqual([]);
    });
  }
});

describe("un parámetro obligatorio sin valor", () => {
  const parameter = (name: string, type: "text" | "number" | "list" | "date") => ({
    name,
    type,
    itemType: type === "list" ? ("number" as const) : null,
    needsValue: true,
    hasDefault: false,
    label: null,
    choices: [],
  });
  const dataset = {
    id: "0197a000-0000-7000-8000-000000000002",
    name: "Ventas inventadas",
    columns: [{ name: "region", type: "text" as const, label: null }],
    parameters: [parameter("zona", "text"), parameter("canal", "text"), parameter("dia", "date")],
  };
  const table = {
    type: "inventado",
    version: 1,
    name: { es: "Inventado", en: "Invented" },
    description: { es: "Inventado", en: "Invented" },
    category: "tables",
    data: {
      required: true,
      model: false,
      compare: false,
      trend: null,
      totals: null,
      asked: { compare: [], trend: [] },
      slots: [
        {
          name: "columns",
          label: { es: "Columnas", en: "Columns" },
          min: 1,
          max: 5,
          roles: ["dimension" as const],
          types: ["text" as const],
        },
      ],
    },
    sizes: { phone: { w: 12, h: 4 }, tablet: { w: 6, h: 4 }, desktop: { w: 6, h: 4 } },
    minSizes: { phone: { w: 6, h: 3 }, tablet: { w: 4, h: 3 }, desktop: { w: 4, h: 3 } },
    writes: [],
    optionSchema: {},
  };

  it("se pide para textos, y el período parte solo", () => {
    expect(pendingParameters({}, dataset).map((p) => p.name)).toEqual(["zona", "canal"]);
    const known = { zona: { type: "text", default: "Norte" } };
    expect(pendingParameters(known, dataset).map((p) => p.name)).toEqual(["canal"]);
  });

  it("queda en una variable propia por parámetro, con lo escrito", () => {
    const next = addWidget(emptyPageDocument("Prueba"), table, {
      title: "Detalle",
      dataset,
      fields: { columns: [{ column: "region", agg: null }] },
      typeName: "Tabla",
      values: { zona: "Norte", canal: "Web" },
    });
    expect(next.variables).toMatchObject({
      zona: { type: "text", default: "Norte" },
      canal: { type: "text", default: "Web" },
      dia: { type: "date", default: { kind: "relative", preset: "today" } },
    });
  });

  it("lo que no es del tipo no vale", () => {
    const english = writtenNumbers("en-US");
    expect(parameterInput(parameter("n", "number"), "doce", english)).toBeUndefined();
    expect(parameterInput(parameter("n", "number"), "12", english)).toBe(12);
    expect(parameterInput(parameter("l", "list"), "1, 2", english)).toEqual([1, 2]);
    expect(parameterInput(parameter("l", "list"), "1, dos", english)).toBeUndefined();
    expect(parameterInput(parameter("t", "text"), "  ", english)).toBeUndefined();
    const chile = writtenNumbers("es-CL");
    expect(parameterInput(parameter("n", "number"), "1.000", chile)).toBe(1000);
    expect(parameterInput(parameter("n", "number"), "1,5", chile)).toBe(1.5);
    expect(parameterInput(parameter("n", "number"), "1.5", chile)).toBeUndefined();
    const amounts = { ...parameter("l", "list"), itemType: "number" as const };
    expect(parameterInput(amounts, "1,5; 2.000", chile)).toEqual([1.5, 2000]);
  });
});

describe("las piezas nuevas no dejan huecos", () => {
  const box = (w: number, h: number) => ({ w, h });
  /** Adds pieces one after another, like the gallery. */
  const add = (sizes: { size: { w: number; h: number }; min: { w: number; h: number } }[]) => {
    const taken: { x: number; y: number; w: number; h: number }[] = [];
    for (const { size, min } of sizes) taken.push(placeBox(taken, size, min));
    return taken.map((b) => `${b.x},${b.y} ${b.w}x${b.h}`);
  };
  const card = { size: box(3, 2), min: box(3, 2) };
  const chart = { size: box(6, 4), min: box(4, 3) };
  const ring = { size: box(4, 3), min: box(3, 3) };
  const table = { size: box(12, 5), min: box(4, 3) };

  it("cuatro cifras se reparten una fila, la quinta abre otra", () => {
    expect(add([card, card, card])).toEqual(["0,0 4x2", "4,0 4x2", "8,0 4x2"]);
    expect(add([card, card, card, card, card])).toEqual([
      "0,0 3x2",
      "3,0 3x2",
      "6,0 3x2",
      "9,0 3x2",
      "0,2 12x2",
    ]);
  });

  it("dos gráficos van juntos y una tabla va entera", () => {
    expect(add([chart, chart, chart, table, table])).toEqual([
      "0,0 6x4",
      "6,0 6x4",
      "0,4 12x4",
      "0,8 12x5",
      "0,13 12x5",
    ]);
  });

  it("un gráfico un poco más bajo entra a la fila con su alto; una cifra no", () => {
    expect(add([chart, ring])).toEqual(["0,0 6x4", "6,0 6x4"]);
    expect(add([chart, card])).toEqual(["0,0 12x4", "0,4 12x2"]);
  });

  it("toma lo que sobra de una fila armada a mano, con su alto", () => {
    const taken = [{ x: 0, y: 0, w: 8, h: 4 }];
    expect(placeBox(taken, ring.size, ring.min)).toEqual({ x: 8, y: 0, w: 4, h: 4 });
    expect(taken).toEqual([{ x: 0, y: 0, w: 8, h: 4 }]);
  });

  it("no reparte una fila con anchos o altos distintos", () => {
    const uneven = [
      { x: 0, y: 0, w: 8, h: 4 },
      { x: 8, y: 0, w: 4, h: 4 },
    ];
    expect(placeBox(uneven, ring.size, ring.min)).toEqual({ x: 0, y: 4, w: 12, h: 3 });
    expect(uneven.map((b) => b.w)).toEqual([8, 4]);
  });
});

describe("la comparación y la minitendencia que se eligen al agregar", () => {
  const range = (name: string, hasDefault: boolean) => ({
    name,
    type: "date_range" as const,
    itemType: null,
    needsValue: !hasDefault,
    hasDefault,
    label: null,
    choices: [],
  });
  const dataset = (...parameters: ReturnType<typeof range>[]) => ({
    id: "0197a000-0000-7000-8000-000000000002",
    name: "Ventas inventadas",
    columns: [
      { name: "dia", type: "date" as const, label: null },
      { name: "hora", type: "datetime" as const, label: null },
      { name: "monto", type: "decimal" as const, label: null },
    ],
    parameters,
  });
  const indicator = (compare: boolean) => ({
    type: "inventado",
    version: 1,
    name: { es: "Inventado", en: "Invented" },
    description: { es: "Inventado", en: "Invented" },
    category: "indicators",
    data: {
      required: true,
      model: false,
      compare,
      trend: { extra: "trend", axis: "axis", values: "values", source: "value", max: 1 },
      totals: null,
      asked: {
        compare: [
          {
            path: "showPeriods",
            kind: "boolean" as const,
            fallback: true,
            label: { es: "Fechas", en: "Dates" },
            valueLabels: {},
          },
          {
            path: "items.*.goodWhen",
            kind: "choice" as const,
            values: ["up", "down"],
            fallback: "up",
            label: { es: "Buena", en: "Good" },
            valueLabels: {},
          },
        ],
        trend: [
          {
            path: "accent",
            kind: "choice" as const,
            values: ["uno", "dos"],
            fallback: "uno",
            label: { es: "Color", en: "Color" },
            valueLabels: {},
          },
        ],
      },
      slots: [
        {
          name: "value",
          label: { es: "Valor", en: "Value" },
          min: 1,
          max: 1,
          roles: ["measure" as const],
          types: ["decimal" as const],
        },
      ],
    },
    sizes: { phone: { w: 12, h: 2 }, tablet: { w: 6, h: 2 }, desktop: { w: 3, h: 2 } },
    minSizes: { phone: { w: 6, h: 2 }, tablet: { w: 4, h: 2 }, desktop: { w: 3, h: 2 } },
    writes: [],
    optionSchema: {},
  });
  const added = (
    compare: boolean,
    data: ReturnType<typeof dataset>,
    rangeParam: string,
    trend?: string,
  ) => {
    const document = addWidget(emptyPageDocument("Página"), indicator(compare), {
      title: "",
      typeName: "Inventado",
      dataset: data,
      fields: { value: [{ column: "monto", agg: "sum" }] },
      compare: { against: "previous_period", rangeParam },
      trend,
    });
    const [widget] = document.widgets as { data: Record<string, unknown> }[];
    return { data: widget?.data, variables: document.variables };
  };

  it("con un solo período no lo nombra; con dos, dice cuál", () => {
    expect(added(true, dataset(range("periodo", true)), "periodo").data?.compare).toEqual({
      against: { kind: "previous_period" },
      until: "same_point",
    });
    const two = dataset(range("periodo", true), range("alta", true));
    expect(added(true, two, "alta").data?.compare).toEqual({
      against: { kind: "previous_period" },
      until: "same_point",
      rangeParam: "alta",
    });
  });

  it("un período sin valor en el dataset toma uno de la página: si no, no habría contra qué", () => {
    const optional = { ...range("periodo", false), needsValue: false };
    const found = added(true, dataset(optional), "periodo");
    expect(found.data?.params).toEqual({ periodo: { kind: "variable", name: "periodo" } });
    expect(found.variables).toMatchObject({
      periodo: { type: "date_range", default: { preset: "last_days", days: 30 } },
    });
    // Without comparing, an optional parameter is not touched.
    expect(added(false, dataset(optional), "periodo").data?.params).toEqual({});
  });

  it("lo que el tipo o el dataset no permiten no se escribe", () => {
    const data = dataset(range("periodo", true));
    expect(added(false, data, "periodo").data).not.toHaveProperty("compare");
    expect(added(true, data, "otro").data).not.toHaveProperty("compare");
    expect(added(true, data, "periodo", "hora").data).not.toHaveProperty("extra");
    expect(added(true, data, "periodo").data).not.toHaveProperty("extra");
  });

  it("escribe solo lo que se cambió, y solo de lo que quedó puesto", () => {
    const data = dataset(range("periodo", true));
    const options = (
      compared: boolean,
      trend: string | undefined,
      asked: Record<string, string | boolean>,
      goodWhen: string,
    ) => {
      const document = addWidget(emptyPageDocument("Página"), indicator(true), {
        title: "",
        typeName: "Inventado",
        dataset: data,
        fields: {
          value: [{ column: "monto", agg: "sum", options: { "items.*.goodWhen": goodWhen } }],
        },
        compare: compared ? { against: "previous_period", rangeParam: "periodo" } : undefined,
        trend,
        asked,
      });
      const [widget] = document.widgets as { options: Record<string, unknown> }[];
      return widget?.options;
    };

    expect(options(true, "dia", { showPeriods: true, accent: "uno" }, "up")).toEqual({});
    expect(options(true, "dia", { showPeriods: false, accent: "dos" }, "down")).toEqual({
      showPeriods: false,
      accent: "dos",
      items: [{ goodWhen: "down" }],
    });
    // Without comparing or without a sparkline, what belongs to each is not written.
    expect(options(false, undefined, { showPeriods: false, accent: "dos" }, "down")).toEqual({});
    expect(options(false, "dia", { showPeriods: false, accent: "dos" }, "down")).toEqual({
      accent: "dos",
    });
  });

  it("la minitendencia sigue la misma medida de la cifra, agrupada por la fecha elegida", () => {
    const found = added(true, dataset(range("periodo", true)), "periodo", "dia");
    expect(found.data?.extra).toEqual({
      trend: {
        shape: { groupBy: ["dia"], measures: [{ name: "monto", agg: "sum", field: "monto" }] },
        slots: { axis: ["dia"], values: ["monto"] },
      },
    });
  });

  it("names each sum like its column, unless the shape already delivers that name", () => {
    const table = indicator(false);
    const slot = {
      name: "value",
      label: { es: "Valor", en: "Value" },
      min: 1,
      max: 6,
      roles: ["measure" as const],
      types: ["decimal" as const],
    };
    const type = { ...table, data: { ...table.data, slots: [slot] } };
    const measured = (...picks: { column: string; agg: "sum" | "avg" | null }[]) => {
      const columns = ["monto", "avg_monto", "Monto neto"].map((name) => ({
        name,
        type: "decimal" as const,
        label: null,
      }));
      const document = addWidget(emptyPageDocument("Página"), type, {
        title: "",
        typeName: "Inventado",
        dataset: { ...dataset(), columns },
        fields: { value: picks },
      });
      const [widget] = document.widgets as {
        data: { shape: { measures: { name: string }[] } };
      }[];
      return widget?.data.shape.measures.map((one) => one.name);
    };
    const sum = (column: string) => ({ column, agg: "sum" as const });

    expect(measured(sum("monto"))).toEqual(["monto"]);
    expect(measured(sum("monto"), sum("monto"))).toEqual(["monto"]);
    expect(measured(sum("monto"), { column: "monto", agg: "avg" })).toEqual(["monto", "avg_monto"]);
    // The same column also groups: it comes out under its own name, also when it is picked later.
    expect(measured({ column: "monto", agg: null }, sum("monto"))).toEqual(["monto_2"]);
    expect(measured(sum("monto"), { column: "monto", agg: null })).toEqual(["monto_2"]);
    // A grouping column that is called like the average to be made.
    expect(measured({ column: "avg_monto", agg: null }, { column: "monto", agg: "avg" })).toEqual([
      "avg_monto_2",
    ]);
    // The column is only summed, not grouped: the average leaves it its name.
    expect(measured(sum("avg_monto"), { column: "monto", agg: "avg" })).toEqual([
      "avg_monto",
      "avg_monto_2",
    ]);
  });
});

describe("a filter added to a page with a filter bar", () => {
  const box = { w: 3, h: 1 };
  const control = (type: string, areas: readonly string[] | null): EditorWidgetType => ({
    type,
    version: 1,
    name: { es: type, en: type },
    description: { es: type, en: type },
    category: "controls",
    areas,
    data: null,
    sizes: { phone: box, tablet: box, desktop: box },
    minSizes: { phone: box, tablet: box, desktop: box },
    writes: [],
    optionSchema: {},
  });
  const bar = control("bar", ["filters"]);
  const chip = control("chip", null);
  const types = [bar, chip];
  const choice = { title: "", typeName: "x", dataset: null, fields: {} };
  const layouts = (document: ReturnType<typeof addWidget>) =>
    (document.widgets as { layout: Record<string, unknown> }[]).map((w) => w.layout);

  it("goes inside the bar, beside the filters already there", () => {
    const withBar = addWidget(emptyPageDocument("P"), bar, choice, types);
    const two = addWidget(addWidget(withBar, chip, choice, types), chip, choice, types);
    const [outer, first, second] = layouts(two);
    expect(outer?.parent).toBeUndefined();
    expect(first?.parent).toEqual({ widget: "bar", area: "filters" });
    expect(second?.parent).toEqual(first?.parent);
    expect(second?.desktop).not.toEqual(first?.desktop);
  });

  it("stays on the page when there is no bar, and a second bar never goes into the first", () => {
    const [alone] = layouts(addWidget(emptyPageDocument("P"), chip, choice, types));
    expect(alone?.parent).toBeUndefined();
    const withBar = addWidget(emptyPageDocument("P"), bar, choice, types);
    const [, other] = layouts(addWidget(withBar, bar, choice, types));
    expect(other?.parent).toBeUndefined();
  });
});
