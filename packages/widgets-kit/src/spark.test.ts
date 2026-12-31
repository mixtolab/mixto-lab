import { describe, expect, it } from "vitest";
import { sparkPath, sparkTail } from "./spark";

describe("the line of a sparkline", () => {
  const values = [10, 30, 20, 20];

  it("goes straight from point to point, or curves when asked", () => {
    expect(sparkPath(values)).toBe("M0 100 L33.33 0 L66.67 50 L100 50");
    expect(sparkPath(values, true)).toBe(
      "M0 100 C13.33 100 20 0 33.33 0 C46.67 0 53.33 50 66.67 50 C80 50 86.67 50 100 50",
    );
  });

  it("never goes over or under the two values it joins when it curves", () => {
    const wild = [5, 90, 4, 4, 88, -20, 60];
    let height = Number(sparkPath(wild, true).split(" ")[1]);
    const steps = sparkPath(wild, true).split(" C").slice(1);
    expect(steps).toHaveLength(wild.length - 1);
    for (const step of steps) {
      const [, first, , second, , end] = step.split(" ").map(Number);
      // The curve stays inside its four points: two at the height it leaves, two at the one where
      // it arrives.
      expect(first).toBe(height);
      expect(second).toBe(end);
      height = end ?? Number.NaN;
    }
  });

  it("marks the last step over the same stroke, and draws nothing with fewer than two values", () => {
    expect(sparkTail(values)).toBe("M66.67 50 L100 50");
    expect(sparkTail(values, true)).toBe("M66.67 50 C80 50 86.67 50 100 50");
    expect(sparkPath(values, true).endsWith(" C80 50 86.67 50 100 50")).toBe(true);
    expect(sparkPath([4], true)).toBe("");
  });
});
