import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { partKey } from "@mixto/widgets-kit/parts";
import { describe, expect, it } from "vitest";
import {
  columnStats,
  combineOf,
  combineRows,
  compareDecimalText,
  groupEntries,
  groupRows,
  MAX_WINDOW_ROWS,
  OVERSCAN,
  pageSlice,
  rowWindow,
  ruleTone,
  safeLink,
  sortLocaleOf,
  sortRows,
  WINDOW_STEP,
} from "./rows";

const column = (type: WidgetColumn["type"]): WidgetColumn => ({ name: "c", type, role: null });
const single = (values: readonly unknown[]) => values.map((value) => [value]);
const sorted = (
  values: readonly unknown[],
  type: WidgetColumn["type"],
  direction: "ascending" | "descending" = "ascending",
) => {
  const rows = single(values);
  return [...sortRows(rows, column(type), { column: 0, direction }, "es")].map((i) => rows[i]?.[0]);
};

describe("el orden de las filas", () => {
  it("goes by what its model says of a column, also when it is a number (ADR 0462)", () => {
    const by = (
      values: readonly unknown[],
      ordered: readonly unknown[],
      direction: "ascending" | "descending",
    ) => {
      const rows = single(values);
      const said = { ...column(typeof ordered[0] === "number" ? "integer" : "text"), ordered };
      return [...sortRows(rows, said, { column: 0, direction }, "es")].map((i) => rows[i]?.[0]);
    };
    const week = ["lunes", "martes", "domingo"];
    const came = ["domingo", null, "martes", "lunes"];
    expect(by(came, week, "ascending")).toEqual([...week, null]);
    expect(by(came, week, "descending")).toEqual(["domingo", "martes", "lunes", null]);
    expect(by([1, 7, 4], [7, 1, 4], "ascending")).toEqual([7, 1, 4]);
  });

  it("ordena los números por su valor, lleguen como número o como texto decimal", () => {
    expect(sorted(["10", "9", "-2.5", 3, "100.0"], "decimal")).toEqual([
      "-2.5",
      3,
      "9",
      "10",
      "100.0",
    ]);
    expect(sorted(["10", "9", "-2.5"], "decimal", "descending")).toEqual(["10", "9", "-2.5"]);
  });

  it("distingue dos cifras que Number deja iguales", () => {
    // 2^53 + 1 and 2^53: as `Number` they are the same value.
    expect(Number("9007199254740993")).toBe(Number("9007199254740992"));
    expect(sorted(["9007199254740993", "9007199254740992", "9007199254740994"], "integer")).toEqual(
      ["9007199254740992", "9007199254740993", "9007199254740994"],
    );
    expect(sorted(["9007199254740992", "9007199254740993"], "integer", "descending")).toEqual([
      "9007199254740993",
      "9007199254740992",
    ]);
  });

  it("lo que falta va al final, suba o baje el orden", () => {
    expect(sorted([null, "2", "", "1", undefined], "integer")).toEqual([
      "1",
      "2",
      null,
      "",
      undefined,
    ]);
    expect(sorted([null, "2", "1"], "integer", "descending")).toEqual(["2", "1", null]);
    expect(sorted([null, "b", "a"], "text", "descending")).toEqual(["b", "a", null]);
  });

  it("el texto se ordena con las reglas del idioma, y los números de adentro por su valor", () => {
    expect(sorted(["zorro", "Álamo", "ancla", "Tienda 10", "Tienda 9"], "text")).toEqual([
      "Álamo",
      "ancla",
      "Tienda 9",
      "Tienda 10",
      "zorro",
    ]);
  });

  it("las fechas y los booleanos tienen su orden", () => {
    expect(sorted(["2026-03-01", "2025-12-31", "2026-01-15"], "date")).toEqual([
      "2025-12-31",
      "2026-01-15",
      "2026-03-01",
    ]);
    expect(sorted([true, false, true], "boolean")).toEqual([false, true, true]);
  });

  it("dos filas iguales quedan como llegaron, en los dos sentidos", () => {
    const rows = [
      ["1", "a"],
      ["1", "b"],
      ["0", "c"],
    ];
    const by = (direction: "ascending" | "descending") =>
      [...sortRows(rows, column("integer"), { column: 0, direction }, "es")].map(
        (i) => rows[i]?.[1],
      );
    expect(by("ascending")).toEqual(["c", "a", "b"]);
    expect(by("descending")).toEqual(["a", "b", "c"]);
  });

  it("ordena solo las filas que se le piden", () => {
    const rows = single(["5", "1", "4", "2", "3"]);
    const among = Uint32Array.from([0, 2, 4]);
    expect([
      ...sortRows(rows, column("integer"), { column: 0, direction: "ascending" }, "es", among),
    ]).toEqual([4, 2, 0]);
    expect([...among]).toEqual([0, 2, 4]);
  });

  it("compara textos decimales sin perder dígitos", () => {
    expect(compareDecimalText("1.10", "1.1")).toBe(0);
    expect(compareDecimalText("-0", "0.000")).toBe(0);
    expect(compareDecimalText("007", "7.0")).toBe(0);
    expect(compareDecimalText("-3", "2")).toBeLessThan(0);
    expect(compareDecimalText("-3", "-20")).toBeGreaterThan(0);
    expect(compareDecimalText("0.30000000000000000001", "0.3")).toBeGreaterThan(0);
    expect(compareDecimalText("12", "9")).toBeGreaterThan(0);
  });
});

describe("lo que se sabe de una columna", () => {
  it("encuentra el número más grande y el texto más largo", () => {
    const rows = single(["12", "-3400.5", null, "7"]);
    expect(columnStats(rows, 0, true)).toEqual({ widestNumber: 1, maxAbs: 3400.5, longestText: 1 });
    expect(columnStats(single(["ab", "abcd", "abc"]), 0, false)).toEqual({
      widestNumber: -1,
      maxAbs: 0,
      longestText: 1,
    });
    expect(columnStats(single([null, ""]), 0, true)).toEqual({
      widestNumber: -1,
      maxAbs: 0,
      longestText: -1,
    });
    expect(columnStats(single(["0", "0"]), 0, true).widestNumber).toBe(0);
  });

  it("gana la primera regla que se cumple", () => {
    const rules = [
      { when: "atLeast", value: 100, tone: "success", label: "" },
      { when: "below", value: 0, tone: "danger", label: "" },
      { when: "atMost", value: 10, tone: "warning", label: "" },
    ] as const;
    expect(ruleTone(rules, "100")).toBe("success");
    expect(ruleTone(rules, "-1")).toBe("danger");
    expect(ruleTone(rules, "10")).toBe("warning");
    expect(ruleTone(rules, "50")).toBeNull();
    expect(ruleTone(rules, null)).toBeNull();
    expect(ruleTone([{ when: "above", value: 100, tone: "success", label: "" }], "100")).toBeNull();
    expect(ruleTone([], "100")).toBeNull();
  });

  it("solo una dirección http o https se vuelve enlace", () => {
    expect(safeLink("https://ejemplo.test/ficha?id=7")).toBe("https://ejemplo.test/ficha?id=7");
    expect(safeLink(" http://ejemplo.test ")).toBe("http://ejemplo.test/");
    for (const value of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<p>",
      "//ejemplo.test",
      "/ruta",
      "ejemplo.test",
      "https://",
      7,
      null,
    ]) {
      expect(safeLink(value)).toBeNull();
    }
  });
});

describe("los grupos", () => {
  const rows = [
    ["norte", "a"],
    ["sur", "b"],
    ["norte", "c"],
    ["oeste", "d"],
    [null, "e"],
  ];
  const summary: WidgetResult = {
    columns: [
      { name: "zona", type: "text", role: "dimension" },
      { name: "venta", type: "decimal", role: "measure" },
    ],
    rows: [
      ["sur", "10"],
      ["norte", "20"],
      ["este", "0"],
    ],
    slots: { key: ["zona"], values: ["venta"] },
    restRow: null,
    rowsBeforeLimit: 3,
    truncated: false,
  };
  const groups = groupRows(rows, 0, summary, 0);

  it("junta las filas por su llave, en el orden de los subtotales, y no pierde ninguna", () => {
    expect(groups.map((group) => [group.key, group.summary, [...group.rows]])).toEqual([
      [partKey("sur"), 0, [1]],
      [partKey("norte"), 1, [0, 2]],
      [partKey("este"), 2, []],
      [partKey("oeste"), -1, [3]],
      [partKey(null), -1, [4]],
    ]);
    expect(groups.reduce((sum, group) => sum + group.rows.length, 0)).toBe(rows.length);
  });

  it("dibuja el encabezado de cada grupo y, de los abiertos, sus filas", () => {
    const order = groups.map((_, g) => g);
    const same = (list: Uint32Array) => list;
    expect([...groupEntries(groups, order, new Set(), same)]).toEqual([-1, -2, -3, -4, -5]);
    expect([...groupEntries(groups, order, new Set(["norte", null].map(partKey)), same)]).toEqual([
      -1, -2, 0, 2, -3, -4, -5, 4,
    ]);
    expect([
      ...groupEntries(groups, [1, 0], new Set([partKey("norte")]), (list) =>
        list.slice().reverse(),
      ),
    ]).toEqual([-2, 2, 0, -1]);
  });
});

describe("las páginas y la ventana", () => {
  it("parte las filas en tramos y acerca una página fuera de rango", () => {
    expect(pageSlice(95, 25, 1)).toEqual({ page: 1, pageCount: 4, from: 0, to: 25 });
    expect(pageSlice(95, 25, 4)).toEqual({ page: 4, pageCount: 4, from: 75, to: 95 });
    expect(pageSlice(95, 25, 9)).toEqual({ page: 4, pageCount: 4, from: 75, to: 95 });
    expect(pageSlice(95, 25, 0)).toEqual({ page: 1, pageCount: 4, from: 0, to: 25 });
    expect(pageSlice(0, 25, 1)).toEqual({ page: 1, pageCount: 1, from: 0, to: 0 });
    expect(pageSlice(250_000, MAX_WINDOW_ROWS, 3)).toEqual({
      page: 3,
      pageCount: 3,
      from: 200_000,
      to: 250_000,
    });
  });

  it("dibuja lo visible más su margen, y nunca más que eso", () => {
    expect(rowWindow(100_000, 0, 10)).toEqual({ start: 0, end: WINDOW_STEP + 10 + OVERSCAN });
    const middle = rowWindow(100_000, 50_003, 10);
    expect(middle.start).toBe(50_003 - (50_003 % WINDOW_STEP) - OVERSCAN);
    expect(middle.start).toBeLessThanOrEqual(50_003 - OVERSCAN + WINDOW_STEP);
    expect(middle.end).toBeGreaterThanOrEqual(50_003 + 10 + OVERSCAN);
    expect(middle.end - middle.start).toBe(2 * OVERSCAN + WINDOW_STEP + 10);
    expect(rowWindow(100_000, 99_999, 10).end).toBe(100_000);
    expect(rowWindow(100_000, 5_000_000, 10).end).toBe(100_000);
    expect(rowWindow(3, 0, 10)).toEqual({ start: 0, end: 3 });
    expect(rowWindow(0, 0, 10)).toEqual({ start: 0, end: 0 });
  });

  it("un desplazamiento menor que el paso no cambia lo que se dibuja", () => {
    const first = WINDOW_STEP * 100;
    expect(rowWindow(100_000, first + WINDOW_STEP - 1, 10)).toEqual(rowWindow(100_000, first, 10));
    expect(rowWindow(100_000, first + WINDOW_STEP, 10)).not.toEqual(rowWindow(100_000, first, 10));
  });
});

describe("el idioma en que se ordena el texto", () => {
  // In Swedish «ä» goes after «z»; in German, next to «a».
  const rows = [["ä"], ["z"]];
  const sorted = (environment: { locale: string; language?: string }) =>
    [
      ...sortRows(
        rows,
        column("text"),
        { column: 0, direction: "ascending" },
        sortLocaleOf(environment),
      ),
    ].map((i) => rows[i]?.[0]);

  it("es el del espacio aunque los números se escriban de otra forma", () => {
    expect(sorted({ locale: "de-DE", language: "sv" })).toEqual(["z", "ä"]);
    expect(sorted({ locale: "sv-SE", language: "de" })).toEqual(["ä", "z"]);
  });

  it("sin idioma del espacio, el del formato", () => {
    expect(sorted({ locale: "sv" })).toEqual(["z", "ä"]);
  });
});

describe("el total de unas filas (ADR 0243)", () => {
  it("se junta solo lo que da lo mismo que el total del servidor", () => {
    expect(combineOf("sum", "sum")).toBe("sum");
    expect(combineOf("sum", "value")).toBe("sum");
    expect(combineOf("count_rows", "count_rows")).toBe("sum");
    expect(combineOf("count", "count_rows")).toBe("sum");
    expect(combineOf("min", "value")).toBe("min");
    expect(combineOf("max", "max")).toBe("max");
    // An average of averages or a sum of distincts would give another number.
    expect(combineOf("avg", "avg")).toBeNull();
    expect(combineOf("count_distinct", "count_distinct")).toBeNull();
    expect(combineOf("sum", "avg")).toBeNull();
    expect(combineOf("count_rows", "value")).toBeNull();
    expect(combineOf("min", "max")).toBeNull();
    expect(combineOf(undefined, "sum")).toBeNull();
    expect(combineOf("sum", undefined)).toBeNull();
  });

  it("junta las filas marcadas, salta lo que falta y no inventa con lo que no es número", () => {
    const rows = [["10"], [20], [null], ["x"], [-5]];
    const mask = Uint8Array.from([1, 1, 1, 0, 1]);
    expect(combineRows(rows, 0, "sum", null, mask)).toBe(25);
    expect(combineRows(rows, 0, "min", null, mask)).toBe(-5);
    expect(combineRows(rows, 0, "max", Uint32Array.from([0, 1]), null)).toBe(20);
    expect(combineRows(rows, 0, "sum", Uint32Array.from([2]), null)).toBeNull();
    expect(combineRows(rows, 0, "sum", null, null)).toBeUndefined();
  });
});
