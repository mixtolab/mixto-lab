import type {
  WidgetEventDetail,
  WidgetInteractions,
  WidgetResult,
  WidgetVariable,
} from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import {
  boundVariable,
  CONTROL_OPTIONS_MAX,
  chartPicks,
  controlChoices,
  optionValue,
  pickValue,
  pointSelection,
  rowSelection,
  sameValue,
  searchOptions,
} from "./control";

const variable = (over: Partial<WidgetVariable> = {}): WidgetVariable => ({
  name: "region",
  label: "Región",
  type: "choice",
  itemType: null,
  value: null,
  isDefault: true,
  choices: [],
  ...over,
});

const result = (rows: unknown[][], over: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [{ name: "v", type: "text", role: "dimension" }],
  rows,
  slots: { value: ["v"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...over,
});

const asText = () => (value: unknown) => String(value);

describe("lo común de los controles", () => {
  it("la variable que muestra es la primera que escribe su evento y la página tiene", () => {
    const region = variable();
    const interactions = {
      events: { change: { writes: ["gone", "region"], selects: [], clears: [], opens: false } },
      variables: { region },
      emit: () => undefined,
    };
    expect(boundVariable(interactions)).toBe(region);
    expect(boundVariable(interactions, "other")).toBeNull();
    expect(boundVariable(undefined)).toBeNull();
  });

  it("dos valores son el mismo por contenido, sin mirar el orden de las claves", () => {
    const relative = { kind: "relative", preset: "last_days", days: 7, previous: false };
    expect(
      sameValue(relative, { previous: false, days: 7, preset: "last_days", kind: "relative" }),
    ).toBe(true);
    expect(sameValue(relative, { ...relative, days: 30 })).toBe(false);
    expect(sameValue({ kind: "fixed" }, { kind: "fixed", extra: undefined })).toBe(false);
    expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameValue(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameValue(null, { kind: "x" })).toBe(false);
    expect(sameValue(1, "1")).toBe(false);
  });

  it("una celda le da a la variable un valor de su tipo, o ninguno", () => {
    expect(optionValue(variable(), "Norte")).toBe("Norte");
    expect(optionValue(variable(), 7)).toBe("7");
    expect(optionValue(variable(), "")).toBeNull();
    expect(optionValue(variable(), "x".repeat(201))).toBeNull();
    expect(optionValue(variable({ type: "number" }), "12.5")).toBe(12.5);
    expect(optionValue(variable({ type: "number" }), "doce")).toBeNull();
    expect(optionValue(variable({ type: "list", itemType: "number" }), 3)).toBe(3);
    expect(optionValue(variable({ type: "list", itemType: "text" }), 3)).toBe("3");
    expect(optionValue(variable({ type: "date_range" }), "2026-03-01")).toBeNull();
  });

  it("las opciones salen una vez cada una, sin el «resto», y con un tope que se dice", () => {
    const some = controlChoices(
      variable(),
      result([["N"], ["S"], ["N"], [null], ["R"]], { restRow: 4 }),
      asText,
    );
    expect(some).toEqual({
      options: [
        { value: "N", label: "N" },
        { value: "S", label: "S" },
      ],
      truncated: false,
    });
    const rows = Array.from({ length: CONTROL_OPTIONS_MAX + 1 }, (_, i) => [`T${i}`]);
    const many = controlChoices(variable(), result(rows), asText);
    expect(many.options).toHaveLength(CONTROL_OPTIONS_MAX);
    expect(many.truncated).toBe(true);
    // Exactly at the cap none is missing.
    const exact = controlChoices(variable(), result(rows.slice(1)), asText);
    expect(exact).toMatchObject({ truncated: false });
    expect(exact.options).toHaveLength(CONTROL_OPTIONS_MAX);
    // Data cut by the shape also say it.
    expect(controlChoices(variable(), result([["N"]], { truncated: true }), asText)).toMatchObject({
      truncated: true,
    });
    // Without a value slot there are no options.
    expect(controlChoices(variable(), result([["N"]], { slots: {} }), asText).options).toEqual([]);
  });

  it("a choice the page says what it offers needs no data, and its data do not add any", () => {
    const offered = variable({
      choices: [
        { field: "comparables", label: "Comparables" },
        { field: "nuevas", label: "Nuevas" },
      ],
    });
    const expected = {
      options: [
        { value: "comparables", label: "Comparables" },
        { value: "nuevas", label: "Nuevas" },
      ],
      truncated: false,
    };
    expect(controlChoices(offered, null, asText)).toEqual(expected);
    expect(controlChoices(offered, result([["N"]]), asText)).toEqual(expected);
  });

  it("en una lista, elegir lo ya elegido lo quita, y sin nada queda sin filtro", () => {
    const list = (value: (string | number)[] | null) =>
      variable({ type: "list", itemType: "text", value });
    expect(pickValue(list(null), "N")).toEqual(["N"]);
    expect(pickValue(list(["N"]), "S")).toEqual(["N", "S"]);
    expect(pickValue(list(["N", "S"]), "N")).toEqual(["S"]);
    expect(pickValue(list(["N"]), "N")).toBeNull();
    expect(pickValue(variable({ value: "N" }), "S")).toBe("S");
    expect(pickValue(variable({ value: "N" }), null)).toBeNull();
  });

  it("buscar no mira mayúsculas ni tildes", () => {
    const options = [
      { value: "a", label: "Córdoba" },
      { value: "b", label: "Concepción" },
      { value: "c", label: "Talca" },
    ];
    expect(searchOptions(options, "  CORD ", "es").map((o) => o.value)).toEqual(["a"]);
    expect(searchOptions(options, "cion", "es").map((o) => o.value)).toEqual(["b"]);
    expect(searchOptions(options, "", "es")).toBe(options);
  });

  it("la selección emite la fila y el nombre, y dice cuál muestra la variable de campo", () => {
    const sent: [string, WidgetEventDetail | undefined][] = [];
    const metric = variable({
      name: "metrica",
      type: "field",
      value: "tickets",
      choices: [
        { field: "ventas", label: "Ventas" },
        { field: "tickets", label: "Tickets" },
      ],
    });
    // A variable that is not a field one, even if the name is valid, marks nothing as chosen.
    const text = variable({ name: "texto", type: "text", value: "ventas" });
    const interactions = {
      events: {
        select: { writes: ["metrica", "texto"], selects: [], clears: [], opens: false },
      },
      variables: { metrica: metric, texto: text },
      emit: (event: string, detail?: WidgetEventDetail) => {
        sent.push([event, detail]);
      },
    };
    const selection = pointSelection(interactions);
    expect(selection?.isChosen("tickets")).toBe(true);
    expect(selection?.isChosen("ventas")).toBe(false);
    selection?.pick(0, "ventas");
    // A whole category of a chart (ADR 0205) goes without a value: only the row, without an empty
    // `value`.
    selection?.pick(3);
    expect(sent).toEqual([
      ["select", { row: 0, value: "ventas" }],
      ["select", { row: 3 }],
    ]);
    expect(sent[1]?.[1]).not.toHaveProperty("value");
    // Without interactions in the event there is nothing to touch.
    expect(pointSelection(interactions, "other")).toBeNull();
    expect(pointSelection(undefined)).toBeNull();
  });

  it("el clic en un gráfico emite la fila y el campo de la serie; una categoría, solo la fila", () => {
    const sent: (WidgetEventDetail | undefined)[] = [];
    const interactions = {
      events: { select: { writes: [], selects: ["zona"], clears: [], opens: false } },
      variables: {},
      emit: (_event: string, detail?: WidgetEventDetail) => {
        sent.push(detail);
      },
    };
    const fields = ["ventas", "tickets"];
    const onPick = chartPicks(pointSelection(interactions), (series) => fields[series]);
    onPick?.({ row: 4, series: 1 });
    onPick?.({ row: 2, series: null });
    expect(sent).toEqual([{ row: 4, value: "tickets" }, { row: 2 }]);
    // Without interactions in `select` there is no listener: the chart does not listen to clicks.
    expect(chartPicks(pointSelection(undefined), (series) => fields[series])).toBeUndefined();
  });
});

describe("choosing a row (ADR 0311)", () => {
  const main = result([["north"], ["south"], [null]]);
  const events = {
    writes: [],
    selects: ["region"],
    fields: { region: "v" },
    clears: [],
    opens: false,
  };
  const lent = (value: string, use: object = events) => {
    const emitted: unknown[] = [];
    const interactions = {
      variables: { region: variable({ value }) },
      events: { select: { ...events, ...use } },
      emit: (event: string, detail?: WidgetEventDetail) => emitted.push([event, detail]),
    };
    return { emitted, interactions: interactions as unknown as WidgetInteractions };
  };

  it("emits the whole row, and marks the one the variable holds", () => {
    const { emitted, interactions } = lent("south");
    const rows = rowSelection(interactions, main);
    rows?.pick(0);
    expect(emitted).toEqual([["select", { row: 0 }]]);
    expect(main.rows.map((row) => rows?.isChosen(row))).toEqual([false, true, false]);
  });

  it("marks none when the field is not in the result, and is not there without interactions", () => {
    const other = lent("south", { fields: { region: "city" } });
    expect(rowSelection(other.interactions, main)?.isChosen(["south"])).toBe(false);
    expect(rowSelection(undefined, main)).toBeNull();
  });
});
