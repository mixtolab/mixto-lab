import { describe, expect, it } from "vitest";
import { block } from "./outline";

describe("a rectangle", () => {
  it("has round corners only at the ends that are said", () => {
    expect(block(0, 10, 0, 20)).toBe("M0 0H10V20H0V0Z");
    expect(block(0, 10, 0, 20, { top: 3 })).toBe("M3 0H7A3 3 0 0 1 10 3V20H0V3A3 3 0 0 1 3 0Z");
    expect(block(0, 10, 0, 20, { bottom: 3 }).match(/A/g)).toHaveLength(2);
  });

  it("is never rounder than it is big, and without a size there is none", () => {
    expect(block(0, 10, 0, 2, { top: 3, bottom: 3 })).toContain("A1 1 ");
    expect(block(4, 4, 0, 20)).toBe("");
    expect(block(0, 10, 8, 8)).toBe("");
  });
});
