/** Bars made before say the same as before, and nothing is added to them (ADR 0441). */
import { textOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { drawn, SEVERAL } from "./testing";
import { fromVersion1 } from "./upgrade";

const [before, now] = [widget.versions[1]?.options, widget.versions[2]?.options];
const upgraded = (options: Readonly<Record<string, unknown>>) =>
  now?.parse(fromVersion1(before?.parse(options) as Record<string, unknown>));

describe("the bars made before", () => {
  it("keep their direction, their colors and their names, and say nothing else", () => {
    expect(upgraded({})).toMatchObject({
      orientation: "horizontal",
      paint: "many",
      strength: "full",
      others: "full",
      against: "none",
      says: "none",
      shares: "none",
      barsOrder: "given",
      maxBars: 12,
      maxParts: 6,
      showNames: true,
      showWhole: false,
      showLine: false,
      showTotal: false,
      figures: [],
      facts: [],
    });
    const html = drawn(SEVERAL, [600, 300], upgraded({}));
    expect(textOf(html)).toBe(
      "Zone Parts of the bars: touching one puts it first Shoes Clothes Bags North Coast South East",
    );
    expect(html).not.toMatch(/data-stretch="(added|lost)"|data-line/);
  });

  it("keep what whoever made them chose", () => {
    expect(
      upgraded({
        orientation: "vertical",
        showLegend: false,
        showLabels: true,
        maxCategories: 20,
        maxSeries: 4,
      }),
    ).toMatchObject({
      orientation: "vertical",
      showNames: false,
      shares: "all",
      maxBars: 20,
      maxParts: 4,
    });
  });
});
