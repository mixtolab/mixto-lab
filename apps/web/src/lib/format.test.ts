import { FORMAT_REASONS, type FormatReason } from "@mixto/core";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { appFormat } from "./format";

describe("el formato en la interfaz", () => {
  it.each([
    ["es", es],
    ["en", en],
  ])("cada razón sin texto tiene su texto en %s", (_language, messages) => {
    expect(Object.keys(messages.format.reasons).sort()).toEqual([...FORMAT_REASONS].sort());
    for (const text of Object.values(messages.format.reasons)) {
      expect(text.trim()).not.toBe("");
    }
  });

  const reason = (key: FormatReason) => es.format.reasons[key];
  // A zone made up for the test, three quarters of an hour from its neighbors.
  const format = appFormat({ locale: "es", timeZone: "Pacific/Chatham" }, reason);

  it("escribe las fechas en la zona que recibe", () => {
    const instant = new Date("2026-03-05T20:00:00Z");
    expect(format.dateTime(instant, "medium", "short")).toBe("6 mar 2026, 9:45");
    expect(format.date(instant, "medium")).toBe("6 mar 2026");
  });

  it("una zona que este equipo no conoce no tumba la pantalla ni se cambia por otra", () => {
    const unknown = appFormat({ locale: "es", timeZone: "Marte/Base" }, reason);
    expect(unknown.dateTime("2026-03-05T20:00:00Z", "medium", "short")).toBe(
      es.format.reasons.no_time_zone,
    );
    expect(unknown.date("2026-03-05", "weekday")).toBe("jueves");
    expect(unknown.bytes(1536)).toBe("1,5 kB");
    // A badly written language is a product error and it shows.
    expect(() => appFormat({ locale: "xx", timeZone: "Marte/Base" }, reason)).toThrow(RangeError);
  });

  it("cada ayuda usa su forma", () => {
    const now = new Date("2026-03-05T20:00:00Z");
    expect(format.relative("2026-03-05T19:00:00Z", now)).toBe("hace 1 hora");
    expect(format.number(1234567)).toBe("1.234.567");
    expect(format.number(1111, 2)).toBe("1111,00");
    expect(format.percent(0.5, 0)).toBe("50 %");
    expect(format.change(0.125)).toBe("+12,5\u00a0%");
    expect(format.bytes(1536)).toBe("1,5 kB");
    expect(format.duration(1500, "milliseconds")).toBe("1 s 500 ms");
    expect(format.duration(90_000, "seconds")).toBe("1 d 1 h");
    expect(format.list(["uno", "dos"])).toBe("uno y dos");
  });

  it("lo que no se puede escribir lo dice con su texto", () => {
    expect(format.number(null)).toBe(es.format.reasons.missing);
    expect(format.bytes(Number.NaN)).toBe(es.format.reasons.not_a_number);
    expect(format.dateTime("ayer", "medium", "short")).toBe(es.format.reasons.invalid);
  });
});
