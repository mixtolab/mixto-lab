import { describe, expect, it } from "vitest";
import { cardPlace, nameWidth, type PlotRoom, toneOf } from "./plot-columns";

const room = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144],
  widthOf: (text) => text.length * 7,
});

describe("the room of the names", () => {
  it("is the narrowest where they all fit", () => {
    expect(nameWidth(room(1200), ["Total"]).start).toBe(64);
    expect(nameWidth(room(1200), ["Total", "vs previous"]).start).toBe(112);
    expect(nameWidth(room(1200), []).start).toBe(64);
  });

  it("never takes from the figures more than its part of the box", () => {
    const long = ["A name that nobody would write in a table"];
    expect(nameWidth(room(1200), long).start).toBe(144);
    expect(nameWidth(room(360), long).start).toBe(112);
    // The narrowest one is always there.
    expect(nameWidth(room(100), long).start).toBe(64);
  });
});

describe("where the card of a column goes", () => {
  const card = { width: 100, height: 80 };
  const plot = { width: 600, height: 200 };
  const point = (x: number, marks: readonly { x: number; y: number }[] = []) => ({
    index: 3,
    x,
    marks,
  });

  it("beside it, to the right, or to the left if it would go out", () => {
    expect(cardPlace(point(200), card, plot)).toMatchObject({ beside: true, side: "right" });
    expect(cardPlace(point(560), card, plot)).toMatchObject({ beside: true, side: "left" });
  });

  it("where it covers the lines the least", () => {
    const over = [
      { x: 230, y: 20 },
      { x: 260, y: 30 },
    ];
    expect(cardPlace(point(200, over), card, plot)).toEqual({
      beside: true,
      side: "right",
      height: "middle",
    });
  });

  it("in the opposite corner when it fits on neither side", () => {
    const narrow = { width: 180, height: 200 };
    expect(cardPlace(point(80), card, narrow)).toEqual({
      beside: false,
      side: "right",
      height: "bottom",
    });
    expect(cardPlace(point(95), card, narrow)).toMatchObject({ beside: false, side: "left" });
  });
});

describe("how a change reads", () => {
  it("is good or bad only if somebody said which way is", () => {
    expect([toneOf(0.1, "up"), toneOf(-0.1, "up"), toneOf(0.1, "down")]).toEqual([
      "up",
      "down",
      "down",
    ]);
    expect([toneOf(0.1, "neither"), toneOf(0, "up"), toneOf(null, "up")]).toEqual([
      "quiet",
      "quiet",
      "quiet",
    ]);
  });
});
