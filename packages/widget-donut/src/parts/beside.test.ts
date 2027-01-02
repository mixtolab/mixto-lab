import { describe, expect, it } from "vitest";
import { besideMouse } from "./beside";

const CARD = { width: 200, height: 120 };
const WINDOW = { width: 1000, height: 700 };

describe("the card of what is pointed at", () => {
  it("goes under the mouse and to its right", () => {
    expect(besideMouse({ x: 300, y: 200 }, CARD, WINDOW)).toEqual({ x: 316, y: 216 });
  });

  it("changes side and goes up before it goes out of the window", () => {
    expect(besideMouse({ x: 900, y: 690 }, CARD, WINDOW)).toEqual({ x: 684, y: 572 });
  });

  it("never starts out of a window that is narrower than it", () => {
    expect(besideMouse({ x: 150, y: 20 }, CARD, { width: 190, height: 100 })).toEqual({
      x: 8,
      y: 8,
    });
  });
});
