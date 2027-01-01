/** What the conversion writes of a bullet made before the zones (ADR 0376). */
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { withZones } from "./upgrade";

const schema = widget.versions[2]?.options;
const from = (options: Record<string, unknown>) => {
  const made = withZones(options);
  // Whatever it writes, version 2 takes it as it is.
  expect(schema?.parse(made)).toMatchObject(made);
  return made;
};
const zone = (is: string, start: number | null) => ({ name: "", from: start, is });

describe("a bullet made before the zones", () => {
  it("keeps its bullet and everything it said", () => {
    const before = { goal: 80, goodWhen: "down", accent: "chart3", showScale: false };
    expect(from(before)).toEqual({ form: "plain", ...before });
    expect(from({})).toEqual({ form: "plain" });
    expect(from({ ranges: [] })).toEqual({ form: "plain" });
  });

  it("its ranges become zones, from the worst to the best, and the last limit is how far it goes", () => {
    expect(from({ ranges: [100, 40, 60, 40] })).toEqual({
      form: "plain",
      zones: [zone("bad", null), zone("watch", 40), zone("good", 60)],
      scaleTo: 100,
    });
    expect(from({ ranges: [20, 60], goodWhen: "down" })).toEqual({
      form: "plain",
      goodWhen: "down",
      zones: [zone("good", null), zone("watch", 20)],
      scaleTo: 60,
    });
  });

  it("a single range told nothing apart: it only says how far the scale goes", () => {
    expect(from({ ranges: [50] })).toEqual({ form: "plain", scaleTo: 50 });
  });
});
