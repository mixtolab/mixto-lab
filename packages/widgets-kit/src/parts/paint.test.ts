import { chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { PARTS_DEFAULTS } from "./options";
import { coverOf, paintOf } from "./paint";
import type { Part } from "./reading";

const NOTHING = { raw: null, value: null };
const part = (place: number, more: Partial<Part> = {}): Part => ({
  key: `p${place}`,
  name: `Branch ${place}`,
  kind: "part",
  now: NOTHING,
  before: NOTHING,
  row: place,
  count: 1,
  place,
  ...more,
});

describe("the colors of some parts", () => {
  const theme = chartTheme(factoryTheme, "light");
  const paint = (options: Partial<typeof PARTS_DEFAULTS>) =>
    paintOf(theme, { ...PARTS_DEFAULTS, ...options });

  it("are one alone, with a shade for what each stretch says", () => {
    const shades = paint({})(part(0));
    expect(shades.full).toBe(theme.categorical[0]);
    expect(new Set(Object.values(shades)).size).toBe(5);
    expect(paint({})(part(5))).toEqual(shades);
    expect(paint({ accent: "chart3" })(part(0)).full).toBe(theme.categorical[2]);
  });

  it("are not repeated when each part has its own, also when there are more parts than colors", () => {
    const many = paint({ paint: "many" });
    const colors = Array.from({ length: 24 }, (_, place) => many(part(place)).full);
    expect(new Set(colors).size).toBe(24);
    expect(colors.slice(0, 6)).toEqual(theme.categorical.slice(0, 6));
    // Several together are of nobody: they are gray.
    expect(many(part(1, { kind: "rest" })).full).toBe(theme.axisLabel);
  });

  it("make stronger what is chosen, and never paler than the rest", () => {
    const shades = paint({})(part(0));
    const plain = { full: false, halves: false, strong: false, chosen: false };
    const cover = (more: Partial<typeof plain>) => coverOf(shades, { ...plain, ...more });
    expect(cover({})).toBe(shades.soft);
    expect(cover({ chosen: true })).toBe(shades.strong);
    expect(cover({ halves: true })).toBe(shades.pale);
    expect(cover({ halves: true, strong: true })).toBe(shades.strong);
    expect(cover({ halves: true, chosen: true })).toBe(shades.strong);
    expect(cover({ full: true })).toBe(shades.full);
    expect(cover({ full: true, chosen: true })).toBe(shades.full);
  });

  it("are the one somebody gave to a name, wherever it goes", () => {
    const names = [{ value: "Branch 2", icon: null, accent: "chart5" as const }];
    for (const way of ["one", "many"] as const) {
      expect(paint({ paint: way, names })(part(2)).full).toBe(theme.categorical[4]);
    }
  });
});
