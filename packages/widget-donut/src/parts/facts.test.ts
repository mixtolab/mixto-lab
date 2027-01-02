/** What is said in the line of the title, as it gets narrow. */
import { expect, it } from "vitest";
import { type Given, saying } from "../testing";
import { factsOf, fitFacts, type Told, wholeFact } from "./facts";

const GIVEN: Given = {
  compared: true,
  rows: [
    ["Hydroelectric", 26, 23],
    ["Gas", 12, 17],
    ["Wind", 11, 10],
  ],
};
const widthOf = (fact: { label: string; figure: string; detail: string }, told: Told) =>
  (told.label ? fact.label.length : 0) +
  (told.figure ? fact.figure.length : 0) +
  (told.detail ? fact.detail.length : 0);
const fitted = (room: number, drawn: "change" | "half", withWhole = false) => {
  const { reading, chosen, say } = saying(GIVEN);
  const whole = wholeFact(reading, say, chosen);
  const facts = [...(withWhole && whole ? [whole] : []), ...factsOf(reading, say, chosen, drawn)];
  return fitFacts(facts, room, widthOf, 2).map(({ told, label, figure, detail }) =>
    [told.label && label, told.figure && figure, told.detail && detail].filter(Boolean).join(" "),
  );
};

it("leaves the name of the part for the last: without it nobody knows who it is about", () => {
  expect(fitted(200, "change")).toEqual([
    "Rose the most Hydroelectric +3",
    "Fell the most Gas -5",
    "Makes half Hydroelectric 53.1%",
  ]);
  // The drawing already says which way with its sign.
  expect(fitted(40, "change")[0]).toBe("Hydroelectric +3");
  // Without a sign it says which way, and leaves how much for the table.
  for (const room of [30, 40, 50]) {
    for (const one of fitted(room, "half")) expect(one).toMatch(/Hydroelectric|Gas|half/);
  }
});

it("says the figure of the whole by itself in the narrowest one", () => {
  expect(fitted(3, "change", true)).toEqual(["49"]);
  expect(fitted(1, "change", true)).toEqual([]);
});
