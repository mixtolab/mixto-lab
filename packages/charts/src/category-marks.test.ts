/**
 * A band or an annotation on a category goes on that category, also when its name is a word the
 * library computes with: `min`, `max`, `average` or `median`.
 */
import { describe, expect, it } from "vitest";
import type { ChartOption } from "./option";
import { firstDrawing } from "./testing/pieces";

const WORDS = ["min", "max", "average", "median"];
/**
 * The word goes second. Computed over the places of the categories, `min` is the first, `max` the
 * last and `average` and `median` the third: none of them is its own.
 */
const categoriesWith = (word: string) => ["a", word, "b", "c", "d"];
/** Its value is not the smallest, the largest, the average nor the median. */
const DATA = [9, 3, 1, 7, 5];

type Kind = "markArea" | "markLine" | "markPoint";

function marked(
  type: "bar" | "line",
  lying: boolean,
  categories: readonly string[],
  kind: Kind,
  at: string | number,
): ChartOption {
  const category = { type: "category", data: categories };
  const value = { type: "value" };
  const axis = lying ? "yAxis" : "xAxis";
  const data = {
    markArea: [[{ name: "band", [axis]: at }, { [axis]: at }]],
    markLine: [{ name: "line", [axis]: at, valueIs: "entered" }],
    markPoint: [{ name: "point", coord: lying ? [2, at] : [at, 2] }],
  }[kind];
  return {
    xAxis: lying ? value : category,
    yAxis: lying ? category : value,
    series: [{ type, data: DATA, [kind]: { data } }],
  };
}

describe.each(WORDS)("a mark on a category called %s", (word) => {
  const categories = categoriesWith(word);
  describe.each(["bar", "line"] as const)("of a %s chart", (type) => {
    describe.each([
      ["across", false],
      ["down", true],
    ] as const)("with the categories %s", (_, lying) => {
      it.each(["markArea", "markLine", "markPoint"] as const)("%s goes on it", (kind) => {
        // By its place on the axis the category cannot be taken for a calculation.
        const byPlace = firstDrawing(marked(type, lying, categories, kind, 1));
        const elsewhere = firstDrawing(marked(type, lying, categories, kind, 0));
        expect(elsewhere).not.toEqual(byPlace);
        expect(firstDrawing(marked(type, lying, categories, kind, word))).toEqual(byPlace);
      });
    });
  });

  it("is not drawn on another one when no category has that name", () => {
    const categories = ["a", "b", "c"];
    for (const kind of ["markArea", "markLine", "markPoint"] as const) {
      const absent = firstDrawing(marked("bar", false, categories, kind, word));
      expect(absent).toEqual(firstDrawing(marked("bar", false, categories, kind, "nowhere")));
    }
  });
});

describe("a calculation on the value axis", () => {
  it.each(["min", "max", "average"])("%s is still computed", (word) => {
    const at = { min: 1, max: 9, average: 5 }[word] as number;
    const chart = (value: string | number): ChartOption => ({
      xAxis: { type: "category", data: ["a", "b", "c", "d", "e"] },
      yAxis: { type: "value" },
      series: [
        {
          type: "bar",
          data: DATA,
          markPoint: { data: [{ name: "point", coord: ["b", value] }] },
        },
      ],
    });
    expect(firstDrawing(chart(word))).toEqual(firstDrawing(chart(at)));
  });
});
