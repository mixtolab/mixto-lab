/** Colors worked out from those of the theme. */
import { describe, expect, it } from "vitest";
import { mixThemeColors } from "./theme-color";

describe("a color between two of the theme", () => {
  it("goes from the first to the second by its share", () => {
    expect(mixThemeColors("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixThemeColors("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixThemeColors("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixThemeColors("#102030", "#304050", 0.25)).toBe("#182838");
  });

  it("does not go past either of them", () => {
    expect(mixThemeColors("#102030", "#304050", -3)).toBe("#102030");
    expect(mixThemeColors("#102030", "#304050", 7)).toBe("#304050");
  });

  it("takes them as the theme writes them", () => {
    expect(mixThemeColors("oklch(1 0 0)", "#ffffff", 0.5)).toBe("#ffffff");
    expect(mixThemeColors("oklch(0 0 0)", "oklch(0 0 0)", 0.3)).toBe("#000000");
  });
});
