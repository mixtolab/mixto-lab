import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateDataModel } from "./data-model";
import { validateDataModelQuestion } from "./data-model-question";
import type { FormulaNode } from "./formula/nodes";

const url = new URL("../fixtures/data-model/v2-all-parts.json", import.meta.url);
const checked = validateDataModel(JSON.parse(readFileSync(url, "utf8")));
if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
const { model } = checked;

const MODEL = "0190bbbb-0000-7000-8000-0000000000aa";
const ask = (question: object) => validateDataModelQuestion({ model: MODEL, ...question }, model);
const problems = (question: object) => {
  const result = ask(question);
  return result.ok ? [] : result.problems.map((p) => `${p.path} ${p.reason}`);
};

describe("la pregunta a un modelo", () => {
  it("lo que se omite queda dicho", () => {
    expect(ask({ measures: ["venta"] })).toEqual({
      ok: true,
      question: {
        model: MODEL,
        columns: {},
        measures: ["venta"],
        by: [],
        filters: [],
        relations: [],
        currency: null,
        sets: [],
        setsPeriod: null,
        compare: null,
        until: null,
        before: null,
        sort: [],
        limit: null,
      },
    });
  });

  it("names its sets once each, and only those of the model (ADR 0430)", () => {
    const withSet = validateDataModel({
      ...JSON.parse(readFileSync(url, "utf8")),
      schemaVersion: 3,
      sets: { con_venta: { dimension: "sucursal", has: "lineas" } },
    });
    if (!withSet.ok) throw new Error(JSON.stringify(withSet.problems));
    const asking = (sets: string[]) => {
      const question = { model: MODEL, measures: ["venta"], sets };
      const result = validateDataModelQuestion(question, withSet.model);
      return result.ok ? [] : result.problems.map((p) => `${p.path} ${p.reason}`);
    };
    expect(asking(["con_venta"])).toEqual([]);
    expect(asking(["con_venta", "con_venta"])).toEqual(["/sets/1 repeated"]);
    expect(asking(["sin_venta", "constructor"])).toEqual([
      "/sets/0 unknown_name",
      "/sets/1 unknown_name",
    ]);
  });

  it("orders by the figure and by what it changed, each once", () => {
    const sort = [
      { field: "venta", direction: "desc", part: "change" },
      { field: "venta", direction: "desc" },
    ];
    expect(problems({ measures: ["venta"], sort })).toEqual([]);
    expect(problems({ measures: ["venta"], sort: [...sort, sort[0]] })).toEqual([
      "/sort/2/field repeated",
    ]);
  });

  it("acepta una con todas sus partes", () => {
    expect(
      problems({
        measures: ["venta", "meta", "existencia"],
        by: [
          { dimension: "zona" },
          { dimension: "fecha", level: "temporada" },
          { dimension: "apertura", level: "year" },
        ],
        filters: [
          { field: "familia", op: "in", value: ["Tornillos", "Pinturas"] },
          { field: "fecha", op: "between", value: ["2026-01-01", "2026-03-31"] },
          { field: "producto", op: "not_null" },
          { field: "feriado", op: "eq", value: false },
        ],
        relations: ["venta_sucursal_entrega", "despacho"],
        currency: "QBB",
        compare: { kind: "rule", name: "comercial" },
        sort: [{ field: "venta", direction: "desc" }],
        limit: { count: 10, rest: true },
      }),
    ).toEqual([]);
  });

  it.each<[string, object, string[]]>([
    ["sin medidas", { measures: [] }, ["/measures too_few"]],
    ["una medida que no está", { measures: ["margen"] }, ["/measures/0 unknown_name"]],
    [
      "un nombre heredado de todo objeto",
      { measures: ["constructor"] },
      ["/measures/0 unknown_name"],
    ],
    ["una medida repetida", { measures: ["venta", "venta"] }, ["/measures/1 repeated"]],
    [
      "un corte que no está",
      { measures: ["venta"], by: [{ dimension: "color" }] },
      ["/by/0/dimension unknown_name"],
    ],
    [
      "cortar por una medida",
      { measures: ["venta"], by: [{ dimension: "kilos" }] },
      ["/by/0/dimension unknown_name"],
    ],
    [
      "la fecha común sin nivel",
      { measures: ["venta"], by: [{ dimension: "fecha" }] },
      ["/by/0/level level_required"],
    ],
    [
      "un nivel que el calendario no tiene",
      { measures: ["venta"], by: [{ dimension: "fecha", level: "quincena" }] },
      ["/by/0/level unknown_name"],
    ],
    [
      "un nivel en lo que no es fecha",
      { measures: ["venta"], by: [{ dimension: "zona", level: "month" }] },
      ["/by/0/level level_not_allowed"],
    ],
    [
      "filtrar por una medida",
      { measures: ["venta"], filters: [{ field: "kilos", op: "gt", value: 5 }] },
      ["/filters/0/field filter_on_measure"],
    ],
    [
      "un rango de un solo lado",
      { measures: ["venta"], filters: [{ field: "fecha", op: "between", value: ["2026-01-01"] }] },
      ["/filters/0/value too_few"],
    ],
    [
      "una relación que no está",
      { measures: ["venta"], relations: ["venta_bodega"] },
      ["/relations/0 unknown_name"],
    ],
    [
      "dos relaciones para el mismo tramo",
      { measures: ["venta"], relations: ["venta_sucursal", "venta_sucursal_entrega"] },
      ["/relations/1 conflicting_relations"],
    ],
    [
      "ordenar por lo que no se pide",
      { measures: ["venta"], sort: [{ field: "kilos", direction: "asc" }] },
      ["/sort/0/field not_in_question"],
    ],
    [
      "un filtro con un texto que ninguna base guarda",
      {
        measures: ["venta"],
        filters: [
          { field: "familia", op: "eq", value: "a\u0000" },
          { field: "familia", op: "in", value: ["a", "\ud800"] },
          { field: "familia", op: "is_null" },
        ],
      },
      ["/filters/0/value unstorable_text", "/filters/1/value/1 unstorable_text"],
    ],
    ["una variable de página", { measures: ["venta"], variables: {} }, ["/variables unknown_key"]],
  ])("rechaza %s", (_name, question, expected) => {
    expect(problems(question)).toEqual(expected);
  });

  it("no se ordena por un acumulado, ni por una medida que use uno", () => {
    const venta: FormulaNode = { kind: "measure", name: "venta" };
    const written = (formula: FormulaNode) => ({ value: { kind: "formula" as const, formula } });
    const running = {
      ...model,
      measures: {
        ...model.measures,
        va: written({ kind: "call", fn: "running", args: [venta] }),
        mitad: written({
          kind: "call",
          fn: "divide",
          args: [
            { kind: "measure", name: "va" },
            { kind: "value", type: "integer", value: "2" },
          ],
        }),
        total: written({ kind: "call", fn: "total", args: [venta] }),
      },
    };
    const sorted = (field: string) => {
      const measures = ["va", "mitad", "total", "venta"];
      const sort = [{ field, direction: "asc" }];
      const result = validateDataModelQuestion({ model: MODEL, measures, sort }, running);
      return result.ok ? [] : result.problems.map((one) => `${one.path} ${one.reason}`);
    };
    expect(sorted("va")).toEqual(["/sort/0/field sort_by_running"]);
    expect(sorted("mitad")).toEqual(["/sort/0/field sort_by_running"]);
    expect(sorted("total")).toEqual([]);
    expect(sorted("venta")).toEqual([]);
  });

  it("no compara períodos en un modelo sin fecha común", () => {
    const compare = { kind: "rule", name: "comercial" };
    const asked = { model: MODEL, measures: ["venta"], compare };
    const { time: _, ...timeless } = model;
    const result = validateDataModelQuestion(asked, timeless);
    expect(result.ok ? [] : result.problems).toEqual([
      { path: "/compare", reason: "time_required", params: {} },
    ]);
    // Its sets have no other period either (ADR 0467); without one, they need no date.
    const sets = (against: unknown, during: unknown = null) =>
      validateDataModelQuestion(
        { ...asked, compare: null, setsPeriod: { against, during } },
        timeless,
      );
    expect(sets(compare)).toMatchObject({
      problems: [{ path: "/setsPeriod", reason: "time_required" }],
    });
    expect(sets(null, ["2026-09-01", "2026-09-30"])).toMatchObject({
      problems: [{ path: "/setsPeriod", reason: "time_required" }],
    });
    expect(sets(null).ok).toBe(true);
  });
});
