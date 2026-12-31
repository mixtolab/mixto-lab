/**
 * The data access contract (ADR 0032), without database or source: the attributes, the decision,
 * the key for the cache and full access. The people, regions and columns are made up.
 */
import { describe, expect, it } from "vitest";
import {
  type AccessSubject,
  type AttributeGrant,
  accessKey,
  canonicalNumber,
  checkDataAccessPolicy,
  type DataAccessPolicy,
  decideAccess,
  hasFullAccess,
  isUserAttributeKey,
  mergeGrants,
  normalizeAttributeValue,
  type RowPolicy,
  rowFilterTest,
} from "./data-access";

const values = (...list: string[]): AttributeGrant => ({ all: false, values: list });
const ALL: AttributeGrant = { all: true };

function subject(
  grants: Record<string, AttributeGrant> = {},
  seesSensitive = false,
): AccessSubject {
  return { grants: new Map(Object.entries(grants)), seesSensitive };
}

const byRegion: RowPolicy = {
  column: "region",
  attribute: "region",
  attributeType: "text",
  operator: "in",
};
const byBranch: RowPolicy = {
  column: "sucursal",
  attribute: "sucursales",
  attributeType: "number",
  operator: "in",
};

const policy = (over: Partial<DataAccessPolicy> = {}): DataAccessPolicy => ({
  rows: [],
  columns: [],
  ...over,
});

describe("atributos de usuario", () => {
  it("la clave es un nombre llano en minúsculas", () => {
    for (const key of ["region", "sucursales_2", "a", "x".repeat(40)]) {
      expect(isUserAttributeKey(key)).toBe(true);
    }
    for (const key of ["", "Region", "1a", "con espacio", "a-b", "_a", "x".repeat(41), 5, null]) {
      expect(isUserAttributeKey(key)).toBe(false);
    }
  });

  it("un número tiene una sola forma", () => {
    expect(
      ["12", "12.0", "012.00", "12.50", "-0", "-0.0", "0.5", "-7.10"].map(canonicalNumber),
    ).toEqual(["12", "12", "12", "12.5", "0", "0", "0.5", "-7.1"]);
    for (const text of ["", "+1", "1e3", ".5", "5.", "1,5", " 1", "NaN", "0x10", "9".repeat(61)]) {
      expect(canonicalNumber(text)).toBeNull();
    }
  });

  it("un valor se guarda en la forma de su tipo, o no se guarda", () => {
    expect(normalizeAttributeValue("text", "Norte ")).toBe("Norte ");
    expect(normalizeAttributeValue("text", "")).toBeNull();
    expect(normalizeAttributeValue("text", "x".repeat(201))).toBeNull();
    expect(normalizeAttributeValue("text", "con\u0000nulo")).toBeNull();
    expect(normalizeAttributeValue("text", "salto\nde línea")).toBeNull();
    expect(normalizeAttributeValue("text", "roto\ud800")).toBeNull();
    expect(normalizeAttributeValue("text", 12)).toBeNull();
    expect(normalizeAttributeValue("number", "007")).toBe("7");
    expect(normalizeAttributeValue("number", 12)).toBe("12");
    expect(normalizeAttributeValue("number", 1.5)).toBeNull();
    expect(normalizeAttributeValue("number", "doce")).toBeNull();
    expect(normalizeAttributeValue("number", true)).toBeNull();
  });

  it("lo de una persona y lo de sus grupos se junta; el comodín gana", () => {
    expect(mergeGrants([])).toEqual(values());
    expect(mergeGrants([values("sur", "norte"), values("norte", "centro")])).toEqual(
      values("centro", "norte", "sur"),
    );
    expect(mergeGrants([values("sur"), ALL, values("norte")])).toEqual(ALL);
  });
});

describe("revisar una política antes de guardarla", () => {
  it("una política vacía o bien armada no tiene problemas", () => {
    expect(checkDataAccessPolicy(policy())).toEqual([]);
    expect(
      checkDataAccessPolicy(
        policy({
          rows: [byRegion, byBranch],
          columns: [
            { column: "sueldo", class: "sensitive" },
            { column: "costo", class: "hidden" },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("nombra cada problema con su lugar", () => {
    const problems = checkDataAccessPolicy({
      rows: [
        byRegion,
        byRegion,
        { ...byRegion, column: "" },
        { ...byRegion, column: "otra", attribute: "No Vale" },
        { ...byRegion, column: "mas", operator: "like" as never },
        { ...byRegion, column: "tipo", attributeType: "date" as never },
      ],
      columns: [
        { column: "sueldo", class: "sensitive" },
        { column: "sueldo", class: "hidden" },
        { column: "x".repeat(301), class: "hidden" },
        { column: "nota", class: "normal" as never },
      ],
    });
    expect(problems.map((p) => `${p.path}:${p.problem}`)).toEqual([
      "rows[1]:duplicate",
      "rows[2].column:invalid",
      "rows[3].attribute:invalid",
      "rows[4].operator:invalid",
      "rows[5].attributeType:invalid",
      "columns[1].column:duplicate",
      "columns[2].column:invalid",
      "columns[3].class:invalid",
    ]);
  });

  it("los topes", () => {
    const many = Array.from({ length: 21 }, (_, n) => ({ ...byRegion, column: `c${n}` }));
    expect(checkDataAccessPolicy(policy({ rows: many }))).toEqual([
      { path: "rows", problem: "too_many" },
    ]);
  });
});

describe("la decisión", () => {
  it("sin política no hay decisión: el dataset se comporta como antes", () => {
    expect(decideAccess(policy(), subject())).toBeNull();
    expect(decideAccess(policy(), subject({ region: ALL }, true))).toBeNull();
  });

  it("cerrado por defecto: sin valor en el atributo, ninguna fila", () => {
    const rule = policy({ rows: [byRegion] });
    expect(decideAccess(rule, subject())?.rows).toEqual({ kind: "none" });
    expect(decideAccess(rule, subject({ region: values() }))?.rows).toEqual({ kind: "none" });
    // Having another attribute does not serve.
    expect(decideAccess(rule, subject({ sucursales: ALL }))?.rows).toEqual({ kind: "none" });
  });

  it("con valores, solo las filas de esos valores; con el comodín, todas", () => {
    const rule = policy({ rows: [byRegion] });
    expect(decideAccess(rule, subject({ region: values("sur", "norte", "sur") }))?.rows).toEqual({
      kind: "filtered",
      filters: [{ column: "region", type: "text", values: ["norte", "sur"] }],
    });
    expect(decideAccess(rule, subject({ region: ALL }))?.rows).toEqual({ kind: "all" });
  });

  it("varias políticas se suman: la fila tiene que cumplirlas todas", () => {
    const both = policy({ rows: [byBranch, byRegion] });
    expect(
      decideAccess(both, subject({ region: values("norte"), sucursales: values("3", "12.0") }))
        ?.rows,
    ).toEqual({
      kind: "filtered",
      filters: [
        { column: "region", type: "text", values: ["norte"] },
        { column: "sucursal", type: "number", values: ["12", "3"] },
      ],
    });
    // The wildcard on one leaves the other.
    expect(decideAccess(both, subject({ region: ALL, sucursales: values("3") }))?.rows).toEqual({
      kind: "filtered",
      filters: [{ column: "sucursal", type: "number", values: ["3"] }],
    });
    // One is missing: no row, even if the other has the wildcard.
    expect(decideAccess(both, subject({ region: ALL }))?.rows).toEqual({ kind: "none" });
  });

  it("un valor que no es de su tipo no cuenta", () => {
    const rule = policy({ rows: [byBranch] });
    expect(decideAccess(rule, subject({ sucursales: values("doce") }))?.rows).toEqual({
      kind: "none",
    });
  });

  it("la sensible se vacía a quien no tiene el permiso; la oculta no llega a nadie", () => {
    const classes = policy({
      columns: [
        { column: "sueldo", class: "sensitive" },
        { column: "costo", class: "hidden" },
      ],
    });
    expect(decideAccess(classes, subject())).toEqual({
      rows: { kind: "all" },
      masked: ["sueldo"],
      hidden: ["costo"],
      required: ["costo", "sueldo"],
      compared: [],
    });
    expect(decideAccess(classes, subject({}, true))).toEqual({
      rows: { kind: "all" },
      masked: [],
      hidden: ["costo"],
      required: ["costo", "sueldo"],
      compared: [],
    });
  });

  it("lo que el resultado tiene que traer no depende de quién pide", () => {
    const rule = policy({
      rows: [byRegion, byBranch],
      columns: [{ column: "sueldo", class: "sensitive" }],
    });
    const forEveryone = {
      required: ["region", "sucursal", "sueldo"],
      compared: [
        { column: "region", type: "text" },
        { column: "sucursal", type: "number" },
      ],
    };
    // Whoever has the wildcard and the permission receives no filter, but the policy still demands
    // its columns and their types.
    expect(decideAccess(rule, subject({ region: ALL, sucursales: ALL }, true))).toEqual({
      rows: { kind: "all" },
      masked: [],
      hidden: [],
      ...forEveryone,
    });
    expect(decideAccess(rule, subject())).toMatchObject({ rows: { kind: "none" }, ...forEveryone });
  });
});

describe("a column named by its place (ADR 0349)", () => {
  const anyone = { grants: new Map(), seesSensitive: true };
  const marked = (column: string, confirmedAmong?: readonly string[] | null) =>
    decideAccess(
      {
        rows: [],
        columns: [
          { column, class: "hidden", ...(confirmedAmong === undefined ? {} : { confirmedAmong }) },
        ],
      },
      anyone,
    );

  it("goes in the decision with the result it was confirmed for, and without one if nobody did", () => {
    expect(marked("column_2", ["id", "column_2"])?.positional).toEqual([
      { column: "column_2", among: ["id", "column_2"] },
    ]);
    for (const nobody of [null, undefined]) {
      expect(marked("column_2", nobody)?.positional).toEqual([{ column: "column_2", among: null }]);
    }
  });

  it("a name of its own has nothing to confirm, and its cache key stays as it was", () => {
    for (const name of ["region", "column_0", "column_", "column_2b", "my_column_2"]) {
      const decision = marked(name);
      expect(decision).not.toHaveProperty("positional");
      expect(accessKey(decision)).not.toHaveProperty("positional");
    }
  });

  it("two rules on the same place are confirmed only if both are, in any order", () => {
    const among = ["column_1"];
    const row = { attribute: "region", attributeType: "text", operator: "in" } as const;
    for (const [first, second] of [
      [among, null],
      [null, among],
    ]) {
      const decision = decideAccess(
        {
          rows: [{ ...row, column: "column_1", confirmedAmong: first ?? null }],
          columns: [{ column: "column_1", class: "hidden", confirmedAmong: second ?? null }],
        },
        anyone,
      );
      expect(decision?.positional).toEqual([{ column: "column_1", among: null }]);
    }
  });

  it("a stored result stops being served when it is no longer confirmed", () => {
    const before = JSON.stringify(accessKey(marked("column_1", ["column_1"])));
    expect(JSON.stringify(accessKey(marked("column_1", null)))).not.toBe(before);
    expect(JSON.stringify(accessKey(marked("column_1", ["column_1", "id"])))).not.toBe(before);
  });
});

describe("comparar un valor del resultado con un filtro", () => {
  it("un texto se compara exacto", () => {
    const test = rowFilterTest({ column: "region", type: "text", values: ["norte", "Sur "] });
    expect(["norte", "Sur "].map(test)).toEqual([true, true]);
    for (const value of ["Norte", "sur", "norte ", "", null, undefined, 5, true, ["norte"]]) {
      expect(test(value)).toBe(false);
    }
  });

  it("un número se compara por su valor, venga como número o como texto", () => {
    const test = rowFilterTest({ column: "sucursal", type: "number", values: ["12", "3.5"] });
    expect([12, "12", "12.00", "3.50"].map(test)).toEqual([true, true, true, true]);
    for (const value of [13, "1.2e1", "doce", 3.5, null, undefined, true, Number.NaN]) {
      expect(test(value)).toBe(false);
    }
  });
});

describe("la llave para la caché", () => {
  const rule = policy({
    rows: [byRegion, byBranch],
    columns: [
      { column: "sueldo", class: "sensitive" },
      { column: "costo", class: "hidden" },
    ],
  });
  const keyOf = (who: AccessSubject, what = rule) =>
    JSON.stringify(accessKey(decideAccess(what, who)));

  it("sin política no hay llave, y es distinta de cualquier decisión", () => {
    expect(accessKey(null)).toBeNull();
    expect(accessKey(decideAccess(policy(), subject()))).toBeNull();
    expect(keyOf(subject({ region: ALL, sucursales: ALL }, true))).not.toBe("null");
  });

  it("el mismo alcance da la misma llave, sin importar el orden ni las repeticiones", () => {
    const ana = subject({ region: values("norte", "sur"), sucursales: values("3", "12") });
    const beto = subject({ sucursales: values("12.0", "3", "3"), region: values("sur", "norte") });
    expect(keyOf(ana)).toBe(keyOf(beto));
    const reordered = policy({ rows: [byBranch, byRegion], columns: [...rule.columns].reverse() });
    expect(keyOf(ana, reordered)).toBe(keyOf(ana));
  });

  it("otro alcance da otra llave", () => {
    const base = subject({ region: values("norte"), sucursales: values("3") });
    const keys = [
      base,
      subject({ region: values("sur"), sucursales: values("3") }),
      subject({ region: values("norte", "sur"), sucursales: values("3") }),
      subject({ region: values("norte"), sucursales: values("4") }),
      subject({ region: values("norte"), sucursales: values("3") }, true),
      subject({ region: values("norte") }),
      subject(),
    ].map((who) => keyOf(who));
    // The last two receive no rows: they share the key between them, and with nobody else.
    expect(keys[5]).toBe(keys[6]);
    expect(new Set(keys).size).toBe(6);
  });

  it("el comodín no es lo mismo que la lista completa", () => {
    const wildcard = subject({ region: ALL, sucursales: ALL });
    const everything = subject({ region: values("norte", "sur"), sucursales: ALL });
    expect(keyOf(wildcard)).not.toBe(keyOf(everything));
  });

  it("no lleva el nombre de la persona ni el del atributo: es por alcance", () => {
    const renamed = policy({
      rows: [{ ...byRegion, attribute: "zona" }, byBranch],
      columns: rule.columns,
    });
    const ana = subject({ region: values("norte"), sucursales: values("3") });
    const caro = subject({ zona: values("norte"), sucursales: values("3") });
    expect(keyOf(caro, renamed)).toBe(keyOf(ana));
  });

  it("cambia cuando la política pasa a exigir otra columna u otro tipo, también para quien lo ve todo", () => {
    // With the wildcard on everything and the permission, the decision delivers the same before and
    // after the change. But if the result does not bring the new column, the real query delivers
    // nothing: a result saved with the old key cannot keep serving.
    const everything = subject({ region: ALL, sucursales: ALL, zona: ALL }, true);
    const before = keyOf(everything);
    const anotherColumn = policy({
      rows: [
        ...rule.rows,
        { column: "zona", attribute: "zona", attributeType: "text", operator: "in" },
      ],
      columns: rule.columns,
    });
    const anotherType = policy({
      rows: [{ ...byRegion, attributeType: "number" }, byBranch],
      columns: rule.columns,
    });
    const anotherClass = policy({
      rows: rule.rows,
      columns: [...rule.columns, { column: "margen", class: "sensitive" }],
    });
    const keys = [anotherColumn, anotherType, anotherClass].map((what) => keyOf(everything, what));
    expect(new Set([before, ...keys]).size).toBe(4);
  });
});

describe("acceso completo a una conexión", () => {
  it("una conexión sin políticas no restringe a nadie", () => {
    expect(hasFullAccess({ attributes: [], protectedColumns: false }, subject())).toBe(true);
  });

  it("pide el comodín en cada atributo que usan las políticas", () => {
    const governance = { attributes: ["region", "sucursales"], protectedColumns: false };
    expect(hasFullAccess(governance, subject({ region: ALL, sucursales: ALL }))).toBe(true);
    expect(hasFullAccess(governance, subject({ region: ALL }))).toBe(false);
    expect(hasFullAccess(governance, subject({ region: ALL, sucursales: values("1", "2") }))).toBe(
      false,
    );
    expect(hasFullAccess(governance, subject())).toBe(false);
  });

  it("con columnas protegidas pide además el permiso de ver datos sensibles", () => {
    const governance = { attributes: ["region"], protectedColumns: true };
    expect(hasFullAccess(governance, subject({ region: ALL }))).toBe(false);
    expect(hasFullAccess(governance, subject({ region: ALL }, true))).toBe(true);
    expect(hasFullAccess({ attributes: [], protectedColumns: true }, subject())).toBe(false);
  });
});
