import {
  type ColumnClass,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  UNNAMED_COLUMN_PREFIX,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { DatasetAccessDto } from "./data-access-api";
import {
  type AccessDraft,
  type AccessFormState,
  accessRows,
  addedName,
  brokenColumns,
  changedRows,
  classesToSave,
  columnsToConfirm,
  confirmationOf,
  EMPTY_ACCESS_DRAFT,
  effectiveClass,
  inheritedClass,
  type KnownColumn,
  unsavedClasses,
} from "./data-access-form";

const col = (name: string, label: string | null = null): KnownColumn => ({
  name,
  type: "text",
  label,
});

/** The record of a made-up dataset, with whatever each test changes in it. */
function sheetOf(change: {
  columns?: DatasetAccessDto["columns"];
  published?: DatasetAccessDto["published"];
  governed?: boolean;
  unconfirmed?: string[];
}): DatasetAccessDto {
  return {
    revision: "huella",
    columns: change.columns ?? [],
    rowPolicies: 0,
    published:
      change.published === undefined
        ? { number: 3, columns: [col("id"), col("monto", "Monto vendido"), col("documento")] }
        : change.published,
    connection: {
      id: "c1",
      name: "Tienda",
      governed: change.governed ?? false,
      open: { total: 0, datasets: [], next: null },
    },
    viewer: { seesSensitive: true },
    ...(change.unconfirmed ? { unconfirmed: change.unconfirmed } : {}),
  };
}

const stateOf = (
  sheet: DatasetAccessDto,
  more: Partial<AccessFormState> = {},
): AccessFormState => ({
  sheet,
  draftColumns: [],
  added: [],
  choices: new Map(),
  ...more,
});

describe("las filas de la lista", () => {
  it("van en el orden de la versión publicada, con su clase guardada", () => {
    const rows = accessRows(
      stateOf(sheetOf({ columns: [{ column: "documento", class: "sensitive" }] })),
    );
    expect(rows.map((row) => [row.name, row.origin, row.stored, row.chosen])).toEqual([
      ["id", "published", "normal", "normal"],
      ["monto", "published", "normal", "normal"],
      ["documento", "published", "sensitive", "sensitive"],
    ]);
    expect(rows[1]?.label).toBe("Monto vendido");
  });

  it("después van las que solo están en el borrador, las guardadas que no están y las agregadas", () => {
    const rows = accessRows(
      stateOf(sheetOf({ columns: [{ column: "sueldo", class: "hidden" }] }), {
        draftColumns: [col("id"), col("region")],
        added: ["bono", "id"],
      }),
    );
    expect(rows.map((row) => [row.name, row.origin])).toEqual([
      ["id", "published"],
      ["monto", "published"],
      ["documento", "published"],
      ["region", "draft"],
      ["sueldo", "stored"],
      ["bono", "added"],
    ]);
    expect(rows.find((row) => row.name === "sueldo")?.type).toBeNull();
  });

  it("un nombre repetido en el resultado es una sola fila que dice cuántas veces aparece", () => {
    const rows = accessRows(
      stateOf(
        sheetOf({ published: { number: 1, columns: [col("id"), col("total"), col("total")] } }),
        // That the draft also brings it does not count it again.
        { draftColumns: [col("total"), col("total"), col("total")] },
      ),
    );
    expect(rows.map((row) => [row.name, row.times])).toEqual([
      ["id", 1],
      ["total", 2],
    ]);
  });

  it("marks the names that say a place, wherever they are", () => {
    const long = "x".repeat(DATASET_COLUMN_NAME_MAX_LENGTH);
    const rows = accessRows(
      stateOf(
        sheetOf({
          published: {
            number: 1,
            columns: [
              col("id"),
              // The name the dataset gives the second column if the source gives it none.
              col(`${UNNAMED_COLUMN_PREFIX}2`),
              // A file without a header row that lost columns: it still says a place.
              col(`${UNNAMED_COLUMN_PREFIX}9`),
              col(long),
            ],
          },
        }),
      ),
    );
    expect(rows.map((row) => row.byPosition)).toEqual([false, true, true, false]);
  });

  it("asks to confirm the places again, without repeating those the version no longer brings", () => {
    const sheet = sheetOf({
      columns: [
        { column: "column_1", class: "hidden" },
        { column: "column_7", class: "hidden" },
      ],
      published: { number: 2, columns: [col("column_1"), col("id")] },
      unconfirmed: ["column_1", "column_7"],
    });
    const rows = accessRows(stateOf(sheet));
    expect(columnsToConfirm(sheet, rows)).toEqual(["column_1"]);
    expect(brokenColumns(sheet, rows)).toEqual(["column_7"]);
    expect(columnsToConfirm(sheetOf({}), rows)).toEqual([]);
  });

  it("sin versión publicada, o sin saber sus columnas, la lista sale del borrador", () => {
    for (const published of [null, { number: 2, columns: null }]) {
      const rows = accessRows(
        stateOf(sheetOf({ published }), { draftColumns: [col("id"), col("monto")] }),
      );
      expect(rows.map((row) => [row.name, row.origin])).toEqual([
        ["id", "draft"],
        ["monto", "draft"],
      ]);
    }
  });

  it("lo elegido en pantalla se aplica por nombre y sobrevive a una ficha nueva", () => {
    const choices = new Map([
      ["monto", "sensitive" as const],
      ["documento", "hidden" as const],
    ]);
    const before = accessRows(stateOf(sheetOf({}), { choices }));
    expect(changedRows(before).map((row) => row.name)).toEqual(["monto", "documento"]);
    // Another person marked `documento` as hidden: it is no longer a change of whoever looks.
    const after = accessRows(
      stateOf(sheetOf({ columns: [{ column: "documento", class: "hidden" }] }), { choices }),
    );
    expect(changedRows(after).map((row) => row.name)).toEqual(["monto"]);
  });
});

describe("lo que se manda", () => {
  it("todas las columnas que quedan con clase, también las que no cambiaron", () => {
    const rows = accessRows(
      stateOf(sheetOf({ columns: [{ column: "documento", class: "sensitive" }] }), {
        choices: new Map([["monto", "hidden" as const]]),
      }),
    );
    expect(classesToSave(rows)).toEqual([
      { column: "monto", class: "hidden" },
      { column: "documento", class: "sensitive" },
    ]);
  });

  it("desmarcar la única columna manda la lista vacía", () => {
    const rows = accessRows(
      stateOf(sheetOf({ columns: [{ column: "documento", class: "sensitive" }], governed: true }), {
        choices: new Map([["documento", "normal" as const]]),
      }),
    );
    expect(classesToSave(rows)).toEqual([]);
    expect(changedRows(rows)).toHaveLength(1);
  });
});

describe("lo que se avisa antes de guardar", () => {
  const choose = (name: string, sheet = sheetOf({}), more: Partial<AccessFormState> = {}) =>
    accessRows(stateOf(sheet, { choices: new Map([[name, "sensitive" as const]]), ...more }));

  it("la primera protección de una conexión", () => {
    const sheet = sheetOf({});
    expect(confirmationOf(sheet, choose("documento", sheet))).toEqual({
      firstProtection: true,
      unconfirmed: [],
    });
  });

  it("una conexión que ya protege algo no vuelve a avisarlo", () => {
    const sheet = sheetOf({ governed: true });
    expect(confirmationOf(sheet, choose("documento", sheet))).toBeNull();
  });

  it("desmarcar no pide confirmar nada", () => {
    const sheet = sheetOf({
      columns: [{ column: "documento", class: "sensitive" }],
      governed: true,
    });
    const rows = accessRows(
      stateOf(sheet, { choices: new Map([["documento", "normal" as const]]) }),
    );
    expect(confirmationOf(sheet, rows)).toBeNull();
  });

  it("una columna que la versión publicada no trae: solo en el borrador o agregada a mano", () => {
    const sheet = sheetOf({ governed: true });
    const rows = accessRows(
      stateOf(sheet, {
        draftColumns: [col("region")],
        added: ["bono"],
        choices: new Map([
          ["region", "sensitive" as const],
          ["bono", "hidden" as const],
          ["documento", "sensitive" as const],
        ]),
      }),
    );
    expect(confirmationOf(sheet, rows)).toEqual({
      firstProtection: false,
      unconfirmed: ["region", "bono"],
    });
  });

  it("una columna sin nombre en la fuente se marca sin confirmar; con columnas desconocidas, no", () => {
    const adjusted = sheetOf({
      governed: true,
      published: { number: 1, columns: [col(`${UNNAMED_COLUMN_PREFIX}1`)] },
    });
    expect(confirmationOf(adjusted, choose(`${UNNAMED_COLUMN_PREFIX}1`, adjusted))).toBeNull();
    const unknown = sheetOf({ governed: true, published: { number: 1, columns: null } });
    const rows = choose("monto", unknown, { draftColumns: [col("monto")] });
    expect(confirmationOf(unknown, rows)?.unconfirmed).toEqual(["monto"]);
  });

  it("sin versión publicada no hay nada que pueda dejar de entregar", () => {
    const sheet = sheetOf({ governed: true, published: null });
    const rows = choose("monto", sheet, { draftColumns: [col("monto")] });
    expect(confirmationOf(sheet, rows)).toBeNull();
  });

  it("una columna que ya estaba marcada y solo cambia de clase no se vuelve a avisar", () => {
    const sheet = sheetOf({ columns: [{ column: "sueldo", class: "sensitive" }], governed: true });
    const rows = accessRows(stateOf(sheet, { choices: new Map([["sueldo", "hidden" as const]]) }));
    expect(confirmationOf(sheet, rows)).toBeNull();
  });
});

describe("lo que hoy deja a la versión publicada sin entregar", () => {
  it("las columnas con clase guardada que la versión publicada no trae", () => {
    const sheet = sheetOf({
      columns: [
        { column: "documento", class: "sensitive" },
        { column: "sueldo", class: "hidden" },
        { column: "region", class: "sensitive" },
      ],
    });
    const rows = accessRows(stateOf(sheet, { draftColumns: [col("region")] }));
    expect(brokenColumns(sheet, rows)).toEqual(["region", "sueldo"]);
  });

  it("si no se sabe qué trae la versión publicada, no afirma nada", () => {
    for (const published of [null, { number: 1, columns: null }]) {
      const sheet = sheetOf({ columns: [{ column: "sueldo", class: "hidden" }], published });
      expect(brokenColumns(sheet, accessRows(stateOf(sheet)))).toEqual([]);
    }
  });
});

describe("agregar una columna por su nombre", () => {
  const rows = accessRows(stateOf(sheetOf({})));

  it("le quita los espacios de los bordes", () => {
    expect(addedName(rows, "  sueldo ")).toEqual({ ok: true, name: "sueldo" });
  });

  it("no acepta un nombre vacío, uno que ya está ni uno con caracteres de control", () => {
    expect(addedName(rows, "   ")).toEqual({ ok: false, problem: "empty" });
    expect(addedName(rows, "monto")).toEqual({ ok: false, problem: "exists" });
    expect(addedName(rows, "sueldo\nbase")).toEqual({ ok: false, problem: "invalid" });
  });
});

describe("lo elegido sin guardar, como lo cuenta el editor", () => {
  const draftOf = (
    sheet: DatasetAccessDto | null,
    more: Partial<AccessDraft> = {},
  ): AccessDraft => ({ ...EMPTY_ACCESS_DRAFT, sheet, ...more });

  it("sin ficha leída no hay nada elegido", () => {
    expect(unsavedClasses(EMPTY_ACCESS_DRAFT, [col("id")])).toBe(0);
    expect(unsavedClasses(draftOf(null, { choices: new Map([["id", "hidden"]]) }), [])).toBe(0);
  });

  it("cuenta las columnas cuya clase elegida no es la guardada, y nada más", () => {
    const sheet = sheetOf({ columns: [{ column: "documento", class: "sensitive" }] });
    expect(unsavedClasses(draftOf(sheet), [])).toBe(0);
    const draft = draftOf(sheet, {
      added: ["sueldo", "bono"],
      choices: new Map([
        ["monto", "hidden"],
        ["documento", "normal"],
        ["sueldo", "sensitive"],
        // Equal to what is saved: it is not a change.
        ["id", "normal"],
      ]),
    });
    // «bono» was added to the list and stays normal: there is nothing of it to save.
    expect(unsavedClasses(draft, [])).toBe(3);
  });

  it("deja de contar lo que otra persona ya guardó igual", () => {
    const choices = new Map([["documento", "sensitive"]] as const);
    expect(unsavedClasses(draftOf(sheetOf({}), { choices }), [])).toBe(1);
    const reread = sheetOf({ columns: [{ column: "documento", class: "sensitive" }] });
    expect(unsavedClasses(draftOf(reread, { choices }), [])).toBe(0);
  });

  it("una columna del borrador cuenta mientras el borrador la tenga", () => {
    const draft = draftOf(sheetOf({}), { choices: new Map([["canal", "hidden"]]) });
    expect(unsavedClasses(draft, [col("canal")])).toBe(1);
    // The editor measured again and the column is no longer there: there is no row to save.
    expect(unsavedClasses(draft, [])).toBe(0);
  });
});

describe("la clase de una columna calculada", () => {
  const formula = (...names: string[]) => ({
    kind: "call" as const,
    fn: "add",
    args: names.map((name) => ({ kind: "column" as const, name })),
  });
  const columns = [
    { name: "lluvia" },
    { name: "duenno" },
    { name: "deuda" },
    { name: "a", formula: formula("lluvia", "duenno") },
    { name: "b", formula: formula("a", "deuda") },
  ];
  const classes: Record<string, ColumnClass> = { duenno: "sensitive", deuda: "hidden" };
  const classOf = (name: string): ColumnClass => classes[name] ?? "normal";

  it("es la más cerrada de las que usa, también a través de otra", () => {
    const all = columns.map(({ name }) => effectiveClass(name, columns, classOf));
    expect(all).toEqual(["normal", "sensitive", "hidden", "sensitive", "hidden"]);
  });

  it("dice de cuáles viene, y lo que se eligió para ella no cuenta como heredado", () => {
    expect(inheritedClass("a", columns, classOf)).toEqual({ class: "sensitive", from: ["duenno"] });
    expect(inheritedClass("b", columns, classOf)).toEqual({ class: "hidden", from: ["deuda"] });
    const own = (name: string): ColumnClass => (name === "a" ? "hidden" : "normal");
    expect(inheritedClass("a", columns, own)).toEqual({ class: "normal", from: [] });
    expect(inheritedClass("b", columns, own)).toEqual({ class: "hidden", from: ["a"] });
    expect(inheritedClass("duenno", columns, classOf)).toEqual({ class: "normal", from: [] });
  });
});
