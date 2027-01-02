import { plainColumn } from "@mixto/core";
import { checkColumnFormula, parseFormula, printFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import {
  anotherLimit,
  emptyRecipe,
  formulaOf,
  inSlot,
  nextSlot,
  type Operand,
  partsOf,
  placed,
  proposedLimits,
  proposedName,
  RECIPE_KINDS,
  type Recipe,
  ratioOf,
  recipeOf,
  servesIn,
  totalRatio,
} from "./recipe";

const COLUMNS = [
  plainColumn("lluvia", "decimal"),
  plainColumn("riego", "float"),
  plainColumn("plantas", "integer"),
  plainColumn("huerto", "text"),
  plainColumn("cultivo", "text"),
  plainColumn("dia", "date"),
  plainColumn("momento", "datetime"),
  plainColumn("techado", "boolean"),
  plainColumn("notas", "json"),
];
const column = (name: string): Operand => ({ kind: "column", name });
const number = (value: string): Operand => ({ kind: "number", value });
const written = (recipe: Recipe) => {
  const formula = formulaOf(recipe, COLUMNS);
  return formula === null ? null : printFormula(formula);
};
const read = (text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return parsed.formula;
};

const BANDS: Recipe = {
  kind: "bands",
  of: "lluvia",
  limits: [
    { under: "-2.5", name: "Nada" },
    { under: "10", name: "Poca" },
  ],
  rest: "Mucha",
};
const SENTENCES: readonly [Recipe, string][] = [
  [
    { kind: "math", left: column("lluvia"), op: "subtract", right: column("riego") },
    "[lluvia] - [riego]",
  ],
  [{ kind: "math", left: column("lluvia"), op: "add", right: number("-1.5") }, "[lluvia] + -1.5"],
  [
    { kind: "math", left: number("100"), op: "multiply", right: column("plantas") },
    "100 * [plantas]",
  ],
  [
    { kind: "math", left: column("lluvia"), op: "divide", right: column("plantas") },
    "[lluvia] / [plantas]",
  ],
  [BANDS, 'CASE([lluvia] < -2.5, "Nada", [lluvia] < 10, "Poca", [lluvia] >= 10, "Mucha")'],
  [
    { kind: "texts", first: "huerto", between: " · ", second: "cultivo" },
    '[huerto] & " · " & [cultivo]',
  ],
  [{ kind: "texts", first: "huerto", between: "", second: "cultivo" }, "[huerto] & [cultivo]"],
  [{ kind: "date", part: "weekday", of: "dia" }, "WEEKDAY([dia])"],
  [{ kind: "date", part: "hour", of: "momento" }, "HOUR([momento])"],
  [{ kind: "fill", of: "lluvia", with: "0" }, "IFEMPTY([lluvia], 0)"],
  [{ kind: "fill", of: "huerto", with: 'Sin "nombre"' }, 'IFEMPTY([huerto], "Sin ""nombre""")'],
  [{ kind: "fill", of: "dia", with: "2031-02-05" }, "IFEMPTY([dia], DATE(2031, 2, 5))"],
];

describe("a sentence and its formula", () => {
  it.each(SENTENCES)("%j", (recipe, formula) => {
    expect(written(recipe)).toBe(formula);
    const node = read(formula);
    // It is calculated with what is in the table, and it is opened again with the same sentence.
    expect(checkColumnFormula(COLUMNS, { name: "nueva", formula: node }, null)).toMatchObject({
      ok: true,
    });
    expect(recipeOf(node, COLUMNS)).toEqual(recipe);
  });

  it("a percentage is a division that is seen as one", () => {
    const share: Recipe = {
      kind: "math",
      left: column("riego"),
      op: "share",
      right: column("lluvia"),
    };
    expect(written(share)).toBe("[riego] / [lluvia]");
    expect(recipeOf(read("[riego] / [lluvia]"), COLUMNS, "percent")).toEqual(share);
    expect(recipeOf(read("[riego] / [lluvia]"), COLUMNS, "number")).toMatchObject({ op: "divide" });
  });

  it("gives nothing while something is missing", () => {
    for (const kind of RECIPE_KINDS) expect(written(emptyRecipe(kind))).toBeNull();
    expect(written({ ...BANDS, rest: "" })).toBeNull();
    expect(written({ ...BANDS, limits: [{ under: null, name: "Poca" }] })).toBeNull();
    expect(written({ kind: "fill", of: "lluvia", with: "" })).toBeNull();
    expect(written({ kind: "fill", of: "lluvia", with: "poca" })).toBeNull();
    expect(written({ kind: "fill", of: "no_esta", with: "0" })).toBeNull();
  });

  it("leaves out a limit that is not over the one before, which nobody would be under", () => {
    const limits = [...(BANDS.kind === "bands" ? BANDS.limits : []), { under: "3", name: "Otra" }];
    expect(written({ ...BANDS, limits } as Recipe)).toBe(written(BANDS));
  });

  it.each([
    "[lluvia] - [riego] - 1",
    "ROUND([lluvia] / [riego], 2)",
    // A row without a value would be «Mucha» here, and nothing in the sentence.
    'CASE([lluvia] < 10, "Poca", "Mucha")',
    'CASE([lluvia] < 10, "Poca", [riego] >= 10, "Mucha")',
    'CASE([lluvia] < 10, "Poca", [lluvia] >= 11, "Mucha")',
    "CASE([lluvia] < 10, 1, [lluvia] >= 10, 2)",
    "IFEMPTY([lluvia], [riego])",
    "IFEMPTY([dia], DATE(2031, 13, 5 + 1))",
    'WEEKDAY(PERIODSTART([dia], "month"))',
    '[huerto] & " · " & [cultivo] & "."',
    "[lluvia]",
    "1 + 1 + [lluvia]",
  ])("is opened by hand: %s", (formula) => {
    expect(recipeOf(read(formula), COLUMNS)).toBeNull();
  });
});

describe("the places of a sentence", () => {
  it("are filled one after the other, and a column goes where it serves", () => {
    let recipe = emptyRecipe("math");
    expect(nextSlot(recipe)).toBe("left");
    recipe = placed(recipe, "left", column("lluvia"));
    expect(nextSlot(recipe)).toBe("right");
    recipe = placed(recipe, "right", number("3"));
    expect(nextSlot(recipe)).toBeNull();
    expect(inSlot(recipe, "right")).toEqual(number("3"));
    expect(inSlot(placed(recipe, "left", null), "left")).toBeNull();
    const serving = (kind: Recipe) =>
      COLUMNS.filter((one) => servesIn(kind, one)).map((one) => one.name);
    expect(serving(recipe)).toEqual(["lluvia", "riego", "plantas"]);
    expect(serving(emptyRecipe("texts"))).toEqual(["huerto", "cultivo"]);
    expect(serving(emptyRecipe("date"))).toEqual(["dia", "momento"]);
    expect(serving({ kind: "date", part: "hour", of: null })).toEqual(["momento"]);
    expect(serving(emptyRecipe("fill"))).not.toContain("momento");
    expect(serving(emptyRecipe("formula"))).not.toContain("notas");
    expect(partsOf("date")).not.toContain("hour");
    expect(partsOf("datetime")).toContain("hour");
  });
});

describe("what is proposed", () => {
  it("limits that leave a third in each band, easy to say", () => {
    expect(proposedLimits(Array.from({ length: 300 }, (_, at) => at + 1))).toEqual(["100", "200"]);
    expect(proposedLimits([0.0101, 0.0202, 0.0303, 0.0404, 0.0505, 0.0606])).toEqual([
      "0.03",
      "0.051",
    ]);
    // Almost all of them are the same: under it there is nobody.
    expect(proposedLimits([1, 1, 1, 1, 1, 9])).toEqual(["5"]);
    expect(proposedLimits([-4, -3, -2, -1])).toEqual(["-3", "-2"]);
    expect(proposedLimits([7, 7])).toEqual([]);
    expect(proposedLimits([])).toEqual([]);
    expect(proposedLimits([1e21, 2e21, 3e21]).every((one) => /^\d+$/.test(one))).toBe(true);
  });

  it("always a formula: the limits that are proposed are numbers the language reads", () => {
    for (const scale of [1e-9, 1e-3, 1, 1e6, 1e22]) {
      const limits = proposedLimits([1, 2, 3, 4, 5, 6].map((one) => one * scale));
      expect(limits.length).toBeGreaterThan(0);
      const bands = limits.map((under, at) => ({ under, name: `T${at}` }));
      expect(written({ kind: "bands", of: "lluvia", limits: bands, rest: "R" })).not.toBeNull();
    }
  });

  it("another limit, as far from the last as that one from the one before", () => {
    expect(
      anotherLimit([
        { under: "10", name: "a" },
        { under: "25", name: "b" },
      ]),
    ).toBe("40");
    expect(anotherLimit([{ under: "10", name: "a" }])).toBe("20");
    expect(anotherLimit([{ under: "0", name: "a" }])).toBe("1");
    expect(
      anotherLimit([
        { under: "0.1", name: "a" },
        { under: "0.3", name: "b" },
      ]),
    ).toBe("0.5");
    expect(anotherLimit([])).toBeNull();
  });

  it("a name with what it is made of", () => {
    expect(proposedName(SENTENCES[0]?.[0] as Recipe)).toEqual({
      is: "subtract",
      a: column("lluvia"),
      b: column("riego"),
    });
    expect(proposedName(BANDS)).toEqual({ is: "bands", a: column("lluvia") });
    expect(proposedName({ kind: "date", part: "month", of: "dia" })).toEqual({
      is: "date",
      part: "month",
    });
    for (const kind of RECIPE_KINDS) expect(proposedName(emptyRecipe(kind))).toBeNull();
  });
});

describe("a ratio of each row", () => {
  it.each([
    ["[riego] / [lluvia]", "SUM([riego]) / SUM([lluvia])"],
    ["ROUND([riego] / [lluvia], 2)", "SUM([riego]) / SUM([lluvia])"],
    ["([lluvia] - [riego]) / [lluvia]", "SUM([lluvia] - [riego]) / SUM([lluvia])"],
  ])("%s: the one of the total is %s", (formula, total) => {
    const found = totalRatio(read(formula));
    expect(found === null ? null : printFormula(found)).toBe(total);
  });

  it.each(["[riego] / 1000", "[riego] - [lluvia]", "[riego] * ([lluvia] / 2)", "[riego]"])(
    "%s does add up",
    (formula) => {
      expect(ratioOf(read(formula))).toBeNull();
    },
  );
});
