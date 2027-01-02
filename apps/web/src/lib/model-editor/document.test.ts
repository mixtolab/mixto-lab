import type { DatasetColumn } from "@mixto/core";
import { plainColumn } from "@mixto/core";
import {
  type DataModel,
  type DataModelMeasure,
  type DataModelTable,
  emptyDataModel,
  serializeDataModel,
  validateDataModel,
} from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import {
  asSnapshots,
  nameFor,
  problemPlace,
  removeSet,
  removeTable,
  suggestRelations,
  usesOfDimension,
  usesOfMeasure,
  usesOfSet,
  usesOfTable,
  withDateKind,
  withKey,
  withSet,
} from "./document";
import {
  buildMeasure,
  emptyMeasureForm,
  measureForm,
  needsOverTime,
  openedMeasureForm,
  SEVERAL_SETS,
  withColumnMoney,
} from "./measure-form";

const DATASET = "0a1b2c3d-0000-4000-8000-000000000001";

const columns: Record<string, DatasetColumn[]> = {
  venta: [
    plainColumn("tienda_id", "integer"),
    plainColumn("monto", "decimal"),
    plainColumn("dia", "date"),
  ],
  tienda: [plainColumn("tienda_id", "integer"), plainColumn("zona", "text")],
};

const model = (): DataModel => ({
  ...emptyDataModel(),
  tables: {
    venta: {
      label: "Ventas",
      datasetId: DATASET,
      kind: "rows",
      date: { column: "dia", kind: "local", grain: "day" },
    },
    tienda: { datasetId: DATASET, kind: "rows", key: ["tienda_id"] },
  },
});

const columnsOf = (table: string): DatasetColumn[] => columns[table] ?? [];

describe("nameFor", () => {
  it("hace un nombre interno sin tildes, sin repetir y que el modelo acepta", () => {
    expect(nameFor("Ventas netas (año)", new Set())).toBe("ventas_netas_ano");
    expect(nameFor("Ventas", new Set(["ventas", "ventas_2"]))).toBe("ventas_3");
    expect(nameFor("2024", new Set())).toBe("n_2024");
    const long = nameFor("a".repeat(80), new Set(["a".repeat(40)]));
    expect(long).toBe(`${"a".repeat(38)}_2`);
  });
});

describe("uniones sugeridas", () => {
  it("propone la columna que es la llave de la otra tabla, una vez y sin agregarla", () => {
    const start = model();
    expect(suggestRelations(start, columnsOf)).toEqual([
      { from: "venta", to: "tienda", column: "tienda_id" },
    ]);
    expect(start.relations).toEqual({});
  });

  it("no propone lo que ya está unido", () => {
    const joined: DataModel = {
      ...model(),
      relations: {
        venta_tienda: {
          from: "venta",
          to: "tienda",
          on: [{ from: "tienda_id", to: "tienda_id" }],
          cardinality: "many_to_one",
          default: false,
        },
      },
    };
    expect(suggestRelations(joined, columnsOf)).toEqual([]);
  });
});

describe("quitar piezas", () => {
  const full = (): DataModel => ({
    ...model(),
    dimensions: { zona: { table: "tienda", column: "zona" } },
    measures: {
      ventas: { table: "venta", value: { kind: "aggregate", agg: "sum", column: "monto" } },
    },
  });

  it("dice qué usa una tabla antes de quitarla", () => {
    expect(usesOfTable(full(), "tienda")).toEqual([{ kind: "dimension", name: "zona" }]);
    expect(usesOfTable(full(), "venta")).toEqual([{ kind: "measure", name: "ventas" }]);
  });

  it("ve las métricas y cortes que una fórmula nombra", () => {
    const built = buildMeasure(
      {
        ...emptyMeasureForm(full(), undefined),
        label: "Doble",
        mode: "formula",
        formula: "[ventas] * 2",
      },
      undefined,
      false,
    );
    if (!built.ok) throw new Error(built.reason);
    const withFormula: DataModel = {
      ...full(),
      measures: { ...full().measures, doble: built.measure },
    };
    expect(usesOfMeasure(withFormula, "ventas")).toEqual([{ kind: "measure", name: "doble" }]);
    expect(usesOfDimension(withFormula, "zona")).toEqual([]);
  });

  it("quita una tabla sin uso y deja el modelo válido", () => {
    const next = removeTable(model(), "tienda");
    expect(Object.keys(next.tables)).toEqual(["venta"]);
    expect(validateDataModel(serializeDataModel(next))).toEqual(
      expect.objectContaining({ ok: true }),
    );
  });
});

describe("el formulario de una métrica", () => {
  it("arma una medida válida y la vuelve a leer igual", () => {
    const form = {
      ...emptyMeasureForm(model(), "XQB"),
      label: "Ventas",
      table: "venta",
      column: "monto",
      format: "currency" as const,
      moneyFrom: "workspace" as const,
      decimals: "0",
    };
    const built = buildMeasure(form, undefined, false);
    if (!built.ok) throw new Error(built.reason);
    const next: DataModel = { ...model(), measures: { ventas: built.measure } };
    expect(validateDataModel(serializeDataModel(next))).toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(measureForm(next, "ventas", built.measure, "XQB")).toEqual(form);
  });

  it("conserva las monedas de respaldo al editar otra cosa", () => {
    const before = {
      label: "Ventas",
      table: "venta",
      value: { kind: "aggregate" as const, agg: "sum" as const, column: "monto" },
      format: {
        kind: "currency" as const,
        currency: {
          kind: "column" as const,
          columns: [
            { table: "venta", column: "moneda" },
            { table: "tienda", column: "moneda" },
          ],
          fallback: "XQB",
        },
      },
    };
    const form = measureForm(model(), "ventas", before, undefined);
    const built = buildMeasure({ ...form, label: "Ventas netas" }, before, false);
    expect(built).toEqual({ ok: true, measure: { ...before, label: "Ventas netas" } });
  });

  it("dice dónde no se entiende una fórmula", () => {
    const form = {
      ...emptyMeasureForm(model(), undefined),
      label: "X",
      mode: "formula" as const,
      formula: "SUM(",
    };
    expect(buildMeasure(form, undefined, false)).toMatchObject({ ok: false, reason: "formula" });
  });
});

describe("la moneda de una fórmula", () => {
  const formula = (text: string) => ({
    ...emptyMeasureForm(model(), "XQB"),
    label: "Margen",
    mode: "formula" as const,
    formula: text,
    format: "currency" as const,
    moneyFrom: "fixed" as const,
    moneyCode: "XTS",
  });
  const columnOf = (_table: string, column: string) => ({
    ...plainColumn(column, "decimal"),
    ...(column === "monto" ? { format: "currency" as const } : {}),
  });
  const written = (text: string, before?: DataModelMeasure) => {
    const built = buildMeasure(formula(text), before, false, columnOf);
    return built.ok ? built.measure : undefined;
  };

  it("se escribe solo si la fórmula lee una columna de dinero", () => {
    expect(written("SUM([ventas].[monto])")?.value).toMatchObject({
      currency: { kind: "fixed", currency: "XTS" },
    });
    expect(written("SUM([ventas].[unidades])")?.value).not.toHaveProperty("currency");
    expect(written("[ventas] - [costo]")?.value).not.toHaveProperty("currency");
  });

  it("se deja de escribir cuando la fórmula ya no lee dinero", () => {
    const before = written("SUM([ventas].[monto])");
    expect(written("[ventas] - [costo]", before)?.value).not.toHaveProperty("currency");
  });
});

describe("cómo se juntan las fotos en una fórmula", () => {
  const withSnapshot = (): DataModel => ({
    ...model(),
    tables: {
      // It is named like the `monto` column of the other: the formula text is not enough to know
      // it.
      monto: {
        datasetId: DATASET,
        kind: "snapshot",
        date: { column: "dia", kind: "local", grain: "day" },
        key: ["tienda_id"],
        gaps: "none",
      },
      venta: model().tables.venta as DataModel["tables"][string],
    },
  });
  const formula = (text: string, on: DataModel) => {
    const form = {
      ...emptyMeasureForm(on, undefined),
      label: "X",
      mode: "formula" as const,
      formula: text,
    };
    const built = buildMeasure(form, undefined, false);
    if (!built.ok) throw new Error(built.reason);
    return built.measure;
  };

  it("lo pide solo si resume una tabla de fotos", () => {
    const on = withSnapshot();
    expect(needsOverTime(on, "x", formula("SUM([venta].[monto])", on))).toBe(false);
    expect(needsOverTime(on, "x", formula("SUM([monto].[tienda_id])", on))).toBe(true);
  });

  it("no lo conserva si la fórmula ya no lee fotos", () => {
    const on = withSnapshot();
    const before = { ...formula("SUM([monto].[tienda_id])", on), overTime: "last" as const };
    expect(needsOverTime(on, "x", { ...formula("1", on), overTime: before.overTime })).toBe(false);
  });
});

describe("cómo viene la hora de una columna", () => {
  it("cambia en la tabla y en sus cortes a la vez", () => {
    const before: DataModel = {
      ...model(),
      dimensions: { dia: { table: "venta", column: "dia", date: "local" } },
    };
    const after = withDateKind(before, DATASET, "dia", "instant");
    expect(after.tables.venta?.date?.kind).toBe("instant");
    expect(after.dimensions.dia?.date).toBe("instant");
    expect(after.tables.tienda).toEqual(before.tables.tienda);
  });

  it("cambia también la vigencia de una relación y la fecha de las tasas", () => {
    const before: DataModel = {
      ...model(),
      relations: {
        zona: {
          from: "venta",
          to: "tienda",
          on: [{ from: "tienda_id", to: "tienda_id" }],
          cardinality: "many_to_one",
          default: false,
          validity: {
            since: "desde",
            until: "hasta",
            kind: "local",
            at: { column: "dia", kind: "local" },
          },
        },
      },
      rates: {
        table: "venta",
        dateColumn: "dia",
        dateKind: "local",
        currencyColumn: "moneda",
        valueColumn: "valor",
        baseCurrency: "XQB",
        maxAgeDays: 0,
      },
    };
    const after = withDateKind(before, DATASET, "dia", "instant");
    expect(after.relations.zona?.validity?.at.kind).toBe("instant");
    expect(after.rates?.dateKind).toBe("instant");
  });
});

describe("dinero sobre una columna con moneda", () => {
  const form = {
    ...emptyMeasureForm(model(), "XQB"),
    format: "currency" as const,
    column: "monto",
  };
  const plain = { ...plainColumn("monto", "decimal"), format: "currency" as const };
  const own = { ...plain, currency: "XTS" };

  it("parte en la moneda de la columna", () => {
    expect(withColumnMoney(form, own, "XQB")).toMatchObject({
      moneyFrom: "fixed",
      moneyCode: "XTS",
    });
  });

  it("vuelve a la del espacio al pasar a una columna que no dice su moneda", () => {
    const first = withColumnMoney(form, own, "XQB");
    expect(withColumnMoney(first, plain, "XQB")).toMatchObject({
      moneyFrom: "workspace",
      moneyCode: "XQB",
    });
  });

  it("no toca la moneda elegida a mano", () => {
    const chosen = { ...form, moneyByHand: true, moneyFrom: "fixed" as const, moneyCode: "XAA" };
    expect(withColumnMoney(chosen, own, "XQB")).toBe(chosen);
    expect(withColumnMoney(chosen, plain, "XQB")).toBe(chosen);
  });

  it("al abrir una métrica, la moneda igual a la de su columna la sigue", () => {
    const saved = { ...form, moneyByHand: true, moneyFrom: "fixed" as const, moneyCode: "XTS" };
    expect(openedMeasureForm(saved, own).moneyByHand).toBe(false);
    expect(openedMeasureForm({ ...saved, moneyCode: "XAA" }, own).moneyByHand).toBe(true);
  });
});

describe("the sets of a model (ADR 0430)", () => {
  const sum = (more: Partial<DataModelMeasure> = {}) =>
    ({
      label: "Out",
      table: "venta",
      value: { kind: "aggregate", agg: "sum", column: "monto" },
      ...more,
    }) as DataModelMeasure;
  const start = (): DataModel => ({
    ...model(),
    dimensions: { zona: { table: "tienda", column: "zona" } },
    measures: { out: sum(), only: sum({ sets: ["both"] }) },
  });
  const both = { label: "In both", dimension: "zona", has: "out", atLeastDays: 7 };

  it("is used by the measures that look only at it, and uses its cut and its measure", () => {
    const measured = withSet(start(), "both", both);
    expect(usesOfSet(measured, "both")).toEqual([{ kind: "measure", name: "only" }]);
    expect(usesOfDimension(measured, "zona")).toEqual([{ kind: "set", name: "both" }]);
    expect(usesOfMeasure(measured, "out")).toEqual([{ kind: "set", name: "both" }]);
    expect(problemPlace("/sets/both/has")).toEqual({ section: "sets", name: "both" });
  });

  it("the last one that is removed leaves the model as one that never had them", () => {
    const before = start();
    expect(removeSet(withSet(before, "both", both), "both")).toEqual(before);
    const two = withSet(withSet(before, "both", both), "other", both);
    expect(Object.keys(removeSet(two, "both").sets ?? {})).toEqual(["other"]);
  });

  it("editing something else of a measure keeps the sets it looks at", () => {
    const edited = (sets: string[]) => {
      const before = sum({ sets });
      const form = measureForm(start(), "only", before, undefined);
      const built = buildMeasure({ ...form, label: "Another name" }, before, false);
      return [form.within, built.ok ? built.measure.sets : null];
    };
    expect(edited(["both"])).toEqual(["both", ["both"]]);
    // Several at once are only written in the document: they are not lost for that.
    expect(edited(["both", "other"])).toEqual([SEVERAL_SETS, ["both", "other"]]);
    const form = measureForm(start(), "only", sum({ sets: ["both"] }), undefined);
    const all = buildMeasure({ ...form, within: "" }, sum({ sets: ["both"] }), false);
    expect(all.ok && "sets" in all.measure).toBe(false);
  });
});

describe("problemPlace", () => {
  it("ubica un problema por su ruta", () => {
    expect(problemPlace("/measures/ventas/value/column")).toEqual({
      section: "measures",
      name: "ventas",
    });
    expect(problemPlace("/time/zone")).toEqual({ section: "time", name: null });
    expect(problemPlace("")).toEqual({ section: "document", name: null });
  });
});

describe("lo que la pantalla deja insertar en una fórmula", () => {
  it("se entiende: medidas, columnas, divisiones y contar filas de una tabla", () => {
    const form = {
      ...emptyMeasureForm(model(), undefined),
      label: "Ticket",
      mode: "formula" as const,
      formula: "SUM([venta].[monto]) / COUNTROWS([venta])",
    };
    const built = buildMeasure(form, undefined, false);
    if (!built.ok) throw new Error(built.reason);
    const next: DataModel = { ...model(), measures: { ticket: built.measure } };
    expect(validateDataModel(serializeDataModel(next))).toEqual(
      expect.objectContaining({ ok: true }),
    );
    expect(usesOfTable(next, "venta")).toEqual([{ kind: "measure", name: "ticket" }]);
  });
});

describe("what tells the rows of a table apart", () => {
  const ID = "00000000-0000-4000-8000-000000000001";
  const list: DataModelTable = { kind: "rows", datasetId: ID, label: "Beds" };
  const day = { column: "day", kind: "local" as const, grain: "day" };

  it("is several columns together, in snapshots and in a list", () => {
    const beds = asSnapshots(list, day, ["ward", "bed"]);
    expect(beds).toEqual({
      ...list,
      kind: "snapshot",
      date: day,
      key: ["ward", "bed"],
      gaps: "none",
    });
    expect(withKey(list, ["ward", "bed"])).toEqual({ ...list, key: ["ward", "bed"] });
  });

  it("is not made up: without a column or without a date, it is not of snapshots yet", () => {
    expect(asSnapshots(list, day, [])).toBeNull();
    expect(asSnapshots(list, undefined, ["ward"])).toBeNull();
    // Its date does not tell them apart within that date.
    expect(asSnapshots(list, day, ["day"])).toBeNull();
  });

  it("can be nothing in a list, and never in snapshots", () => {
    expect(withKey({ ...list, key: ["ward"] }, [])).toEqual(list);
    const beds = asSnapshots(list, day, ["ward"]);
    if (beds === null) throw new Error("it is of snapshots");
    expect(withKey(beds, [])).toBe(beds);
  });

  it("keeps what a table of snapshots said of its gaps", () => {
    const beds = asSnapshots(list, day, ["ward"]);
    if (beds?.kind !== "snapshot") throw new Error("it is of snapshots");
    expect(withKey({ ...beds, gaps: "carry" }, ["ward", "bed"])).toMatchObject({ gaps: "carry" });
  });
});
