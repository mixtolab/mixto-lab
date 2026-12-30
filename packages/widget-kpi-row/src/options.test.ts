import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_INDICATOR, DEFAULT_OPTIONS, MAX_INDICATORS, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;

describe("las opciones de la fila", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { abbreviate: "never", showChange: false, dividers: false },
      { indicators: [{}] },
      {
        look: "strip",
        indicators: [{ icon: "target", gap: 1, gapDecimals: 0 }],
        members: { label: "Stores on goal", icon: "store" },
        steps: { label: "Weeks on goal" },
      },
      {
        indicators: [{ label: "Venta neta" }, { goodWhen: "down", format: "percent", decimals: 1 }],
      },
      {
        indicators: Array.from({ length: MAX_INDICATORS }, (_, i) => ({ label: `Indicador ${i}` })),
      },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ indicators: [{}] }).indicators).toEqual([DEFAULT_INDICATOR]);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(
      readOptions({ abbreviate: "yes", showChange: 1, dividers: "no", indicators: "a" }),
    ).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(
      readOptions({
        indicators: [{ label: 7, goodWhen: "sideways", format: "bytes", decimals: 99 }],
      }).indicators,
    ).toEqual([DEFAULT_INDICATOR]);
    expect(readOptions({ look: "tiny", members: "x", steps: 3 })).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ indicators: [{ icon: "rocket", gap: -1 }] }).indicators).toEqual([
      DEFAULT_INDICATOR,
    ]);
    expect(schema?.safeParse({ indicators: [{ gap: MAX_INDICATORS }] }).success).toBe(false);
    expect(schema?.safeParse({ abbreviate: "yes" }).success).toBe(false);
    expect(schema?.safeParse({ indicators: [{ goodWhen: "sideways" }] }).success).toBe(false);
    expect(schema?.safeParse({ indicators: [{ color: "#ff0000" }] }).success).toBe(false);
    expect(schema?.safeParse({ indicators: [{ label: "x".repeat(61) }] }).success).toBe(false);
  });

  it("más ajustes que el tope de indicadores: el esquema los rechaza y la lectura deja los primeros", () => {
    const over = { indicators: Array.from({ length: MAX_INDICATORS + 1 }, () => ({})) };
    expect(schema?.safeParse(over).success).toBe(false);
    expect(readOptions(over).indicators).toHaveLength(MAX_INDICATORS);
  });
});
