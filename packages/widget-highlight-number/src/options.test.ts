import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, MAX_TEXT_LENGTH, readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones del número destacado", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { text: "Pedidos entregados a tiempo.\nMeta del mes: 95 %." },
      { text: "x".repeat(MAX_TEXT_LENGTH), align: "center" },
      { abbreviate: "always", format: "currency", decimals: 2 },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = {
      text: "x".repeat(MAX_TEXT_LENGTH + 1),
      format: "bytes",
      decimals: -1,
      abbreviate: "yes",
      align: "right",
    };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ text: 42 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});
