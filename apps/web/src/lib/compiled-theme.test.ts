import { defaultThemeTokensV1, factoryTheme, factoryThemeV2 } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { createThemeCompiler, THEME_CACHE_LIMIT } from "./compiled-theme";

const stored = (primary: string) => ({ schemaVersion: 2, light: { primary } });

describe("tema compilado con caché por versión", () => {
  it("la misma versión se compila una sola vez, y otra versión se compila aparte", () => {
    const compiler = createThemeCompiler();
    const first = compiler.compile(stored("#0f766e"));
    expect(compiler.compile(stored("#0f766e"))).toBe(first);
    const second = compiler.compile(stored("#7c2d12"));
    expect(second).not.toBe(first);
    expect(second.css).toContain("--mx-primary:#7c2d12;");
    expect(first.css).toContain("--mx-primary:#0f766e;");
    expect(compiler.size()).toBe(2);
  });

  it("al llegar al tope sale la que lleva más tiempo sin pedirse", () => {
    const compiler = createThemeCompiler(2);
    const a = compiler.compile(stored("#000001"));
    const b = compiler.compile(stored("#000002"));
    compiler.compile(stored("#000001"));
    compiler.compile(stored("#000003"));
    expect(compiler.size()).toBe(2);
    expect(compiler.compile(stored("#000001"))).toBe(a);
    const again = compiler.compile(stored("#000002"));
    expect(again).not.toBe(b);
    expect(again).toEqual(b);
  });

  it("el tope de fábrica se respeta", () => {
    const compiler = createThemeCompiler();
    for (let i = 0; i < THEME_CACHE_LIMIT + 20; i += 1) {
      compiler.compile(stored(`#${i.toString(16).padStart(6, "0")}`));
    }
    expect(compiler.size()).toBe(THEME_CACHE_LIMIT);
  });

  it("avisa una vez de lo que no se pudo leer, y conserva el resto", () => {
    const compiler = createThemeCompiler();
    const seen: string[][] = [];
    const damaged = { schemaVersion: 2, light: { primary: "#0f766e", sparkle: "#ffffff" } };
    for (let i = 0; i < 3; i += 1) {
      const compiled = compiler.compile(damaged, (ignored) => seen.push(ignored));
      expect(compiled.tokens.light.primary).toBe("#0f766e");
      expect(compiled.ignored).toEqual(["light.sparkle"]);
    }
    expect(seen).toEqual([["light.sparkle"]]);
  });

  it("avisa con su nombre del token de la versión 1 que la versión actual no admite", () => {
    const compiler = createThemeCompiler();
    const seen: { ignored: string[]; error: unknown }[] = [];
    // Valid in version 1: the conversion drops the font and the color, not the theme.
    const old = {
      schemaVersion: 1,
      ...defaultThemeTokensV1,
      light: { ...defaultThemeTokensV1.light, primary: "#0f766e", ring: "oklch(1..2 0 0)" },
      radius: 2,
      fontSans: "Source Sans 3, sans-serif",
    };
    const before = structuredClone(old);
    for (let i = 0; i < 3; i += 1) {
      const compiled = compiler.compile(old, (ignored, error) => seen.push({ ignored, error }));
      expect(compiled.ignored).toEqual(["fontSans", "light.ring"]);
      expect(compiled.tokens.light.primary).toBe("#0f766e");
      expect(compiled.tokens.radius).toBe(2);
      // What is dropped goes back to the factory one of when the theme was saved: Tinta (ADR 0213).
      expect(compiled.tokens.light.ring).toBe(factoryThemeV2.light.ring);
      expect(compiled.tokens.fontSans).toBe(factoryThemeV2.fontSans);
      expect(compiled.css).toContain(`--mx-font-sans:${factoryThemeV2.fontSans};`);
    }
    expect(seen.map((s) => s.ignored)).toEqual([["fontSans", "light.ring"]]);
    expect(seen[0]?.error).toBeInstanceOf(Error);
    expect(old).toEqual(before);
  });

  it("nadie puede cambiar lo que comparten las peticiones", () => {
    const compiled = createThemeCompiler().compile({ schemaVersion: 2 });
    expect(compiled.tokens).toEqual(factoryTheme);
    expect(() => {
      compiled.tokens.light.primary = "#000000";
    }).toThrow(TypeError);
  });
});
