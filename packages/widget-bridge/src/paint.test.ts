import { chartTheme, contrastRatio, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { paintsOf } from "./paint";

const AUTO = { upColor: "auto", downColor: "auto", goodWhen: "up" } as const;

describe.each(["light", "dark"] as const)("the colors, in %s", (mode) => {
  const theme = chartTheme(factoryTheme, mode);

  it("say what is good, whichever way it goes", () => {
    const { up, down } = paintsOf(theme, AUTO, false);
    expect([up.full, down.full]).toEqual([theme.trend.up, theme.trend.down]);
    const other = paintsOf(theme, { ...AUTO, goodWhen: "down" }, false);
    expect([other.up.full, other.down.full]).toEqual([theme.trend.down, theme.trend.up]);
  });

  it("say nothing of it when nobody said what is good, or the period is not over", () => {
    const neither = paintsOf(theme, { ...AUTO, goodWhen: "neither" }, false);
    expect([theme.trend.up, theme.trend.down]).not.toContain(neither.up.full);
    expect([theme.trend.up, theme.trend.down]).not.toContain(neither.down.full);
    expect(paintsOf(theme, AUTO, true).up).toEqual(neither.up);
  });

  it("are the ones that were chosen", () => {
    const { up, down } = paintsOf(theme, { ...AUTO, upColor: "chart2" }, false);
    expect(up.full).toBe(theme.categorical[1]);
    expect(down.full).toBe(theme.trend.down);
  });

  it("let what is written over them be read", () => {
    for (const goodWhen of ["up", "down", "neither"] as const) {
      const { up, down, quiet, over } = paintsOf(theme, { ...AUTO, goodWhen }, false);
      for (const color of [up.full, down.full, quiet]) {
        expect(contrastRatio(over(color), color), color).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
