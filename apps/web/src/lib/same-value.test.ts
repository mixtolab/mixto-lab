import { describe, expect, it } from "vitest";
import { sameValue } from "./same-value";

describe("sameValue", () => {
  it("does not look at the order of the keys, nor at those that say nothing", () => {
    expect(sameValue({ a: 1, b: { c: [1, 2], d: undefined } }, { b: { c: [1, 2] }, a: 1 })).toBe(
      true,
    );
  });
  it("tells a different value, and a list in another order", () => {
    expect(sameValue({ a: 1 }, { a: "1" })).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue({ a: null }, {})).toBe(false);
  });
});
