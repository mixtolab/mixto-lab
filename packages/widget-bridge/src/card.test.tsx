import { markup, saying, textOf, write } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { BridgeCard } from "./card";
import { readOptions } from "./options";
import { pathOf } from "./path";
import { type BridgeSayer, bridgeSayer, type Line } from "./say";
import { BUDGET, GENRES, LIBRARIES, Listen } from "./testing";

/** What is read on pointing at a line. */
function said(
  given: Parameters<typeof saying>[0],
  find: (lines: readonly Line[]) => Line | undefined,
  options: object = {},
  limit: number | null = null,
): string {
  const { reading, chosen, say: of } = saying(given, options, readOptions);
  const ask = { order: "auto", subtotals: [], nameOf: () => "" } as const;
  const path = pathOf(reading, { ...ask, limit: null });
  const seen = pathOf(reading, { ...ask, limit });
  const line = find(
    seen.steps.flatMap((step) => [step, ...(step.kind === "cause" ? step.inside : [])]),
  );
  if (!line) throw new Error("no line");
  const heard: BridgeSayer[] = [];
  markup(<Listen hear={(t) => heard.push(bridgeSayer({ reading, path, chosen, of, write, t }))} />);
  const [say] = heard;
  if (!say) throw new Error("nothing was said");
  return textOf(markup(<BridgeCard line={line} path={path} say={say} chosen={chosen} />));
}
const called = (name: string) => (lines: readonly Line[]) =>
  lines.find((line) =>
    "kind" in line ? line.kind === "cause" && line.part.name === name : line.one?.name === name,
  );

describe("what is said of what is pointed at", () => {
  it("is how much it moved, from how much to how much, and how much of everything that is", () => {
    expect(said(LIBRARIES, called("Central"))).toBe(
      "Central Change +400 · +8.7% Jan 4,600 Feb 5,000 Of all that goes up 58.0%",
    );
    expect(said(LIBRARIES, called("Harbor"), { cardFigures: false })).toMatch(
      /^Harbor Change -300 · -10\.3% Of all that goes down 9\d\.\d%$/,
    );
  });

  it("is of its cause too, when it is inside one", () => {
    expect(said(GENRES, called("Novel"), { cardFigures: false })).toMatch(
      /^Novel, Central Change \+300 · \+11\.1%$/,
    );
  });

  it("is what it adds and what it takes, when it gathers several", () => {
    const text = said(LIBRARIES, (lines) => lines.at(-1), { cardFigures: false }, 4);
    expect(text).toBe("3 more Change -10 · -0.6% Up +10 Down -20");
  });

  it("is where it gets to, when it is a step", () => {
    expect(said(BUDGET, called("Books"))).toMatch(
      /^Books In this step -300 Gets to 350 Of all that takes away 44(\.\d)?%$/,
    );
  });
});
