import type { WidgetColumn } from "@mixto/widgets";
import { partKey } from "@mixto/widgets-kit/parts";
import { describe, expect, it } from "vitest";
import {
  type ColumnFilter,
  type Criteria,
  distinctValues,
  type Filter,
  filterKind,
  isActive,
  matching,
} from "./filter";

const column = (type: WidgetColumn["type"]): WidgetColumn => ({ name: "c", type, role: null });

/** Made up: product, quantity, margin (fraction) and day. */
const rows: readonly (readonly unknown[])[] = [
  ["Sartén", "12", "0.31", "2026-03-01"],
  ["Cortina de baño", "3", "0.08", "2026-03-15T00:00:00Z"],
  ["Martillo", "0", null, "2026-04-02"],
  [null, "-5", "0.5", null],
];

const text = (at: number) => ({ at, write: (value: unknown) => String(value ?? "sin dato") });

const run = (criteria: Partial<Criteria>) =>
  matching(rows, {
    filters: [],
    search: "",
    columns: [text(0), text(1)],
    only: null,
    locale: "es",
    written: new Array<string | undefined>(rows.length),
    ...criteria,
  });

const found = (criteria: Partial<Criteria>): number[] | null => {
  const result = run(criteria);
  if (!result) return null;
  const list = [...result.mask.keys()].filter((i) => result.mask[i] === 1);
  expect(result.count).toBe(list.length);
  return list;
};

const filtered = (at: number, filter: Filter, scale = 1): number[] | null => {
  const one: ColumnFilter = { ...text(at), filter, scale };
  return found({ filters: [one] });
};

describe("el buscador y los filtros de la tabla", () => {
  it("a column that says another figure is looked for and filtered by it, and not by its value", () => {
    // How much of 20 each quantity is: 60 %, 15 %, none and nothing.
    const part = (row: readonly unknown[]) => (Number(row[1]) > 0 ? Number(row[1]) / 20 : null);
    const said = {
      ...text(1),
      words: (row: readonly unknown[]) => `${Number(part(row) ?? 0) * 100} %`,
      figure: part,
    };
    expect(found({ search: "60", columns: [said] })).toEqual([0]);
    expect(found({ search: "12", columns: [said] })).toEqual([]);
    const from = (min: string) =>
      found({ filters: [{ ...said, filter: { kind: "range", min, max: "" }, scale: 100 }] });
    expect(from("15")).toEqual([0, 1]);
    expect(from("50")).toEqual([0]);
    // The one that says none is in no range.
    expect(from("-100")).toEqual([0, 1]);
  });

  it("sin nada puesto no hay máscara: se ven todas", () => {
    expect(found({})).toBeNull();
    expect(found({ search: "   " })).toBeNull();
    expect(filtered(0, { kind: "text", text: " " })).toBeNull();
  });

  it("busca sin tildes ni mayúsculas, con todas las palabras y sin juntar dos columnas", () => {
    expect(found({ search: "SARTEN" })).toEqual([0]);
    expect(found({ search: "bano cort" })).toEqual([1]);
    expect(found({ search: "cortina 3" })).toEqual([1]);
    expect(found({ search: "sartén 3" })).toEqual([]);
    // «n12» would only exist by gluing the end of one column to the start of the other.
    expect(found({ search: "n12" })).toEqual([]);
    expect(found({ search: "sin dato" })).toEqual([3]);
  });

  it("guarda lo escrito de cada fila para no escribirlo dos veces", () => {
    let writes = 0;
    const write = (value: unknown) => {
      writes += 1;
      return String(value);
    };
    const columns = [{ at: 0, write }];
    const written = new Array<string | undefined>(rows.length);
    run({ search: "a", columns, written });
    run({ search: "ar", columns, written });
    expect(writes).toBe(rows.length);
  });

  it("un rango compara el número, y lo que falta queda fuera", () => {
    expect(filtered(1, { kind: "range", min: "0", max: "" })).toEqual([0, 1, 2]);
    expect(filtered(1, { kind: "range", min: "", max: "3" })).toEqual([1, 2, 3]);
    expect(filtered(1, { kind: "range", min: "1", max: "12" })).toEqual([0, 1]);
    // A percentage is written in points and kept as a fraction.
    expect(filtered(2, { kind: "range", min: "10", max: "" }, 100)).toEqual([0, 3]);
  });

  it("las fechas se comparan por el día, con hora o sin ella", () => {
    expect(filtered(3, { kind: "dates", from: "2026-03-15", to: "" })).toEqual([1, 2]);
    expect(filtered(3, { kind: "dates", from: "", to: "2026-03-15" })).toEqual([0, 1]);
  });

  it("una elección deja los valores elegidos, y varias condiciones se cumplen todas", () => {
    expect(
      filtered(0, { kind: "choices", values: new Set(["Martillo", null].map(partKey)) }),
    ).toEqual([2, 3]);
    const filters: ColumnFilter[] = [
      { ...text(1), filter: { kind: "range", min: "0", max: "" }, scale: 1 },
      { ...text(0), filter: { kind: "text", text: "art" }, scale: 1 },
    ];
    expect(found({ filters })).toEqual([0, 2]);
    expect(found({ filters, only: new Set([2, 3]) })).toEqual([2]);
    expect(found({ only: new Set([1]) })).toEqual([1]);
  });

  it("cada tipo de columna se filtra a su manera", () => {
    const some = distinctValues(rows, 0);
    expect(some?.map((choice) => choice.value)).toEqual([
      "Sartén",
      "Cortina de baño",
      "Martillo",
      null,
    ]);
    expect(distinctValues(rows, 0, undefined, 3)).toBeNull();
    expect(filterKind(column("text"), some)).toBe("choices");
    expect(filterKind(column("text"), null)).toBe("text");
    expect(filterKind(column("boolean"), some)).toBe("choices");
    expect(filterKind(column("decimal"), some)).toBe("range");
    expect(filterKind(column("date"), some)).toBe("dates");
    expect(filterKind(column("datetime"), some)).toBe("text");
    expect(isActive({ kind: "choices", values: new Set() })).toBe(false);
    expect(isActive({ kind: "dates", from: "", to: "2026-01-01" })).toBe(true);
  });
});

describe("the values of a filter", () => {
  const sold = [["Friday"], [null], ["Monday"], ["Friday"], ["Tuesday"]];
  const listed = (ordered?: readonly unknown[]) =>
    distinctValues(sold, 0, { ...column("text"), ordered })?.map((choice) => choice.value);

  it("go in the order its model says, however the rows came, and what is missing last (ADR 0462)", () => {
    expect(listed(["Monday", "Tuesday", "Friday"])).toEqual(["Monday", "Tuesday", "Friday", null]);
    expect(listed()).toEqual(["Friday", null, "Monday", "Tuesday"]);
  });
});

describe("a missing value and an empty text (ADR 0324)", () => {
  const values = [[null], [""], ["a"], ["null"], [null], [""]];

  it("are two choices", () => {
    expect(distinctValues(values, 0)?.map((choice) => choice.value)).toEqual([
      null,
      "",
      "a",
      "null",
    ]);
  });

  it("and choosing one does not bring the other", () => {
    for (const [value, rowsFound] of [
      [null, [0, 4]],
      ["", [1, 5]],
    ] as const) {
      const choice = distinctValues(values, 0)?.find((one) => one.value === value);
      const result = matching(values, {
        filters: [
          {
            at: 0,
            write: String,
            scale: 1,
            filter: { kind: "choices", values: new Set([choice?.key ?? "none"]) },
          },
        ],
        search: "",
        columns: [],
        only: null,
        locale: "en",
        written: [],
      });
      expect([...(result?.mask ?? [])].flatMap((on, i) => (on ? [i] : []))).toEqual(rowsFound);
    }
  });
});
