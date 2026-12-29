import { describe, expect, it } from "vitest";
import { checkFigures, figuresIn, wholeSentences, withoutLastSentence } from "./figures";

const sent = new Set(figuresIn("48,2 M 182.430 23,8 % 6,2 2025 1 234,5"));

describe("no figure without its source", () => {
  it("keeps what copies the data, in any language", () => {
    const text = "Sales were 48,2 M, up 6,2 % on 2025. Las unidades llegaron a 182.430.";
    expect(checkFigures(text, sent)).toEqual({ text, removed: 0 });
  });

  it("leaves out a sentence with a figure of its own, and only that one", () => {
    const checked = checkFigures("Sales were 48,2 M. That is 12 % more. Nothing else moved.", sent);
    expect(checked).toEqual({ text: "Sales were 48,2 M. Nothing else moved.", removed: 1 });
  });

  it("does not take a rounding or a computed figure as copied", () => {
    for (const made of ["Sales were 48 M.", "Sales were 48,20 M.", "Units: 182430."]) {
      expect(checkFigures(made, sent).removed, made).toBe(1);
    }
  });

  it("reads grouped figures whatever the space between the groups", () => {
    for (const space of [" ", "\u00a0", "\u202f"]) {
      expect(checkFigures(`Total 1${space}234,5 in all.`, sent).removed, space).toBe(0);
    }
    expect(figuresIn("In 2025 300 left.")).toEqual(["2025", "300"]);
  });

  it("does not split a sentence at a decimal point", () => {
    expect(checkFigures("It is 23.8 today.", new Set(["23.8"]))).toEqual({
      text: "It is 23.8 today.",
      removed: 0,
    });
  });
});

describe("a reply that does not fit", () => {
  const lead = "The month went well. ";

  it("is cut between sentences, never inside a figure, whatever the room", () => {
    const text = `${lead}Sales were 1,234,567 so far. Units were 98.5 thousand.`;
    const whole = new Set(figuresIn(text));
    for (let max = 1; max <= text.length; max += 1) {
      const cut = wholeSentences(text, max);
      expect(
        figuresIn(cut.text).every((figure) => whole.has(figure)),
        String(max),
      ).toBe(true);
      expect(cut.clipped, String(max)).toBe(max < text.length);
    }
    expect(wholeSentences(text, 50).text).toBe("The month went well. Sales were 1,234,567 so far.");
  });

  it("keeps a first sentence longer than the room whole", () => {
    expect(wholeSentences("Sales were 1,234,567 so far.", 15)).toEqual({
      text: "Sales were 1,234,567 so far.",
      clipped: false,
    });
  });

  it("loses the sentence the model left open", () => {
    expect(withoutLastSentence(`${lead}Sales were 1,234`)).toBe("The month went well.");
    expect(withoutLastSentence("One.\nTwo is 1,2")).toBe("One.");
    expect(withoutLastSentence("Sales were 1,234")).toBe("");
  });
});
