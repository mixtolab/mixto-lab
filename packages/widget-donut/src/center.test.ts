import { roomOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { centerOf } from "./center";

const { letters } = roomOf(400, 200);
const TOLD = { label: "Total", figure: "$1.240.000", foot: "+12,4 %" };

describe("what goes in the middle of the hoop", () => {
  it("is all of it when there is room, as large as it can be", () => {
    expect(centerOf(TOLD, 90, false, letters)).toEqual({
      letter: "display",
      label: true,
      foot: true,
    });
  });

  it("gets smaller and, in half a hoop, can lose its name and keep how much it changed", () => {
    const rank = ["display", "title", "heading", "subtitle", "small"];
    const sizes = [110, 90, 80, 70, 62, 54, 46, 30].map((hole) =>
      centerOf(TOLD, hole, true, letters),
    );
    expect(sizes.at(-1)).toBeNull();
    const written = sizes.filter((one) => one !== null);
    for (const [step, one] of written.entries()) {
      const before = written[step - 1];
      if (before?.label === one.label && before.foot === one.foot) {
        expect(rank.indexOf(one.letter)).toBeGreaterThanOrEqual(rank.indexOf(before.letter));
      }
    }
    expect(written.some(({ label, foot }) => !label && foot)).toBe(true);
  });

  it("does not shout: a figure is never more than twice what goes around it", () => {
    const loud = { ...letters, display: { ...letters.display, size: 44 } };
    expect(centerOf(TOLD, 160, false, loud)?.letter).toBe("title");
  });

  it("has more room in half a hoop of the same height", () => {
    // 100 px of height: half a hoop has twice the radius.
    const [half, whole] = [(2 * 96 - 8) / 2, (100 - 8) / 2].map((radius) => radius * 0.68);
    const size = (hole: number, isHalf: boolean) => centerOf(TOLD, hole, isHalf, letters);
    expect(size(half ?? 0, true)).toMatchObject({ label: true, foot: true });
    expect(size(whole ?? 0, false)?.label ?? false).toBe(false);
  });
});
