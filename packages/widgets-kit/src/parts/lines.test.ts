import { describe, expect, it } from "vitest";
import { cutTo, inLines, tellsApart } from "./lines";
import { roomOf } from "./testing";

const { caption } = roomOf(400, 300).letters;

describe("a name in the width it has", () => {
  it("goes whole, or cut with what says that it goes on", () => {
    expect(cutTo("Metropolitan", 400, caption)).toBe("Metropolitan");
    expect(cutTo("Metropolitan", 50, caption)).toMatch(/^Metro.*…$/);
    expect(cutTo("Metropolitan", 1, caption)).toBe("");
  });

  it("goes in lines that keep its words, and the last one carries what is left", () => {
    expect(inLines("Metropolitan east", 90, caption)).toEqual(["Metropolitan", "east"]);
    expect(inLines("East", 90, caption)).toEqual(["East"]);
    expect(inLines("Hall of the north coast", 62, caption)).toEqual(["Hall of", "the nort…"]);
    expect(inLines("Hall of the north coast", 62, caption, 4)).toEqual([
      "Hall of",
      "the north",
      "coast",
    ]);
  });

  it("knows when two of them would read the same", () => {
    const two = ["Metropolitan east", "Metropolitan west"];
    expect(tellsApart(two, 80, caption)).toBe(false);
    expect(tellsApart(two, 110, caption)).toBe(true);
  });
});
