import type { FormulaNode } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { writtenAs } from "./assist";
import { type FormulaVocabulary, formulaWords, type NamedColumn, tableWords } from "./words";

const column = (
  name: string,
  label: string | null,
  more: Partial<NamedColumn> = {},
): NamedColumn => ({ name, label, usual: "sum", cut: null, ...more });

/** A network of weather stations. */
const WEATHER: FormulaVocabulary = {
  measures: [
    { name: "temp_media", label: "Temperatura media" },
    { name: "_calor", label: "Días de calor" },
  ],
  cuts: [{ name: "zona", label: "Zona" }],
  tables: [
    {
      name: "mediciones",
      label: "Mediciones",
      columns: [
        column("lluvia_mm", "Lluvia"),
        column("estacion", "Estación", { usual: "count_distinct" }),
        column("codigo", "Código", { usual: "count_distinct" }),
      ],
    },
    {
      name: "estaciones",
      label: "Estaciones [red]",
      columns: [
        column("zona", "Zona", { usual: "count_distinct", cut: "zona" }),
        column("codigo", "Código", { usual: "count_distinct" }),
      ],
    },
  ],
};
const words = formulaWords(WEATHER);
const read = (text: string): FormulaNode | string => {
  const parsed = words.read(text);
  return parsed.ok ? parsed.formula : parsed.problem.reason;
};
const sum = (table: string, name: string): FormulaNode => ({
  kind: "call",
  fn: "sum",
  args: [{ kind: "column", table, name }],
});

describe("una fórmula con los nombres que lee la persona", () => {
  it("se escribe con ellos y se guarda con los de adentro", () => {
    expect(words.write(sum("mediciones", "lluvia_mm"))).toBe("SUM([Lluvia])");
    expect(read("SUM([Lluvia])")).toEqual(sum("mediciones", "lluvia_mm"));
    expect(read("[Temperatura media] / COUNTROWS([Mediciones])")).toEqual({
      kind: "call",
      fn: "divide",
      args: [
        { kind: "measure", name: "temp_media" },
        { kind: "call", fn: "countrows", args: [{ kind: "table", name: "mediciones" }] },
      ],
    });
  });

  it("dos columnas que se llaman igual van con su tabla, también si trae corchetes", () => {
    const own = sum("estaciones", "codigo");
    expect(words.write(own)).toBe("SUM([Estaciones [red]]].[Código])");
    expect(read(words.write(own))).toEqual(own);
    expect(read("SUM([Código])")).toEqual({
      kind: "call",
      fn: "sum",
      args: [{ kind: "measure", name: "Código" }],
    });
  });

  it("se entiende sin tildes ni mayúsculas y con el nombre técnico", () => {
    for (const text of ["SUM([lluvia])", "SUM([LLUVIA])", "SUM([lluvia_mm])"]) {
      expect(read(text), text).toEqual(sum("mediciones", "lluvia_mm"));
    }
    expect(read("[temperatura  MEDIA]")).toEqual({ kind: "measure", name: "temp_media" });
    expect(read("SUM([mediciones].[lluvia_mm])")).toEqual(sum("mediciones", "lluvia_mm"));
  });

  it("lo que separa la respuesta es un corte, y no una columna", () => {
    const total: FormulaNode = {
      kind: "call",
      fn: "total",
      args: [
        { kind: "measure", name: "temp_media" },
        { kind: "column", name: "zona" },
      ],
    };
    expect(words.write(total)).toBe("TOTAL([Temperatura media], [Zona])");
    expect(read("TOTAL([Temperatura media], [Zona])")).toEqual(total);
  });

  it("dice dónde está cada parte en el texto que se escribió", () => {
    const text = "SUM([Lluvia]) / [Nada]";
    const parsed = words.read(text);
    const at = parsed.ok ? parsed.spans.get("/args/1") : undefined;
    expect(at && text.slice(...at)).toBe("[Nada]");
    expect(read(text)).toMatchObject({ args: [{}, { kind: "measure", name: "Nada" }] });
  });

  it("el nombre de adentro de otra cosa, que nadie ve, no le quita el suyo", () => {
    const own = formulaWords({
      ...WEATHER,
      measures: [{ name: "lluvia", label: "Lluvia total" }],
    });
    expect(own.write(sum("mediciones", "lluvia_mm"))).toBe("SUM([Lluvia])");
    for (const text of ["SUM([Lluvia])", "SUM([lluvia])"]) {
      const parsed = own.read(text);
      expect(parsed.ok && parsed.formula, text).toEqual(sum("mediciones", "lluvia_mm"));
    }
  });

  it("de dos que se llaman igual va el nombre de adentro, y entonces nadie más se llama así", () => {
    const own = formulaWords({
      measures: [
        { name: "ventas", label: "Ventas netas" },
        { name: "brutas", label: "Ventas" },
      ],
      cuts: [],
      tables: [
        {
          name: "t",
          label: null,
          columns: [column("ventas_netas", "Ventas netas"), column("x", null)],
        },
      ],
    });
    const all: FormulaNode[] = [
      { kind: "measure", name: "ventas" },
      { kind: "measure", name: "brutas" },
      { kind: "column", table: "t", name: "ventas_netas" },
      { kind: "column", table: "t", name: "x" },
    ];
    const texts = all.map(own.write);
    expect(new Set(texts).size).toBe(texts.length);
    for (const [at, node] of all.entries()) {
      const parsed = own.read(texts[at] ?? "");
      expect(parsed.ok && parsed.formula, texts[at]).toEqual(node);
    }
  });

  it("lo que se escribe siempre se lee igual, con cualquier mezcla de nombres", () => {
    const labels = ["Venta", "venta", "Vénta", "a]b", "[", "", "x y", "t", "m0", "c0", null];
    let seed = 7;
    const pick = (size: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % size;
    };
    for (let turn = 0; turn < 400; turn += 1) {
      const label = () => labels[pick(labels.length)] ?? null;
      const vocabulary: FormulaVocabulary = {
        measures: Array.from({ length: pick(4) }, (_, i) => ({ name: `m${i}`, label: label() })),
        cuts: Array.from({ length: pick(3) }, (_, i) => ({ name: `d${i}`, label: label() })),
        tables: Array.from({ length: 1 + pick(3) }, (_, i) => ({
          name: i === 0 ? "t" : `t${i}`,
          label: label(),
          columns: Array.from({ length: pick(4) }, (__, j) => column(`c${j}`, label())),
        })),
      };
      const own = formulaWords(vocabulary);
      const all: FormulaNode[] = [
        ...vocabulary.measures.map(({ name }) => ({ kind: "measure" as const, name })),
        ...vocabulary.tables.flatMap((table) => [
          {
            kind: "call" as const,
            fn: "countrows",
            args: [{ kind: "table" as const, name: table.name }],
          },
          ...table.columns.map(({ name }) => ({
            kind: "column" as const,
            table: table.name,
            name,
          })),
        ]),
        ...vocabulary.cuts.map(({ name }) => ({
          kind: "call" as const,
          fn: "total",
          args: [
            { kind: "value" as const, type: "integer" as const, value: "1" },
            { kind: "column" as const, name },
          ],
        })),
      ];
      for (const node of all) {
        const text = own.write(node);
        const parsed = own.read(text);
        expect(parsed.ok && parsed.formula, `${text} ${JSON.stringify(vocabulary)}`).toEqual(node);
      }
    }
  });
});

describe("lo que se toca en la lista", () => {
  it("se escribe según lo que se pide ahí", () => {
    const rain = words.column("mediciones", "lluvia_mm");
    const zone = words.column("estaciones", "zona");
    const rows = words.rows("mediciones");
    if (rain === null || zone === null || rows === null) throw new Error("faltan nombres");
    expect(writtenAs(rain, "figure")).toBe("SUM([Lluvia])");
    expect(writtenAs(rain, "row")).toBe("[Lluvia]");
    expect(writtenAs(zone, "figure")).toBe("COUNTUNIQUE([Zona])");
    expect(writtenAs(zone, "cut")).toBe("[Zona]");
    expect(writtenAs(rows, "figure")).toBe("COUNTROWS([Mediciones])");
    expect(writtenAs(rows, "table")).toBe("[Mediciones]");
  });
});

describe("una fórmula sobre las columnas de una sola tabla", () => {
  const own = tableWords([
    column("lluvia_mm", "Lluvia"),
    column("codigo", "Código"),
    column("zona", "Código"),
    column("raro", "Con ] dentro"),
  ]);

  it("se lee con el nombre que se ve y se guarda con el de adentro", () => {
    const parsed = own.read("[Lluvia] * 2");
    expect(parsed.ok && own.write(parsed.formula)).toBe("[Lluvia] * 2");
    expect(parsed.ok && parsed.formula).toMatchObject({ args: [{ name: "lluvia_mm" }, {}] });
    // The one inside also works: it is the one of its query.
    expect(own.read("[lluvia_mm] * 2")).toMatchObject({ formula: parsed.ok && parsed.formula });
  });

  it("dos que se llaman igual se escriben distinto, y vuelven a ser las mismas", () => {
    for (const name of ["codigo", "zona", "raro"]) {
      const formula: FormulaNode = { kind: "column", name };
      const parsed = own.read(own.write(formula));
      expect(parsed.ok && parsed.formula).toEqual(formula);
    }
    expect(own.column("codigo")?.insert).not.toBe(own.column("zona")?.insert);
    expect(own.column("otra")).toBeNull();
  });
});
