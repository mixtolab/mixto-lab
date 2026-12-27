/**
 * La puerta del agente (ADR 0210): cada forma peligrosa o inválida de una especificación se rechaza
 * al guardar, con su ruta y su razón. Se prueba contra el esquema que arma el registro desde la
 * copia congelada, que es el que valida la página, y con la traducción de problemas del documento.
 */
import { problemsFromZod } from "@mixto/core";
import { createWidgetRegistry } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { widget } from "./index";

const registry = createWidgetRegistry();
registry.register(widget, "catalog");

const BASE = { layers: [{ kind: "bar" }] };

function problems(options: unknown) {
  const parsed = registry.parseOptions("declarative-chart", 1, options);
  if (!parsed) throw new Error("no schema");
  if (parsed.success) return [];
  return problemsFromZod(parsed.error.issues, options, []).map(({ path, reason }) => ({
    path,
    reason,
  }));
}

describe("la especificación que se acepta", () => {
  it("la mínima: una capa por columna del eje principal", () => {
    expect(problems(BASE)).toEqual([]);
  });

  it("pilas, nombres, formas y marcas", () => {
    expect(
      problems({
        layers: [
          { kind: "bar", name: "Venta", stack: "total" },
          { kind: "bar", stack: "total" },
          { kind: "area", stack: "otra" },
        ],
        format: "currency",
        decimals: 0,
        abbreviate: "always",
        references: [{ label: "Meta", kind: "value", value: 10 }],
        valueBands: [{ label: "Sano", from: 1, to: 2 }],
        periodBands: [{ label: "Feria", from: "a", to: "b" }],
        annotations: [{ label: "Pico", at: "a", series: 3 }],
      }),
    ).toEqual([]);
  });

  it("un nombre es texto: lo que parece marcado o plantilla se guarda tal cual", () => {
    expect(
      problems({ layers: [{ kind: "line", name: "<img src=x onerror=alert(1)> {a}" }] }),
    ).toEqual([]);
  });
});

/** Cada forma peligrosa, con la ruta y la razón que tiene que dar. */
const DANGEROUS: ReadonlyArray<readonly [string, unknown, string, string]> = [
  ["un formateador", { ...BASE, formatter: "{b}: {c}" }, "/formatter", "unknown_key"],
  [
    "un formateador en una capa",
    { layers: [{ kind: "bar", formatter: "{c}" }] },
    "/layers/0/formatter",
    "unknown_key",
  ],
  [
    "una función en lugar de un texto",
    { layers: [{ kind: "bar", name: () => "x" }] },
    "/layers/0/name",
    "wrong_type",
  ],
  [
    "una función en lugar de la especificación",
    { layers: [() => ({ kind: "bar" })] },
    "/layers/0",
    "wrong_type",
  ],
  [
    "texto con formato (rich)",
    { layers: [{ kind: "bar", label: { rich: { a: { color: "red" } } } }] },
    "/layers/0/label",
    "unknown_key",
  ],
  ["un color", { ...BASE, color: ["#ff0000"] }, "/color", "unknown_key"],
  [
    "un estilo en una capa",
    { layers: [{ kind: "bar", itemStyle: { color: "#000" } }] },
    "/layers/0/itemStyle",
    "unknown_key",
  ],
  ["una letra", { ...BASE, textStyle: { fontFamily: "x" } }, "/textStyle", "unknown_key"],
  [
    "una figura de imagen de fuera",
    { layers: [{ kind: "line", symbol: "image://https://ejemplo.invalid/a.png" }] },
    "/layers/0/symbol",
    "unknown_key",
  ],
  [
    "un enlace que abre una ventana",
    { layers: [{ kind: "bar", link: "javascript:alert(1)", target: "self" }] },
    "/layers/0/link",
    "unknown_key",
  ],
  ["el clic que sigue un enlace", { ...BASE, nodeClick: "link" }, "/nodeClick", "unknown_key"],
  [
    "una opción entera de la librería",
    { ...BASE, series: [{ type: "treemap", data: [{ link: "https://ejemplo.invalid" }] }] },
    "/series",
    "unknown_key",
  ],
  ["otra forma de entregar opciones", { ...BASE, baseOption: {} }, "/baseOption", "unknown_key"],
  [
    "datos escritos en la especificación",
    { ...BASE, dataset: { source: [] } },
    "/dataset",
    "unknown_key",
  ],
  [
    "una forma de la capa escrita a mano",
    { ...BASE, valueFormat: { kind: "number", decimals: 2, compact: false } },
    "/valueFormat",
    "unknown_key",
  ],
  ["un aviso propio", { ...BASE, tooltip: { renderMode: "html" } }, "/tooltip", "unknown_key"],
  [
    "una clase de capa que no existe",
    { layers: [{ kind: "pie" }] },
    "/layers/0/kind",
    "not_allowed",
  ],
  [
    "una pila en una línea",
    { layers: [{ kind: "line", stack: "a" }] },
    "/layers/0/stack",
    "unknown_key",
  ],
  [
    "una pila con un nombre que no es de página",
    { layers: [{ kind: "bar", stack: "Pila uno" }] },
    "/layers/0/stack",
    "bad_format",
  ],
  [
    "un segundo eje de valores",
    { ...BASE, secondary: [{ kind: "line" }] },
    "/secondary",
    "unknown_key",
  ],
  ["apagar la leyenda", { ...BASE, showLegend: false }, "/showLegend", "unknown_key"],
  ["sin capas", { layers: [] }, "/layers", "too_few"],
  ["sin capas escritas", {}, "/layers", "required"],
  [
    "más capas que el tope",
    { layers: Array.from({ length: 7 }, () => ({ kind: "bar" })) },
    "/layers",
    "too_many",
  ],
  [
    "un nombre sobre el tope",
    { layers: [{ kind: "bar", name: "x".repeat(61) }] },
    "/layers/0/name",
    "too_long",
  ],
  [
    "más marcas que el tope",
    { ...BASE, references: Array.from({ length: 7 }, () => ({ kind: "average" })) },
    "/references",
    "too_many",
  ],
  [
    "un número que no es finito",
    { ...BASE, references: [{ kind: "value", value: Number.POSITIVE_INFINITY }] },
    "/references/0/value",
    "wrong_type",
  ],
  [
    "un número que no es número",
    { ...BASE, valueBands: [{ from: Number.NaN, to: 1 }] },
    "/valueBands/0/from",
    "wrong_type",
  ],
  [
    "una referencia de valor escrito sin valor",
    { ...BASE, references: [{ kind: "value" }] },
    "/references/0/value",
    "required",
  ],
  [
    "una referencia calculada con un valor que se ignoraría",
    { ...BASE, references: [{ kind: "average", value: 3 }] },
    "/references/0/value",
    "unknown_key",
  ],
  ["decimales sobre el tope", { ...BASE, decimals: 11 }, "/decimals", "too_large"],
  [
    "una clave __proto__ (de un JSON)",
    JSON.parse('{"layers":[{"kind":"bar"}],"__proto__":{"formatter":"{c}"}}'),
    "/__proto__",
    "unknown_key",
  ],
  [
    "una clave constructor",
    { ...BASE, constructor: { formatter: "{c}" } },
    "/constructor",
    "unknown_key",
  ],
];

describe("cada forma peligrosa o inválida se rechaza con su ruta y su razón", () => {
  for (const [name, options, path, reason] of DANGEROUS) {
    it(name, () => {
      expect(problems(options)).toContainEqual({ path, reason });
    });
  }
});

/**
 * La guarda de fondo: si alguien afloja el esquema (un objeto que deja pasar claves, un texto o una
 * lista sin tope, un mapa libre), esto da rojo aunque ninguna forma de arriba lo note.
 */
describe("el esquema no tiene ningún lugar abierto", () => {
  const schema = z.toJSONSchema(widget.versions[1]?.options ?? z.never(), { io: "input" });
  const found: string[] = [];
  const visit = (node: unknown, at: string) => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        visit(item, `${at}/${i}`);
      });
      return;
    }
    if (node === null || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (n.type === "object" && n.additionalProperties !== false) found.push(`${at}: open object`);
    const closed = n.enum !== undefined || n.const !== undefined;
    if (n.type === "string" && !closed && n.maxLength === undefined && n.pattern === undefined) {
      found.push(`${at}: string without limit`);
    }
    if (n.type === "array" && typeof n.maxItems !== "number")
      found.push(`${at}: list without limit`);
    if (Object.keys(n).length === 0) found.push(`${at}: anything`);
    for (const [key, inner] of Object.entries(n)) {
      if (key === "default" || key === "const" || key === "enum") continue;
      visit(inner, `${at}/${key}`);
    }
  };
  visit(schema, "");

  it("todo objeto es estricto, y todo texto y toda lista tienen tope", () => {
    expect(found).toEqual([]);
  });
});
