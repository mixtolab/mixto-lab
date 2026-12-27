import { describe, expect, it } from "vitest";
import { fromAcceptLanguage, LOCALES, pickLocale, toLocale } from "./locales";

describe("idioma de la interfaz", () => {
  it("lleva una etiqueta regional a su idioma", () => {
    expect(toLocale("es-CL")).toBe("es");
    expect(toLocale("EN_us")).toBe("en");
    expect(toLocale("pt-BR")).toBeNull();
    expect(toLocale("")).toBeNull();
    expect(toLocale(undefined)).toBeNull();
  });

  it("ordena Accept-Language por peso y descarta lo que no hay", () => {
    expect(fromAcceptLanguage("pt-BR,en;q=0.5,es;q=0.9")).toEqual(["es", "en"]);
    expect(fromAcceptLanguage("en-GB, es")).toEqual(["en", "es"]);
    expect(fromAcceptLanguage("es;q=0, en;q=0.1")).toEqual(["en"]);
    expect(fromAcceptLanguage("fr, de")).toEqual([]);
    expect(fromAcceptLanguage(null)).toEqual([]);
  });

  it("prefiere la cuenta, luego el navegador, el espacio y la cabecera", () => {
    const all = { user: "en", cookie: "es", workspace: "es-CL", acceptLanguage: "es" };
    expect(pickLocale(all)).toBe("en");
    expect(pickLocale({ ...all, user: null })).toBe("es");
    expect(pickLocale({ cookie: "xx", workspace: "en-US", acceptLanguage: "es" })).toBe("en");
    expect(pickLocale({ acceptLanguage: "en-US,es;q=0.8" })).toBe("en");
  });

  it("sin ninguna pista usa el primero de la lista", () => {
    expect(pickLocale({})).toBe(LOCALES[0]);
    expect(pickLocale({ cookie: "<script>", acceptLanguage: "zz" })).toBe(LOCALES[0]);
  });
});
