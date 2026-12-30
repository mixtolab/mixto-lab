import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineDocument } from "./documents";
import {
  checkDocumentStructure,
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  MAX_DOCUMENT_PROBLEMS,
  problemsFromZod,
  SIZE_ORIGINS,
  type StructureProblemReason,
} from "./documents-problems";
import { validatePage } from "./page-document";

// A made-up document with two versions: 2 changes the name from `nombre` to `titulo`.
const v1 = z.strictObject({ nombre: z.string().min(1), tags: z.array(z.string()).max(2) });
const v2 = z.strictObject({ titulo: z.string().min(1), tags: z.array(z.string()).max(2) });
const nota = defineDocument({
  kind: "nota-de-prueba",
  versions: { 1: v1, 2: v2 },
  current: v2,
  upgrades: {
    1: (previous) => {
      const { nombre, ...rest } = v1.parse(previous);
      return { titulo: nombre, ...rest };
    },
  },
});

describe("checkDocumentStructure", () => {
  it("un documento de una versión anterior se abre convertido", () => {
    expect(checkDocumentStructure(nota, { schemaVersion: 1, nombre: "a", tags: [] })).toEqual({
      ok: true,
      value: { titulo: "a", tags: [] },
      upgradedFrom: 1,
    });
  });

  it("los problemas de una versión anterior apuntan al documento como llegó", () => {
    const result = checkDocumentStructure(nota, { schemaVersion: 1, nombre: "", tags: [1] });
    expect(result.ok ? [] : result.problems.map((p) => [p.path, p.reason])).toEqual([
      ["/nombre", "too_short"],
      ["/tags/0", "wrong_type"],
    ]);
  });

  it("una versión más nueva que la app no se acepta", () => {
    const result = checkDocumentStructure(nota, { schemaVersion: 3, otra: "cosa" });
    expect(result.ok ? [] : result.problems).toEqual([
      {
        path: "/schemaVersion",
        reason: "newer_version",
        params: { schemaVersion: 3, currentVersion: 2 },
      },
    ]);
  });

  it("un documento actual se lee tal cual", () => {
    expect(checkDocumentStructure(nota, { schemaVersion: 2, titulo: "b", tags: ["x"] })).toEqual({
      ok: true,
      value: { titulo: "b", tags: ["x"] },
      upgradedFrom: null,
    });
  });
});

describe("un documento con más problemas de los que el esquema puede juntar", () => {
  // An uncapped list inside a map: Zod adds the list's problems with `push(...list)`, and with
  // 400,000 it passes the argument cap and throws RangeError.
  const filas = z.strictObject({ filas: z.record(z.string(), z.array(z.string())) });
  const ancho = defineDocument({
    kind: "ancho-de-prueba",
    versions: { 1: filas },
    current: filas,
    upgrades: {},
  });

  it("se rechaza diciendo que son demasiados, y no cae", () => {
    const raw = { schemaVersion: 1, filas: { a: Array.from({ length: 400_000 }, () => 1) } };
    expect(checkDocumentStructure(ancho, raw)).toEqual({
      ok: false,
      problems: [{ path: "", reason: "too_many_problems", params: { shown: 0 } }],
    });
  });

  it("un error del esquema que no es ese se lanza tal cual", () => {
    // The error is thrown inside the schema, on reading the value of a key of the map.
    const raw = {
      schemaVersion: 1,
      filas: {
        get a(): never {
          throw new TypeError("no se puede leer");
        },
      },
    };
    expect(() => checkDocumentStructure(ancho, raw)).toThrow(TypeError);
  });
});

describe("cada origen de un aviso de tamaño de Zod cae en la razón que le toca", () => {
  // Each case is a real Zod schema with a value that passes its cap and another that does not reach
  // its floor: the origin is set by the library, not by the test. `null`: no reason on the list
  // describes it, so `invalid` comes out.
  type Side = readonly [schema: z.ZodType, value: unknown];
  interface OriginCase {
    readonly big: Side;
    readonly small: Side;
    readonly reasons: readonly [big: StructureProblemReason, small: StructureProblemReason] | null;
  }
  const text = ["too_long", "too_short"] as const;
  const number = ["too_large", "too_small"] as const;
  const list = ["too_many", "too_few"] as const;
  const cases: Record<string, OriginCase> = {
    string: { big: [z.string().max(1), "ab"], small: [z.string().min(2), "a"], reasons: text },
    number: { big: [z.number().max(1), 2], small: [z.number().min(2), 1], reasons: number },
    int: { big: [z.int(), 2 ** 53], small: [z.int(), -(2 ** 53)], reasons: number },
    bigint: { big: [z.bigint().max(1n), 2n], small: [z.bigint().min(2n), 1n], reasons: number },
    array: {
      big: [z.array(z.string()).max(0), ["a"]],
      small: [z.array(z.string()).min(1), []],
      reasons: list,
    },
    set: {
      big: [z.set(z.string()).max(0), new Set(["a"])],
      small: [z.set(z.string()).min(1), new Set()],
      reasons: list,
    },
    map: {
      big: [z.map(z.string(), z.string()).max(0), new Map([["a", "b"]])],
      small: [z.map(z.string(), z.string()).min(1), new Map()],
      reasons: list,
    },
    date: {
      big: [z.date().max(new Date(0)), new Date(1)],
      small: [z.date().min(new Date(1)), new Date(0)],
      reasons: null,
    },
    file: {
      big: [z.file().max(0), new File(["a"], "a")],
      small: [z.file().min(1), new File([], "a")],
      reasons: null,
    },
    // It is not in Zod's type: it is what it says of a length cap on something that is neither text
    // nor list.
    unknown: {
      big: [z.custom().check(z.maxLength(1)), { length: 2 }],
      small: [z.custom().check(z.minLength(2)), { length: 1 }],
      reasons: null,
    },
  };

  const originOf = (issue: z.core.$ZodIssue | undefined) =>
    issue && "origin" in issue ? issue.origin : undefined;

  it("hay un caso por cada origen de la tabla, más el que Zod dice cuando no sabe", () => {
    expect(Object.keys(cases).sort()).toEqual([...Object.keys(SIZE_ORIGINS), "unknown"].sort());
  });

  for (const [origin, { big, small, reasons }] of Object.entries(cases)) {
    for (const [side, [schema, value]] of [
      ["too_big", big],
      ["too_small", small],
    ] as const) {
      it(`${origin}, ${side}`, () => {
        const issues = schema.safeParse(value).error?.issues ?? [];
        expect(issues.map((i) => [i.code, originOf(i)])).toEqual([[side, origin]]);
        const [found] = problemsFromZod(issues, value);
        expect(found?.reason).toBe(reasons ? reasons[side === "too_big" ? 0 : 1] : "invalid");
        if (!reasons) expect(found?.params).toEqual({ detail: side });
      });
    }
  }

  it("un aviso sin origen no se dice como una lista", () => {
    // A cap that is neither number nor date: Zod sets no origin.
    const issues = z
      .custom()
      .check(z.lte("a" as unknown as number))
      .safeParse("b").error?.issues;
    expect(issues?.map((i) => [i.code, originOf(i)])).toEqual([["too_big", undefined]]);
    expect(problemsFromZod(issues ?? [], "b")).toEqual([
      { path: "", reason: "invalid", params: { detail: "too_big" } },
    ]);
  });
});

describe("dos topes del mismo lado en un campo dan un solo problema, con el que más aprieta", () => {
  const translate = (schema: z.ZodType, value: unknown) =>
    problemsFromZod(schema.safeParse(value).error?.issues ?? [], value);
  const bound = (reason: string, params: Record<string, number | boolean>) => [
    { path: "", reason, params },
  ];

  it("un entero sobre el rango seguro dice el máximo del campo", () => {
    expect(translate(z.int().min(1).max(100), 2 ** 53)).toEqual(
      bound("too_large", { maximum: 100, inclusive: true }),
    );
  });

  it("un entero bajo el rango seguro dice el mínimo del campo", () => {
    expect(translate(z.int().min(1).max(100), -(2 ** 53))).toEqual(
      bound("too_small", { minimum: 1, inclusive: true }),
    );
  });

  it("sin tope propio, dice el del rango seguro", () => {
    expect(translate(z.int(), 2 ** 53)).toEqual(
      bound("too_large", { maximum: Number.MAX_SAFE_INTEGER, inclusive: true }),
    );
  });

  it("el orden en que llegan no cambia cuál queda", () => {
    expect(translate(z.number().max(5).max(10), 11)).toEqual(
      bound("too_large", { maximum: 5, inclusive: true }),
    );
    expect(translate(z.number().max(10).max(5), 11)).toEqual(
      bound("too_large", { maximum: 5, inclusive: true }),
    );
    expect(translate(z.number().min(5).min(10), 1)).toEqual(
      bound("too_small", { minimum: 10, inclusive: true }),
    );
  });

  it("con el mismo número, el exclusivo aprieta más, llegue antes o después", () => {
    const exclusive = bound("too_large", { maximum: 5, inclusive: false });
    expect(translate(z.number().lte(5).lt(5), 6)).toEqual(exclusive);
    expect(translate(z.number().lt(5).lte(5), 6)).toEqual(exclusive);
  });

  it("dos campos distintos conservan cada uno su problema", () => {
    const schema = z.strictObject({ a: z.int().max(1), b: z.int().max(2) });
    expect(translate(schema, { a: 9, b: 9 }).map((p) => [p.path, p.params.maximum])).toEqual([
      ["/a", 1],
      ["/b", 2],
    ]);
  });

  it("en una página, un entero fuera del rango seguro da una sola razón, de número", () => {
    const fixture = JSON.parse(
      readFileSync(new URL("../fixtures/page/v1-five-widgets.json", import.meta.url), "utf8"),
    );
    fixture.widgets[0].layout.phone.h = 2 ** 53;
    const result = validatePage(fixture);
    expect(result.ok ? [] : result.problems).toEqual([
      {
        path: "/widgets/0/layout/phone/h",
        reason: "too_large",
        params: { maximum: 100, inclusive: true },
      },
    ]);
  });
});

describe("formato de la ruta", () => {
  it("es un JSON Pointer: ~ y / se escapan", () => {
    expect(jsonPointer(["variables", "a/b~c", 0])).toBe("/variables/a~1b~0c/0");
    expect(jsonPointer([])).toBe("");
  });
});

describe("finishProblems", () => {
  const p = (path: string): DocumentProblem => ({ path, reason: "required", params: {} });

  it("quita los repetidos sin gastar el tope", () => {
    expect(finishProblems([p("/a"), p("/a"), p("/b")])).toEqual([p("/a"), p("/b")]);
  });

  it("al pasar el tope, el último problema lo dice", () => {
    const many = Array.from({ length: MAX_DOCUMENT_PROBLEMS + 5 }, (_, i) => p(`/x/${i}`));
    const out = finishProblems(many);
    expect(out).toHaveLength(MAX_DOCUMENT_PROBLEMS + 1);
    expect(out.at(-1)?.reason).toBe("too_many_problems");
  });

  it("con justo el tope, no avisa", () => {
    const exact = Array.from({ length: MAX_DOCUMENT_PROBLEMS }, (_, i) => p(`/x/${i}`));
    expect(finishProblems(exact).map((x) => x.reason)).not.toContain("too_many_problems");
  });
});
