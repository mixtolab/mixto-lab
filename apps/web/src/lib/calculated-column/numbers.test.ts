import { describe, expect, it } from "vitest";
import { readNumber, writeNumber } from "./numbers";

describe("un número como se escribe en cada lugar", () => {
  it.each([
    ["es-CL", "1.500", "1500"],
    ["es-CL", "1.234.567,80", "1234567.8"],
    ["es-CL", "1,5", "1.5"],
    // What groups thousands does not group there: it is its decimals.
    ["es-CL", "1.5", "1.5"],
    ["en-US", "1,500", "1500"],
    ["en-US", "1.500", "1.5"],
    ["fr-FR", "12 000,5", "12000.5"],
    ["de-CH", "12’000.5", "12000.5"],
    ["en-IN", "12,34,567", "1234567"],
    ["es-CL", " −7 ", "-7"],
    ["es-CL", "-0", "0"],
    ["es-CL", "007", "7"],
    ["es-CL", ",5", "0.5"],
    ["ar-EG", "١٢٫٥", "12.5"],
  ])("%s: «%s»", (locale, written, number) => {
    expect(readNumber(written, locale)).toBe(number);
  });

  it.each(["", "-", ",", "doce", "1,2,3", "1e5", "5 %"])("«%s» no es un número", (written) => {
    expect(readNumber(written, "es-CL")).toBeNull();
  });

  it("se vuelve a escribir con su coma, y se lee igual", () => {
    expect(writeNumber("-1234.5", "es-CL")).toBe("-1234,5");
    for (const locale of ["es-CL", "en-US", "fr-FR", "ar-EG", "hi-IN"]) {
      expect(readNumber(writeNumber("-1234.5", locale), locale)).toBe("-1234.5");
    }
  });
});
