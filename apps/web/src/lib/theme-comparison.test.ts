import { factoryTheme, resolveTheme, TEXT_BACKGROUND_PAIRS } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { compareThemes } from "./theme-comparison";

describe("qué cambia entre dos temas", () => {
  it("dos temas iguales no tienen diferencias ni textos que no se lean", () => {
    expect(compareThemes(factoryTheme, factoryTheme)).toEqual({
      pairs: TEXT_BACKGROUND_PAIRS.length * 2,
      unreadableNow: 0,
      unreadableNext: [],
      colors: [],
      settings: [],
    });
  });

  it("nombra el texto que deja de leerse, con su contraste de antes y el de después", () => {
    const own = { light: { primaryForeground: "#a8a29a" } };
    const comparison = compareThemes(resolveTheme(own, 2), resolveTheme(own));
    expect(comparison.unreadableNow).toBe(0);
    expect(comparison.unreadableNext).toHaveLength(1);
    const [pair] = comparison.unreadableNext;
    expect(pair).toMatchObject({
      mode: "light",
      text: "primaryForeground",
      background: "primary",
      colors: { text: "#a8a29a", background: factoryTheme.light.primary },
    });
    expect(pair?.now).toBeGreaterThanOrEqual(4.5);
    expect(pair?.next).toBeLessThan(4.5);
  });

  it("dice cada color y cada ajuste que cambia, y ninguno de los propios", () => {
    const own = { dark: { border: "#222222" }, radius: 12 };
    const { colors, settings } = compareThemes(resolveTheme(own, 3), resolveTheme(own));
    expect(colors).toContainEqual({
      mode: "light",
      token: "primary",
      now: "#0b0b0b",
      next: factoryTheme.light.primary,
    });
    expect(colors.filter(({ mode, token }) => mode === "dark" && token === "border")).toEqual([]);
    expect(settings.map(({ key }) => key)).toEqual([
      "fontSans",
      "fontHeading",
      "fontMono",
      "chartFont",
    ]);
  });
});
