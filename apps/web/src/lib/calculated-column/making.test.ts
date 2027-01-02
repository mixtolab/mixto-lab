import { type DatasetColumn, plainColumn } from "@mixto/core";
import { parseFormula, printFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import {
  addedColumn,
  comingFrom,
  isStarted,
  type Making,
  type MakingTable,
  readMaking,
  servesNow,
  startNew,
  startWith,
  usableColumns,
  usedColumns,
  withKind,
  withOperand,
  withRecipe,
} from "./making";

const formula = (text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return parsed.formula;
};
const calculated = (name: string, text: string): DatasetColumn => ({
  ...plainColumn(name, "decimal"),
  formula: formula(text),
});
/** What was measured in some gardens. */
const QUERIED: readonly DatasetColumn[] = [
  { ...plainColumn("lluvia", "decimal"), label: "Lluvia", format: "number", unit: "mm" },
  { ...plainColumn("riego", "decimal"), format: "number", unit: "mm" },
  plainColumn("plantas", "integer"),
  plainColumn("huerto", "text"),
  plainColumn("dia", "date"),
];
const table = (columns: readonly DatasetColumn[] = QUERIED): MakingTable => ({
  columns,
  currency: "CLP",
  bands: ["Bajo", "Medio", "Alto"],
  numbersOf: () => Array.from({ length: 300 }, (_, at) => at),
});
const TABLE = table();
const touch = (making: Making, name: string, within = TABLE) =>
  withOperand(making, { kind: "column", name }, within);
const opened = (column: DatasetColumn, within: MakingTable): Making => {
  const making = startWith(column, within);
  if (making === null) throw new Error("no es calculada");
  return making;
};
const written = ({ column }: Making) =>
  column?.formula === undefined ? null : printFormula(column.formula);
const math = (...names: string[]) =>
  names.reduce((making, name) => touch(making, name), withKind(startNew(), "math", TABLE));

describe("hacer una columna tocando las que hay", () => {
  it("cada toque llena el lugar que espera, y con los dos ya hay columna", () => {
    const one = math("lluvia");
    expect([one.slot, one.column]).toEqual(["right", null]);
    const both = touch(one, "riego");
    expect([both.slot, written(both)]).toEqual([null, "[lluvia] - [riego]"]);
    // Two that are measured in the same thing give that same thing.
    expect(both.column).toMatchObject({ format: "number", unit: "mm", role: "measure" });
    expect([...usedColumns(both)]).toEqual(["lluvia", "riego"]);
    // Touching another one changes the last that was put.
    expect(written(touch(both, "plantas"))).toBe("[lluvia] - [plantas]");
  });

  it("si hay una sola que sirva, la pone; y solo ofrece las que sirven", () => {
    const day = withKind(startNew(), "date", TABLE);
    expect(written(day)).toBe("WEEKDAY([dia])");
    // The day of the week is not added up.
    expect(day.column?.role).toBe("dimension");
    const usable = new Set(QUERIED.map(({ name }) => name));
    const waiting = withKind(startNew(), "math", TABLE);
    const serves = (name: string) => {
      const column = QUERIED.find((one) => one.name === name);
      return column === undefined ? undefined : servesNow(waiting, column, usable);
    };
    expect([serves("lluvia"), serves("huerto")]).toEqual([true, false]);
  });

  it("una nueva parte con una cuenta, y la primera columna decide cómo se hace", () => {
    const usable = new Set(QUERIED.map(({ name }) => name));
    const serves = (making: Making) =>
      QUERIED.filter((one) => servesNow(making, one, usable) === true).map(({ name }) => name);
    const fresh = startNew();
    expect([fresh.recipe.kind, fresh.slot, isStarted(fresh)]).toEqual(["math", "left", false]);
    // All of them serve while nobody has said anything; after a number, another number.
    expect(serves(fresh)).toEqual(["lluvia", "riego", "plantas", "huerto", "dia"]);
    const one = touch(fresh, "lluvia");
    expect([isStarted(one), serves(one)]).toEqual([true, ["lluvia", "riego", "plantas"]]);
    expect(written(touch(fresh, "dia"))).toBe("WEEKDAY([dia])");
    expect(touch(fresh, "huerto").recipe).toMatchObject({ kind: "texts", first: "huerto" });
    // Whoever changes their mind before going on is not left with the sentence of the one before.
    expect(touch(touch(fresh, "dia"), "riego").recipe).toMatchObject({
      kind: "math",
      left: { kind: "column", name: "riego" },
    });
    // Said by someone, it is not changed by a column.
    const said = withKind(fresh, "math", TABLE);
    expect(serves(said)).toEqual(["lluvia", "riego", "plantas"]);
    expect(isStarted({ ...fresh, label: "Falta" })).toBe(true);
  });

  it("al cambiar cómo se hace se queda con las columnas que sirven también ahí", () => {
    const bands = withKind(math("lluvia"), "bands", TABLE);
    expect(bands.recipe).toMatchObject({ kind: "bands", of: "lluvia", rest: "Alto" });
    expect(bands.column?.type).toBe("text");
    const back = withKind(bands, "math", TABLE);
    expect([back.slot, back.column]).toEqual(["right", null]);
    // A text does not go in a calculation.
    expect(withKind(touch(startNew(), "huerto"), "math", TABLE).slot).toBe("left");
  });

  it("los tramos parten repartidos como los datos de esa columna, con sus nombres", () => {
    const made = touch(withKind(startNew(), "bands", TABLE), "lluvia");
    const { recipe } = made;
    if (recipe?.kind !== "bands") throw new Error("otra frase");
    expect(recipe.limits.map(({ name }) => name)).toEqual(["Bajo", "Medio"]);
    expect(recipe.limits.every(({ under }) => under !== null)).toBe(true);
    expect([recipe.rest, made.column?.type]).toEqual(["Alto", "text"]);
  });

  it("lo que alguien eligió se queda al cambiar la cuenta, y lo que no, la sigue", () => {
    const made = math("lluvia", "riego");
    if (made.column === null || made.recipe?.kind !== "math") throw new Error("no hay columna");
    const chosen = { ...made, column: { ...made.column, decimals: 2, label: "Falta de agua" } };
    const other = withRecipe(chosen, { ...made.recipe, op: "multiply" }, TABLE);
    expect(other.column).toMatchObject({ decimals: 2, label: "Falta de agua", unit: "mm" });
    const free = withRecipe(made, { ...made.recipe, op: "share" }, TABLE);
    expect(free.column).toMatchObject({ format: "percent", unit: null, role: "dimension" });
  });

  it("al pasar a la fórmula a mano parte de lo que ya decía, y un porcentaje lo sigue siendo", () => {
    const both = math("lluvia", "riego");
    if (both.recipe?.kind !== "math") throw new Error("otra frase");
    const share = withRecipe(both, { ...both.recipe, op: "share" }, TABLE);
    const byHand = withKind(share, "formula", TABLE);
    expect(byHand.recipe).toEqual({ kind: "formula", text: "[Lluvia] / [riego]" });
    expect(byHand.column?.format).toBe("percent");
    const next = withRecipe(byHand, { kind: "formula", text: "[Lluvia] / [riego] / 2" }, TABLE);
    expect(next.column?.format).toBe("percent");
  });

  it("queda con el nombre que se le puso, sin pisar el de otra", () => {
    const made = math("lluvia", "riego");
    const added = addedColumn(made, " Falta de agua ", QUERIED);
    expect(added?.label).toBe("Falta de agua");
    expect(added?.name).not.toBe("");
    const again = addedColumn(made, "riego", QUERIED);
    expect(QUERIED.some(({ name }) => name === again?.name)).toBe(false);
    expect(addedColumn(startNew(), "x", QUERIED)).toBeNull();
  });
});

describe("la fórmula escrita a mano", () => {
  const read = (text: string, making: Partial<Making> = {}, within = TABLE) =>
    readMaking({ ...startNew(), ...making, recipe: { kind: "formula", text } }, within);

  it("mientras no termina, no está mala; y lo último que se pudo calcular se queda", () => {
    expect(read("[Lluvia] - ").problem?.unfinished).toBe(true);
    expect(read("").problem).toBeNull();
    const made = withKind(math("lluvia", "riego"), "formula", TABLE);
    const half = withRecipe(made, { kind: "formula", text: "[Lluvia] - " }, TABLE);
    expect(written(half)).toBe("[lluvia] - [riego]");
  });

  it("de un nombre mal escrito dice cuál era, y lo pone en su lugar", () => {
    const apply = (text: string) => {
      const fix = read(text).problem?.fix;
      return fix == null ? null : text.slice(0, fix.from) + fix.insert + text.slice(fix.to);
    };
    expect(apply("[Lluvai] * 2")).toBe("[Lluvia] * 2");
    expect(apply("lluvia * 2")).toBe("[Lluvia] * 2");
    expect(apply("RUOND([Lluvia], 1)")).toBe("ROUND([Lluvia], 1)");
    expect(apply("[zapato] * 2")).toBeNull();
  });

  it("no acepta resúmenes, ni textos en una resta", () => {
    expect(read("SUM([Lluvia])").problem).not.toBeNull();
    expect(read("[Lluvia] - [huerto]").problem?.reason).toBe("wrong_type");
  });
});

describe("una que ya está", () => {
  const columns = [
    ...QUERIED,
    calculated("agua", "[lluvia] + [riego]"),
    calculated("por_planta", "[agua] / [plantas]"),
  ];
  const within = table(columns);
  const open = (name: string, of = within) => {
    const column = of.columns.find((one) => one.name === name);
    if (column === undefined) throw new Error(name);
    return opened(column, of);
  };

  it("se abre con su frase, sin que un toque la cambie", () => {
    const agua = open("agua");
    expect(agua.recipe).toMatchObject({ kind: "math", op: "add" });
    expect([agua.slot, agua.last]).toEqual([null, null]);
    expect(touch(agua, "plantas", within)).toBe(agua);
  });

  it("si falta una de las que usa, ese lugar espera y el primer toque la arregla", () => {
    const without = table(columns.filter(({ name }) => name !== "riego"));
    const agua = open("agua", without);
    expect(agua.slot).toBe("right");
    expect(readMaking(agua, without).problem).toMatchObject({
      reason: "unknown_name",
      params: { name: "riego" },
    });
    expect(written(touch(agua, "plantas", without))).toBe("[lluvia] + [plantas]");
  });

  it("no puede usarse a sí misma ni a las que salen de ella", () => {
    const names = (of: string | null) => usableColumns({ of }, columns).map(({ name }) => name);
    expect(names("agua")).not.toContain("por_planta");
    expect(names("agua")).not.toContain("agua");
    expect(names("por_planta")).toContain("agua");
    expect(names(null)).toHaveLength(columns.length);
    expect(
      readMaking({ ...open("agua"), recipe: { kind: "formula", text: "[por_planta] * 2" } }, within)
        .problem,
    ).not.toBeNull();
    // Two with the same name: nobody knows which one it is.
    const twice = [...QUERIED, plainColumn("riego", "text")];
    expect(usableColumns({ of: null }, twice).map(({ name }) => name)).not.toContain("riego");
  });

  it("antes de quitarla se sabe cuáles se quedan sin calcular", () => {
    const more = [...columns, calculated("doble", "[por_planta] * 2")];
    expect(comingFrom("agua", more).map(({ name }) => name)).toEqual(["por_planta", "doble"]);
    expect(comingFrom("doble", more)).toEqual([]);
  });
});
