import type { WidgetColumn } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORM } from "./choices";
import { oneForm, shownProgress, toNumber, writers } from "./numbers";

const format = {
  environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 as const },
  reasonText: (reason: string) => `(${reason})`,
};
const write = writers(format);
/** The numbers carry hard spaces (`0,0 %`): here they are compared as plain spaces. */
const flat = (text: string) => text.replace(/\s/g, " ");
const progressOf = (value: number) => {
  const { shown, reached, text } = write.progress(value);
  return { shown, reached, text: flat(text) };
};
const amount: WidgetColumn = { name: "total", type: "decimal", role: "measure" };
const rate: WidgetColumn = {
  name: "tasa",
  type: "decimal",
  role: "measure",
  format: "percent",
  decimals: 1,
};

/**
 * Values at the edge of each rounding, in one language and another: those that separate most
 * easily.
 */
const EDGES = [
  0, 0.0004, 0.00049, 0.0005, 0.00051, -0.0004, -0.0005, 0.00045, 0.00055, 0.00125, 0.00135, 0.29,
  0.749473, 0.9995, 0.99949, 0.99996, 1, 1.014736, -0.1, 1e-12, -1e-12, 12.3456,
];

describe("los números como quedan escritos", () => {
  it("la variación que se escribe 0,0 % es cero, aunque la cuenta no lo sea", () => {
    const relative = write.change(amount, DEFAULT_FORM, "1000001", "1000000");
    expect(flat(relative.text)).toBe("0,0 %");
    expect(relative.change).toBe(0);
    const down = write.change(amount, DEFAULT_FORM, "999999", "1000000");
    expect(flat(down.text)).toBe("0,0 %");
    expect(down.change).toBe(0);
    // Between two percentages, in points.
    const points = write.change(rate, DEFAULT_FORM, "0.2440001", "0.244");
    expect(points).toEqual({ change: 0, text: "0,0", points: true });
    // What is written differently from zero keeps its sign.
    expect(write.change(amount, DEFAULT_FORM, "1000500", "1000000").change).toBeGreaterThan(0);
    expect(write.change(amount, DEFAULT_FORM, "999500", "1000000").change).toBeLessThan(0);
    expect(write.change(amount, DEFAULT_FORM, "1", "0").change).toBeNull();
  });

  it("la parte de un todo se escribe con la regla de la capa: un decimal y nunca 100,0 % sin serlo", () => {
    expect(write.share(0.3333)).toBe("33,3 %");
    expect(write.share(0.9996)).toBe("99,9 %");
    expect(write.share(1)).toBe("100,0 %");
    expect(write.share(0.00004)).toBe("0,0 %");
  });

  it("el avance redondea como todo porcentaje, salvo que nunca escribe 100,0 % sin llegar", () => {
    expect(progressOf(0.99996)).toEqual({ shown: 0.999, reached: false, text: "99,9 %" });
    expect(progressOf(0.9995)).toEqual({ shown: 0.999, reached: false, text: "99,9 %" });
    expect(progressOf(1)).toEqual({ shown: 1, reached: true, text: "100,0 %" });
    expect(progressOf(1.014736)).toEqual({ shown: 1.015, reached: true, text: "101,5 %" });
    expect(progressOf(0.749473).text).toBe("74,9 %");
    expect(progressOf(0.7496).text).toBe("75,0 %");
    expect(progressOf(-0.1).text).toBe("-10,0 %");
    // The rule, value by value: «100,0 %» or more if and only if the goal was met.
    for (const value of EDGES) {
      const { shown, reached } = shownProgress(value);
      expect(shown >= 1, `${value}`).toBe(reached);
      expect(reached, `${value}`).toBe(value >= 1);
    }
  });
});

describe("the same form for all the figures of a list (ADR 0307)", () => {
  const column: WidgetColumn = { name: "gap", type: "decimal", role: "measure" };
  const texts = (values: readonly string[], form = { ...DEFAULT_FORM, decimals: 0 }) =>
    values.map(write.value(column, oneForm(form, values))).map(flat);

  it("abbreviates them all as soon as one reaches a million, and does not round them to it", () => {
    expect(texts(["-2733694", "-2542750", "-861881"])).toEqual(["-2,7 M", "-2,5 M", "-861,9 mil"]);
    expect(texts(["-25974", "999999"])).toEqual(["-25.974", "999.999"]);
  });

  it("leaves alone what a person already chose, and does without figures", () => {
    const whole = { ...DEFAULT_FORM, abbreviate: "never" as const };
    expect(oneForm(whole, ["5000000"])).toBe(whole);
    expect(oneForm(DEFAULT_FORM, [null, undefined, "x"]).abbreviate).toBe("never");
  });
});

describe("leer un número escrito como texto", () => {
  // With `\d+\.?\d*` a long text that is not a number jammed the page (ADR 0231).
  it("rechaza de inmediato uno largo que no lo es, y sigue leyendo las formas de siempre", () => {
    const start = performance.now();
    expect(toNumber(`${"1".repeat(200_000)}x`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
    expect([toNumber("1."), toNumber(".5"), toNumber(" -3e2 ")]).toEqual([1, 0.5, -300]);
    expect([toNumber("."), toNumber("1.."), toNumber("e5")]).toEqual([null, null, null]);
  });
});
