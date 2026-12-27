import { factoryTheme, type ThemeMode } from "@mixto/core";
import { effectiveMode } from "@mixto/widgets-kit/chart-theme";
import { describe, expect, it } from "vitest";
import { colorDeclarations, MODES, themeCss } from "./theme-css";

/**
 * El modo que la hoja pinta en la raíz, leído de sus propios selectores: oscuro si alguna regla
 * que calza con `<html data-mode=…>` pone los colores oscuros.
 */
function sheetMode(dataMode: string, systemDark: boolean): ThemeMode {
  const css = themeCss(factoryTheme);
  const background = (mode: ThemeMode) => {
    const found = colorDeclarations(factoryTheme, mode).find((d) => d.token === "color.background");
    return `${found?.name}:${found?.value};`;
  };
  const dark = background("dark");
  const rules = [
    ...css.matchAll(/(@media \(prefers-color-scheme: dark\)\{)?([^{}@]+)\{([^{}]*)\}/g),
  ];
  const matched = rules.filter(([, media, selectors = "", body = ""]) => {
    if (!body.includes(dark)) return false;
    if (media !== undefined && !systemDark) return false;
    return selectors.split(",").includes(`:root[data-mode="${dataMode}"]`);
  });
  return matched.length > 0 ? "dark" : "light";
}

describe("el modo de un gráfico", () => {
  it.each(MODES.flatMap((mode) => [false, true].map((systemDark) => ({ mode, systemDark }))))(
    "con $mode y el sistema en oscuro: $systemDark, es el que pinta la hoja",
    ({ mode, systemDark }) => {
      expect(effectiveMode(mode, systemDark)).toBe(sheetMode(mode, systemDark));
    },
  );

  it("la lectura de la hoja ve los dos modos", () => {
    expect(sheetMode("dark", false)).toBe("dark");
    expect(sheetMode("light", true)).toBe("light");
  });

  it("sin atributo, la hoja y el gráfico se quedan en claro", () => {
    expect(effectiveMode(null, true)).toBe("light");
  });
});
