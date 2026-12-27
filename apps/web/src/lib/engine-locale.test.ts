import { createFormatter } from "@mixto/core/format";
import { describe, expect, it } from "vitest";
import { engineLocale } from "./engine-locale";

/** `qaa` es un código de uso privado: ningún motor trae datos de él. */
const UNKNOWN = "qaa-QA";

describe("el formato con que escribe este motor", () => {
  it("es el elegido cuando el motor trae datos de ese idioma", () => {
    expect(engineLocale("es-CL", "en")).toBe("es-CL");
    expect(engineLocale("de-DE", "es")).toBe("de-DE");
  });

  it("es el del espacio cuando no los trae, y con él sí se puede escribir", () => {
    expect(() => createFormatter({ locale: UNKNOWN })).toThrow(RangeError);
    expect(engineLocale(UNKNOWN, "es")).toBe("es");
  });
});
