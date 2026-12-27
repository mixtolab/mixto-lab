/**
 * Un texto de quien escribe la especificación, o de los datos, que se llama como una clave de
 * `Object.prototype` es un texto más. La causa se cerró en la capa de gráficos (ADR 0218) y el
 * dibujo lo prueban la capa y el recorrido; aquí se comprueba que el camino de este widget
 * (esquema, lectura y compilación) lo entrega tal cual y no toca nada global.
 */
import { PAGE_NAME_PATTERN } from "@mixto/core";
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { compileSpec } from "./compile";
import { widget } from "./index";
import { readOptions } from "./options";

const HOSTILE = Object.getOwnPropertyNames(Object.prototype);
const schema = widget.versions[1]?.options;

const globals = () => {
  const inherited: string[] = [];
  for (const key in {}) inherited.push(key);
  return [inherited, Object.getOwnPropertyNames(Object.prototype), Object.keys(Object)];
};

function compiled(text: string, column: string, name: string) {
  const data: WidgetResult = {
    columns: [
      { name: "eje", type: "text", role: "dimension" },
      { name: column, type: "decimal", role: "measure" },
    ],
    rows: [
      [text, "10"],
      ["otro", "4"],
    ],
    slots: { axis: ["eje"], values: [column] },
    restRow: null,
    rowsBeforeLimit: 2,
    truncated: false,
  };
  const spec = {
    layers: [{ kind: "bar", name, stack: PAGE_NAME_PATTERN.test(text) ? text : "pila" }],
    references: [{ kind: "value", label: text, value: 5 }],
    valueBands: [{ label: text, from: 1, to: 2 }],
    periodBands: [{ label: text, from: text, to: "otro" }],
    annotations: [{ label: text, at: text, series: 0 }],
  };
  return compileSpec(data, readOptions(schema?.parse(spec)), spec);
}

describe("declarative-chart: textos que se llaman como claves de Object.prototype", () => {
  it.each(HOSTILE)("%s, como nombre, pila, marca, columna y categoría", (text) => {
    const before = globals();
    // Con nombre escrito, y sin él: ahí la capa toma el de la columna.
    for (const [column, name] of [
      ["venta", text],
      [text, ""],
    ] as const) {
      const out = compiled(text, column, name);
      expect(out.ok).toBe(true);
      if (!out.ok) continue;
      expect(out.option.series.map((one) => one.name)).toEqual([text]);
    }
    expect(globals()).toEqual(before);
  });
});
