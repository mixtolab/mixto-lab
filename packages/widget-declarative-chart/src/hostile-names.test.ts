/**
 * A text from whoever writes the specification, or from the data, that is named like a key of
 * `Object.prototype` is just another text. The cause was closed in the chart layer (ADR 0218) and
 * the drawing is tested by the layer and the walkthrough; here it is checked that this widget's
 * path (schema, reading and compilation) delivers it as is and touches nothing global.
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
    // With a written name, and without it: there the layer takes the column's.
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
