/** What the conversion writes of one made before (ADR 0411). */
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import Findings from "./component";
import { widget } from "./index";
import { drawWith, resultOf } from "./testing";
import { fromVersion1 } from "./upgrade";

const before = widget.versions[1]?.options;
const schema = widget.versions[2]?.options;
const from = (options: Record<string, unknown>) => {
  const old = before?.parse(options) as Record<string, unknown>;
  const made = fromVersion1(options);
  // Whatever it writes, version 2 takes it as it is.
  expect(schema?.parse(made)).toMatchObject(made);
  return schema?.parse(fromVersion1(old));
};
const draw = (main: WidgetResult, options: Record<string, unknown>) =>
  drawWith((props) => <Findings {...props} />, main, from(options)).text;
const GOALS = { Coast: 100, North: 100, South: 100 };
const made = resultOf(
  {
    Coast: [90, 85, 82, 80, 78, 72],
    North: [90, 91, 95, 97, 96, 103],
    South: [120, 118, 121, 119, 122, 121],
  },
  { goals: GOALS },
);

describe("one made before", () => {
  it("is still a list of a line for each one, about its goal and with how much of it it made", () => {
    const text = draw(made, {});
    expect(text).toContain("North");
    expect(text).toContain("103.0%");
    expect(text).toContain("72.0%");
    // Nothing it did not say: neither a total, nor how much each one changed, nor who was calm.
    expect(text).not.toMatch(/Total|in all|nothing new|\+\d/);
  });

  it("keeps its sentence, word for word", () => {
    expect(draw(made, { look: "sentence" })).toBe(
      "Coast is 113 short. The other 2, together, are 93 over.",
    );
    const undated = { ...made, slots: { member: ["who"], value: ["loans"], goal: ["goal"] } };
    expect(draw(undated, { look: "sentence" })).toBe(
      "Coast is 113 short. The other 2, together, are 93 over.",
    );
  });

  it("keeps everything else somebody chose", () => {
    const names = [{ value: "Coast", icon: "waves", accent: "chart2" }];
    expect(from({ limit: 7, names, abbreviate: "always" })).toMatchObject({
      look: "list",
      limit: 7,
      names,
      abbreviate: "always",
    });
  });
});
