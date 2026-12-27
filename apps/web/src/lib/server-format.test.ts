import { describe, expect, it, vi } from "vitest";
import es from "../../messages/es.json";
import { getAppFormat } from "./server-format";

// La zona «del servidor» y la «del espacio» son dos inventadas para la prueba, lejos una de otra.
vi.mock("next-intl/server", () => ({
  getLocale: async () => "es",
  getTimeZone: async () => "Etc/GMT+3",
  getTranslations: async () => (key: keyof typeof es.format.reasons) => es.format.reasons[key],
}));

const INSTANT = "2026-03-05T20:00:00Z";

describe("el formato en una pantalla del servidor", () => {
  it("dentro de un espacio manda la zona del espacio, no la del servidor", async () => {
    const format = await getAppFormat({ timezone: "Asia/Kolkata", formatLocale: null });
    expect(format.dateTime(INSTANT, "medium", "short")).toBe("6 mar 2026, 1:30");
  });

  it("escribe como en la región del espacio cuando es del idioma de la pantalla", async () => {
    const space = { timezone: "Etc/UTC", formatLocale: "es-CL" };
    const format = await getAppFormat(space);
    expect(format.number(1234567.5)).toBe("1.234.567,5");
    expect(format.date("2026-03-05", "short")).toBe("05-03-26");
    const other = await getAppFormat({ ...space, formatLocale: "de-DE" });
    expect(other.date("2026-03-05", "short")).toBe("5/3/26");
  });

  it("fuera de un espacio vale la del servidor", async () => {
    const format = await getAppFormat(null);
    expect(format.dateTime(INSTANT, "medium", "short")).toBe("5 mar 2026, 17:00");
    expect(format.number(null)).toBe(es.format.reasons.missing);
  });
});
