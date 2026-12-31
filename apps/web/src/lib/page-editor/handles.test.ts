import { describe, expect, it } from "vitest";
import { cellsOver, keyed } from "./handles";

// Twelve columns of 84 px with 16 px between them, and rows of 116 px.
const grid = { width: 1184, gap: 16 };

describe("the handles of a widget", () => {
  it("ask for one cell with each arrow", () => {
    expect(keyed("move", "ArrowUp")).toEqual({ kind: "move", dx: 0, dy: -1 });
    expect(keyed("resize", "ArrowRight")).toEqual({ kind: "resize", dw: 1, dh: 0 });
    expect(keyed("move", "Enter")).toBeNull();
  });

  it("ask for as many cells as the pointer went over, to the nearest", () => {
    expect(cellsOver("move", { x: 249, y: -175 }, grid)).toEqual({ kind: "move", dx: 2, dy: -2 });
    expect(cellsOver("resize", { x: -51, y: 59 }, grid)).toEqual({
      kind: "resize",
      dw: -1,
      dh: 1,
    });
  });

  it("ask for nothing without reaching half a cell, or in a grid that is not on screen", () => {
    expect(cellsOver("move", { x: 40, y: 50 }, grid)).toBeNull();
    expect(cellsOver("move", { x: 400, y: 400 }, { width: 0, gap: 0 })).toBeNull();
  });
});
