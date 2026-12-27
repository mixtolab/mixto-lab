/**
 * Las variables en la dirección web (ADR 0178): lo que se escribe se lee igual, lo que no calza
 * vuelve al valor por defecto y la precedencia es dirección, preferencia, valor por defecto.
 */
import {
  DATE_PRESETS,
  GRANULARITIES,
  type Page,
  type PageVariableValue,
  RANGE_PRESETS,
  SHIFT_UNITS,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import { queryFrom, resolveVariables } from "./variables-resolve";
import { VARIABLE_QUERY_MAX_CHARS, variableSearch } from "./variables-url";

const DECLARED: Page["variables"] = {
  rango: { type: "date_range", default: null },
  fecha: { type: "date", default: null },
  texto: { type: "text", default: "inicial" },
  numero: { type: "number", default: 0 },
  activo: { type: "boolean", default: true },
  region: { type: "choice", default: "Norte", remember: true },
  marcas: { type: "list", itemType: "text", default: ["Alfa"] },
  codigos: { type: "list", itemType: "number", default: null },
  comparar: { type: "comparison", default: null },
  grano: { type: "granularity", default: "week" },
  metrica: {
    type: "field",
    choices: [{ field: "venta" }, { field: "clientes" }],
    default: "venta",
  },
};

/** La página de prueba: sus variables y un widget que compara con una regla con nombre. */
const PAGE = {
  variables: DECLARED,
  widgets: [
    { data: { compare: { against: { kind: "rule", name: "semana_comparable" } } } },
  ] as unknown as Page["widgets"],
};

const defaults = resolveVariables(PAGE).values;

/** La dirección que escribe el visor para estos valores. */
function addressOf(values: Readonly<Record<string, PageVariableValue>>): URLSearchParams {
  const { search, omitted } = variableSearch(
    Object.keys(DECLARED).map((name) => ({
      name,
      value: values[name] ?? null,
      default: defaults[name] ?? null,
    })),
  );
  expect(omitted).toEqual([]);
  return new URLSearchParams(search);
}

const relative = (preset: string, days: number | null, previous: boolean) =>
  ({ kind: "relative", preset, days, previous }) as PageVariableValue;

const ROUND_TRIPS: readonly [string, PageVariableValue][] = [
  ["rango", null],
  ["rango", { kind: "fixed", from: "2026-01-01", to: "2026-03-31" }],
  ...RANGE_PRESETS.flatMap((preset) =>
    [false, true].map((previous): [string, PageVariableValue] => [
      "rango",
      relative(preset, preset === "last_days" ? 30 : null, previous),
    ]),
  ),
  ["fecha", { kind: "fixed", value: "2026-03-31" }],
  ...DATE_PRESETS.map((preset): [string, PageVariableValue] => [
    "fecha",
    { kind: "relative", preset },
  ]),
  ["texto", null],
  ["texto", ""],
  ["texto", "null"],
  ["texto", " a&b=c#d%20+e?/ ñ 🙂\nsegunda línea "],
  ["numero", -12.5],
  ["numero", 1e-7],
  ["numero", 1e15],
  ["activo", false],
  ["region", null],
  ["region", "Sur, y más"],
  ["marcas", null],
  ["marcas", []],
  ["marcas", ["b", "a", "b", ""].filter((m) => m !== "")],
  ["codigos", [3, -1, 2.5]],
  ["comparar", { kind: "previous_period" }],
  ["comparar", { kind: "previous_year" }],
  ["comparar", { kind: "rule", name: "semana_comparable" }],
  ...SHIFT_UNITS.map((unit): [string, PageVariableValue] => [
    "comparar",
    { kind: "shift", amount: 4, unit },
  ]),
  ...GRANULARITIES.map((g): [string, PageVariableValue] => ["grano", g]),
  ["metrica", "clientes"],
];

describe("lo que el visor escribe en la dirección se lee igual", () => {
  it.each(ROUND_TRIPS)("%s = %j", (name, value) => {
    const values = { ...defaults, [name]: value };
    const read = resolveVariables(PAGE, { query: addressOf(values) });
    expect(read).toEqual({ values, rejected: [], unknown: false });
  });

  it("nombra todas las variables, también las que están en su valor por defecto", () => {
    const address = addressOf(defaults);
    for (const name of Object.keys(DECLARED)) {
      const named = address.has(`v.${name}`) || address.getAll("vn").includes(name);
      expect(named, name).toBe(true);
    }
  });

  it("una dirección completa se ve igual, tenga quien la abre la preferencia que tenga", () => {
    const query = addressOf(defaults);
    const read = resolveVariables(PAGE, { query, preference: { region: "Sur" } });
    expect(read.values).toEqual(defaults);
  });

  it("conserva los parámetros que no son de variables y reemplaza los que sí", () => {
    const { search } = variableSearch(
      [{ name: "region", value: "Sur", default: "Norte" }],
      "?origen=correo&v.region=Este&v.vieja=1&vn=region&vd=otra&ve=x",
    );
    expect(search).toBe("?origen=correo&v.region=Sur");
  });

  it("lee los parámetros como los entrega el servidor, con una lista en su orden", () => {
    const query = queryFrom({ "v.marcas": ["b", "a"], "v.region": "Sur", nada: undefined });
    const { values } = resolveVariables(PAGE, { query });
    expect(values).toMatchObject({ marcas: ["b", "a"], region: "Sur" });
  });
});

const INVALID: readonly [string, string][] = [
  ["rango", "v.rango=2026-03-31..2026-01-01"],
  ["rango", "v.rango=2026-02-30..2026-03-01"],
  ["rango", "v.rango=2026-01-01..2026-01-02..2026-01-03"],
  ["rango", "v.rango=this_month.3"],
  ["rango", "v.rango=last_days"],
  ["rango", "v.rango=last_days.0"],
  ["rango", "v.rango=last_days.3.antes"],
  ["rango", "v.rango=siempre"],
  ["fecha", "v.fecha=31-03-2026"],
  ["texto", "v.texto=%00"],
  ["texto", `v.texto=${"a".repeat(1001)}`],
  ["texto", "v.texto=a&v.texto=b"],
  ["texto", "v.texto=a&vn=texto"],
  ["texto", "ve=texto"],
  ["numero", "v.numero="],
  ["numero", "v.numero=doce"],
  ["numero", "v.numero=NaN"],
  ["numero", "v.numero=Infinity"],
  ["numero", "v.numero=1e400"],
  ["numero", "v.numero=0x10"],
  ["numero", "v.numero=%201"],
  ["activo", "v.activo=1"],
  ["region", "v.region="],
  ["marcas", "v.marcas="],
  ["marcas", Array.from({ length: 101 }, () => "v.marcas=a").join("&")],
  ["codigos", "v.codigos=1&v.codigos=dos"],
  ["comparar", "v.comparar=shift.4"],
  ["comparar", "v.comparar=shift.04.week"],
  ["comparar", "v.comparar=previous_year.2"],
  ["comparar", "v.comparar=rule.Mala%20Regla"],
  // Bien escrita, pero la página no la nombra: la dirección no suma reglas.
  ["comparar", "v.comparar=rule.otra_regla"],
  ["grano", "v.grano=decade"],
  ["metrica", "v.metrica=costo"],
  ["metrica", "vn=metrica"],
  ["region", "v.region=Sur&vd=region"],
];

describe("una variable que llega por la dirección es una entrada de afuera", () => {
  it.each(INVALID)("%s: «%s» vuelve al valor por defecto y se anota", (name, search) => {
    const read = resolveVariables(PAGE, {
      query: new URLSearchParams(search),
      // También con una preferencia: un enlace malo muestra los valores de la página.
      preference: { region: "Oeste" },
    });
    expect(read.rejected).toEqual([name]);
    expect(read.values[name]).toEqual(defaults[name]);
  });

  it("varias malas a la vez no impiden leer las buenas", () => {
    const read = resolveVariables(PAGE, {
      query: new URLSearchParams("v.numero=x&v.region=Sur&v.activo=quizás"),
    });
    expect(read.rejected).toEqual(["numero", "activo"]);
    expect(read.values.region).toBe("Sur");
  });

  it.each(["v.otra=1", "vn=otra", "ve=otra", "vd=otra", "v.constructor=1", "v.__proto__=1"])(
    "«%s» nombra algo que la página no declara: no entra y se anota",
    (search) => {
      const read = resolveVariables(PAGE, { query: new URLSearchParams(search) });
      expect(read).toEqual({ values: defaults, rejected: [], unknown: true });
    },
  );

  it("un parámetro que no es de variables no se anota", () => {
    const read = resolveVariables(PAGE, { query: new URLSearchParams("origen=correo") });
    expect(read).toEqual({ values: defaults, rejected: [], unknown: false });
  });
});

describe("la precedencia: dirección, preferencia, valor por defecto", () => {
  const preference = { region: "Sur", texto: "recordado" };

  it("sin la dirección vale la preferencia, solo en las variables que se recuerdan", () => {
    const { values } = resolveVariables(PAGE, { preference });
    expect(values.region).toBe("Sur");
    // `texto` no tiene `remember`: lo guardado no vale.
    expect(values.texto).toBe("inicial");
  });

  it("la dirección gana a la preferencia, también para decir «nada»", () => {
    for (const [search, expected] of [
      ["v.region=Este", "Este"],
      ["vn=region", null],
      ["vd=region", "Norte"],
    ] as const) {
      const query = new URLSearchParams(search);
      expect(resolveVariables(PAGE, { query, preference }).values.region).toBe(expected);
    }
  });

  it("«nada elegido» recordado también se respeta", () => {
    expect(resolveVariables(PAGE, { preference: { region: null } }).values.region).toBe(null);
  });

  it("una preferencia que ya no calza con su variable se ignora sin aviso", () => {
    const read = resolveVariables(PAGE, { preference: { region: 7 } });
    expect(read).toEqual({ values: defaults, rejected: [], unknown: false });
  });
});

describe("lo que no cabe en la dirección", () => {
  const long = (letter: string) => Array.from({ length: 80 }, () => letter.repeat(150));

  it("un valor por defecto largo viaja como «el de la página» y se lee igual", () => {
    const declared: Page["variables"] = {
      marcas: { type: "list", itemType: "text", default: long("a") },
    };
    const value = long("a");
    const { search, omitted } = variableSearch([{ name: "marcas", value, default: value }]);
    expect({ search, omitted }).toEqual({ search: "?vd=marcas", omitted: [] });
    const read = resolveVariables(
      { variables: declared, widgets: [] },
      {
        query: new URLSearchParams(search),
        preference: { marcas: ["otra"] },
      },
    );
    expect(read.values.marcas).toEqual(value);
  });

  it("uno elegido que no cabe queda fuera y se dice; los demás viajan", () => {
    const { search, omitted } = variableSearch([
      { name: "region", value: "Sur", default: "Norte" },
      { name: "marcas", value: long("b"), default: null },
    ]);
    expect({ search, omitted }).toEqual({ search: "?v.region=Sur", omitted: ["marcas"] });
  });

  it("la dirección no pasa del tope, con cualquier cantidad de valores largos", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      name: `t${i}`,
      value: "ñ".repeat(i * 20),
      default: null,
    }));
    const { search, omitted } = variableSearch(many);
    expect(search.length).toBeLessThanOrEqual(VARIABLE_QUERY_MAX_CHARS + 1);
    expect(omitted.length).toBeGreaterThan(0);
    const kept = new URLSearchParams(search);
    expect([...new Set(kept.keys())].length + omitted.length).toBe(50);
  });
});
