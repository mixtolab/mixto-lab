import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, readOptions, todayIn } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones de control-date-range", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { shortcuts: ["today"] },
      { shortcuts: ["lastYear", "last7"], custom: false, showLabel: false },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    const bad = { shortcuts: ["last_days"], custom: "yes", showLabel: [] };
    expect(readOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const [key, value] of Object.entries(bad)) {
      expect(schema?.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });
});

describe("hoy en la zona del espacio", () => {
  it("es el día de esa zona, no el del navegador", () => {
    // 02:00 on the 28th in UTC is still the 27th in Santiago and in New York.
    const now = new Date("2026-12-28T02:00:00Z");
    expect(todayIn("UTC", now)).toBe("2026-12-28");
    expect(todayIn("America/New_York", now)).toBe("2026-12-27");
    expect(todayIn("Asia/Tokyo", now)).toBe("2026-12-28");
  });

  it("sin zona o con una que no existe, no marca ningún día", () => {
    expect(todayIn(undefined)).toBeUndefined();
    expect(todayIn("Zona/Inventada")).toBeUndefined();
  });
});
