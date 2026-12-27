/**
 * La zona horaria de los ajustes de un espacio (ADR 0187): se acepta la que el lector de zonas de
 * `@mixto/core` puede leer después, y ninguna otra. Las zonas son datos de la prueba.
 */
import { isKnownTimeZone, zoneClock } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { isTimeZone, settingsFromForm, workspaceSettingsSchema } from "./workspace-settings";

const valid = {
  name: "Espacio de prueba",
  slug: "espacio-de-prueba",
  locale: "es",
  formatLocale: "es",
  currency: "XTS",
  weekStart: "1",
};

describe("la zona horaria de un espacio", () => {
  it("acepta un nombre IANA y un alias", () => {
    expect(["America/Santiago", "Asia/Kolkata", "UTC", "Etc/GMT+3"].map(isTimeZone)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("rechaza una zona escrita como desfase, que hay motores que leen con el signo al revés", () => {
    expect(["+05:30", "-03", "+0100", "−05:00"].map(isTimeZone)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("rechaza una zona que no existe, una vacía y una de más de 64 letras", () => {
    expect(["Mar/Inventado", "", " ", "America/Santiago ", "A".repeat(65)].map(isTimeZone)).toEqual(
      [false, false, false, false, false],
    );
  });

  it("toda zona que el motor lista es una que el lector puede leer, y al revés", () => {
    const zones = Intl.supportedValuesOf("timeZone");
    expect(zones.length).toBeGreaterThan(100);
    for (const zone of zones) {
      expect(isTimeZone(zone)).toBe(isKnownTimeZone(zone));
      expect(isTimeZone(zone)).toBe(true);
      expect(zoneClock(zone).dateAt(Date.parse("2031-06-01T12:00:00Z"))).toMatch(/^2031-06-0[12]$/);
    }
  });

  it("el formulario devuelve la clave de error de la zona, y con una buena no la marca", () => {
    const timezoneErrors = (timezone: string) =>
      (workspaceSettingsSchema.safeParse({ ...valid, timezone }).error?.issues ?? [])
        .filter((issue) => issue.path.join(".") === "timezone")
        .map((issue) => issue.message);
    expect(timezoneErrors("Mar/Inventado")).toEqual(["timezone"]);
    expect(timezoneErrors("Asia/Kolkata")).toEqual([]);
  });
});

describe("el formato regional de un espacio", () => {
  const errorsFor = (formatLocale: string) =>
    (workspaceSettingsSchema.safeParse({ ...valid, formatLocale }).error?.issues ?? [])
      .filter((issue) => issue.path[0] === "formatLocale")
      .map((issue) => issue.message);

  it("acepta un idioma con país, con escritura o solo", () => {
    const tags = ["es-CL", "de-DE", "en-IN", "es-419", "es"];
    // Los demás campos tienen que valer para que haya algo que leer.
    const rest = { ...valid, timezone: "Etc/UTC", currency: "EUR" };
    const kept = tags.map(
      (formatLocale) => workspaceSettingsSchema.parse({ ...rest, formatLocale }).formatLocale,
    );
    expect(kept).toEqual(tags);
  });

  it("rechaza uno sin datos propios, uno mal escrito y uno vacío", () => {
    expect(["es-JP", "es_CL", "es-cl", "es-CL-u-nu-arab", ""].map(errorsFor)).toEqual(
      Array(5).fill(["formatLocale"]),
    );
  });
});

describe("un formato que nadie eligió", () => {
  it("llega vacío del formulario y se guarda sin formato", () => {
    const form = new FormData();
    form.set("formatLocale", "");
    const read = settingsFromForm(form);
    expect(read.formatLocale).toBeNull();
    const rest = { ...valid, timezone: "Etc/UTC", currency: "EUR" };
    expect(workspaceSettingsSchema.parse({ ...rest, formatLocale: null }).formatLocale).toBeNull();
  });
});
