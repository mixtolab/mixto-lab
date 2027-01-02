import type { WidgetInteractions, WidgetResult } from "@mixto/widgets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Findings from "./component";
import { type Drawn, datesFrom, drawWith, measure, resultOf, roomOf } from "./testing";

let across = 1200;
let tall = 520;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
let turn = 0;
vi.mock("@mixto/widgets-kit/measured", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/measured")>()),
  // First that of all of it, and then that of what is told.
  useHeight: () => {
    turn += 1;
    return turn % 2 === 1 ? tall : 90;
  },
}));
beforeEach(() => {
  across = 1200;
  tall = 520;
  turn = 0;
});

const draw = (main: WidgetResult | null, options: unknown = {}, more: Drawn = {}) =>
  drawWith((props) => <Findings {...props} />, main, options, more);
const count = (html: string, part: string) => html.split(part).length - 1;

const calm = [100, 104, 99, 103, 98, 105, 99, 104, 101, 103, 99, 102, 98, 104, 99];
/** It goes up and down among the same ones: nothing of it is news. */
const still = [100, 104, 100, 103, 100, 104, 101, 103, 100, 104, 100, 103, 100, 104, 101, 103];
const BRANCHES = {
  Coast: [...calm, 140],
  Hill: [...calm.map((one) => one * 3), 300],
  North: [...calm.map((one) => one * 2), 196],
  Port: [...calm.slice(0, 12), 101, 103, 105, 107],
};
const branches = resultOf(BRANCHES);
const front = (html: string) => {
  const from = html.indexOf("data-findings-front");
  return html.slice(from, html.indexOf("</div></div>", from));
};

describe("what happened", () => {
  it("tells first what was the least likely, with its figure and its proof", () => {
    const { text, html } = draw(branches);
    expect(text).toContain("April 2026");
    expect(text).toContain("Coast The highest of these 16 months");
    expect(text).toContain("140 +41 (+41.4%) from March");
    expect(count(html, "data-findings-plot")).toBe(1);
    expect(count(html, "data-findings-window")).toBe(1);
    expect(html).not.toMatch(/style=|NaN|Infinity|undefined/);
  });

  it("says the same in Spanish", () => {
    const { text } = draw(branches, {}, { language: "es" });
    expect(text).toContain("Coast Lo más alto de estos 16 meses");
    expect(text).toContain("frente a marzo");
  });

  it("offers what else happened to the same one", () => {
    const { html } = draw(branches);
    expect(front(html)).toContain("Its largest rise of these 15 months");
    expect(count(front(html), "<button")).toBeGreaterThan(0);
  });

  it("lists everybody something happened to, together with those of the same, and who was calm", () => {
    const { html, text } = draw(branches, { often: "rare" });
    expect(count(html, "data-findings-group")).toBeGreaterThan(0);
    expect(text).toMatch(/\d with nothing new/);
    expect(html).toContain('aria-pressed="true"');
    expect(draw(branches, { often: "rare", showQuiet: false }).text).not.toContain("nothing new");
  });

  it("goes to one column where there is no width, and draws the same", () => {
    across = 340;
    const { html } = draw(branches);
    expect(html).toContain("grid-cols-1");
    expect(count(html, "data-findings-plot")).toBe(1);
    expect(front(html)).toContain("The highest of these 16 months");
  });

  it("has the total at the end of the title, and says who is missing from it", () => {
    expect(draw(branches).text).toMatch(/743 in all/);
    const missing = resultOf({ ...BRANCHES, Port: [...BRANCHES.Port.slice(0, 15), null] });
    const { text } = draw(missing);
    expect(text).toContain("without Port");
    expect(text).toContain("Port Its data is missing for April");
    expect(draw(branches, { showTotal: false }).text).not.toContain("in all");
  });

  it("only searches among many", () => {
    const many = resultOf(
      Object.fromEntries(Array.from({ length: 14 }, (_, at) => [`Branch ${at}`, calm])),
    );
    expect(draw(many).html).toContain("<input");
    expect(draw(many, { showSearch: false }).html).not.toContain("<input");
    expect(draw(branches).html).not.toContain("<input");
  });

  it("says when nothing was out of the ordinary, and tells all of them together", () => {
    const { text } = draw(resultOf({ A: still, B: still.map((one) => one + 50) }));
    expect(text).toContain("Total Nothing out of the ordinary");
    expect(text).toContain("2 with nothing new A, B");
  });
});

describe("what it can not tell", () => {
  it("says it with a single date, and lists them all by how large they are", () => {
    const { text, html } = draw(resultOf({ A: [4], B: [90], C: [30] }));
    expect(text).toContain("With a single date it is too soon to know what is usual");
    expect(text.indexOf("B 90")).toBeLessThan(text.indexOf("C 30"));
    expect(html).not.toContain("data-findings-plot");
    // Nobody changed: there is no column of dashes.
    expect(text).not.toContain("Change");
  });

  it("asks for the dates, and says when there is nothing", () => {
    const undated = { ...branches, slots: { member: ["who"], value: ["loans"] } };
    expect(draw(undated).text).toBe(draw(undated, { look: "sentence" }).text);
    expect(draw(undated).text).toMatch(/dates/);
    expect(draw(resultOf({})).text).toMatch(/nothing to look at/);
    expect(draw(null).html).toBe("");
  });

  it("does not compare with a goal in something else", () => {
    const apart = resultOf(BRANCHES, {
      goals: { Coast: 100, Hill: 300, North: 200, Port: 100 },
      value: measure("made", { format: "currency", currency: "USD" }),
      goal: measure("goal", { format: "currency", currency: "EUR" }),
    });
    const { text, html } = draw(apart);
    expect(text).not.toMatch(/goal \d|missing its goal/i);
    expect(html).not.toContain("data-findings-goal");
    expect(text).toMatch(/another currency or unit, so they are not compared/);
  });
});

describe("how often each time is", () => {
  const days = resultOf(
    { A: Array.from({ length: 70 }, (_, at) => 10 + (at % 7) + (at > 62 ? 20 : 0)) },
    { dates: datesFrom("2026-09-07", 70, "day") },
  );

  it("is what somebody says, and the phrases go with it", () => {
    expect(draw(days, { every: "day" }).text).toMatch(/\d+ days/);
    expect(draw(days, { every: "week" }).text).toMatch(/\d+ weeks/);
    expect(draw(days, { every: "week" }).text).not.toMatch(/\d+ days|\d+ months/);
  });

  it("says when it could not be as asked", () => {
    const averages = resultOf(
      { A: Array.from({ length: 70 }, (_, at) => 10 + (at % 7)) },
      { dates: datesFrom("2026-09-07", 70, "day"), value: measure("grade", { agg: "avg" }) },
    );
    expect(draw(averages, { every: "week" }).text).toMatch(/as it comes/);
  });
});

describe("the other ways to show it", () => {
  it("is a line for each one", () => {
    const { html, text } = draw(branches, { look: "list" });
    expect(html).toContain("data-findings-lines");
    expect(html).not.toContain("data-findings-plot");
    expect(text).toContain("Coast The highest of these 16 months 140 +41.4%");
    expect(draw(branches, { look: "list", limit: 1, often: "more" }).text).toMatch(/\d more/);
  });

  it("lists them all with their figure while there are too few dates to tell anything", () => {
    const { text, html } = draw(resultOf({ A: [4, 5], B: [90, 80] }), { look: "list" });
    expect(text).toContain("it is too soon to know what is usual");
    expect(text.indexOf("B 80")).toBeGreaterThan(0);
    expect(text.indexOf("B 80")).toBeLessThan(text.indexOf("A 5"));
    expect(count(html, "<li")).toBe(2);
  });

  it("is a sentence", () => {
    const { text } = draw(branches, { look: "sentence" });
    expect(text).toMatch(/^743 loans in April/);
    expect(text).toContain("Coast: the highest of these 16 months, with 140");
  });

  it("is a sentence when nothing happened, with who moved the most", () => {
    const quiet = resultOf({ A: still, B: still.map((one) => one + 50) });
    expect(draw(quiet, { look: "sentence" }).text).toMatch(/What went up the most: A, \+2/);
  });
});

describe("with the rest of the page", () => {
  const listening = (who: string | null): WidgetInteractions => ({
    events: {
      select: { writes: ["v"], selects: [], clears: [], opens: false, fields: { v: "who" } },
    },
    variables: {
      v: {
        name: "v",
        label: "Branch",
        type: "text",
        itemType: null,
        value: who,
        isDefault: who === null,
        choices: [],
      },
    },
    emit: () => {},
  });

  it("tells the one the page looks at", () => {
    const { html } = draw(branches, {}, { interactions: listening("North") });
    expect(front(html)).toContain("North");
    expect(front(draw(branches, {}, { interactions: listening(null) }).html)).toContain("Coast");
  });

  it("marks it in a list of lines", () => {
    const { html } = draw(branches, { look: "list" }, { interactions: listening("Coast") });
    expect(html).toContain('aria-pressed="true"');
  });
});

describe("what it looks at from before", () => {
  it("is part of the history, and what it tells is of the time chosen", () => {
    const before = { current: { from: "2026-03-01", to: "2026-03-31" }, from: "2025-01-01" };
    const { text } = draw({ ...branches, before });
    expect(text).toContain("March 2026");
    expect(text).not.toContain("April 2026");
  });

  const LOOKS = ["front", "list", "sentence"];
  const choosing = (from: string, to: string) => ({
    ...branches,
    before: { current: { from, to }, from: "2025-01-01" },
  });

  it("says that nothing came of what was chosen, and tells no other month", () => {
    for (const look of LOOKS) {
      const { text } = draw(choosing("2026-05-01", "2026-05-31"), { look });
      expect(text, look).toBe("There is nothing to look at with these filters.");
    }
  });

  it("shows what was chosen and is not whole with its figure, compared with nothing", () => {
    for (const look of LOOKS) {
      const { text } = draw(choosing("2026-04-01", "2026-04-15"), { look });
      expect(text, look).toContain("The period is not complete: it is not compared");
      expect(text, look).not.toMatch(/highest|March|%|usual|ordinary/);
      expect(text, look).toContain(look === "sentence" ? "743" : "140");
    }
  });

  it("says how far the goal is with what was chosen, and not with what came before", () => {
    const goals = { Coast: 150, Hill: 290, North: 190, Port: 100 };
    const main = resultOf(BRANCHES, { goals });
    const current = { from: "2026-04-01", to: "2026-04-30" };
    const asked = { look: "sentence", about: "goal" };
    const { text } = draw({ ...main, before: { current, from: "2025-01-01" } }, asked);
    const april = Object.fromEntries(
      Object.entries(BRANCHES).map(([name, values]) => [name, values.slice(-1)]),
    );
    expect(text).toBe(draw(resultOf(april, { goals, dates: ["2026-04-01"] }), asked).text);
    expect(text).toContain("Coast");
  });
});
