import type { WidgetInteractions, WidgetResult } from "@mixto/widgets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Scatter from "./component";
import { type Drawn, drawWith, following, measure, pointsOf, roomOf } from "./testing";

let across = 1200;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
beforeEach(() => {
  across = 1200;
});

const draw = (main: WidgetResult, options: unknown = {}, more: Drawn = {}) =>
  drawWith((props) => <Scatter {...props} />, main, options, more);
const count = (html: string, part: string) => html.split(part).length - 1;
const many = pointsOf(following(169));

describe("the scatter", () => {
  it("says first how many go out, which one does it the most and whether they go together", () => {
    const { text, html } = draw(many);
    expect(text).toMatch(/^Out of the usual 2 of 169 Farthest out Library 4 \+\d+(\.\d)?/);
    expect(text).toContain("The more visits, the more returns");
    expect(text).toContain("167 within the usual");
    expect(count(html, "data-scatter-way")).toBe(1);
    expect(draw(many, {}, { language: "es" }).text).toMatch(/^Se salen de lo normal 2 de 169/);
  });

  it("says that they always go together only when not one of them goes the other way", () => {
    const going = (turned: number) =>
      draw(
        pointsOf(
          Array.from({ length: 60 }, (_, at) => [`P ${at}`, "Town", at, at < turned ? -at : at]),
        ),
      ).text;
    expect(going(0)).toContain("Always");
    expect(going(5)).toContain("Almost always");
    expect(going(20)).toContain("out of 10 times");
  });

  it("names in the drawing and in the list those that go out, with how far they are", () => {
    const { html } = draw(many);
    const list = html.slice(html.indexOf("data-scatter-list"));
    for (const name of ["Library 4", "Library 7"]) {
      expect(html.slice(0, html.indexOf("data-scatter-list"))).toContain(name);
      expect(list).toContain(name);
    }
  });

  it("has a line for each group with its middle one, and one for all of them", () => {
    const { text } = draw(many);
    const table = text.slice(text.lastIndexOf("Kind"));
    for (const said of [
      "All 169",
      "Town 34",
      "School 34",
      "Mobile 34",
      "Archive 34",
      "Campus 33",
    ]) {
      expect(table).toContain(said);
    }
  });

  it("with a few, says that they do not get to mark what is usual, and names them all", () => {
    const { text, html } = draw(pointsOf(following(10)));
    expect(text).toContain("10 too few to mark the usual");
    expect(text).not.toContain("within the usual");
    expect(html).not.toContain("data-scatter-usual");
    for (let at = 1; at <= 10; at += 1) expect(text).toContain(`Library ${at} `);
  });

  it("of a single one says its figures, and draws nothing", () => {
    const { text, html } = draw(pointsOf([["Main Library", "Town", 1200, 35.5]]));
    expect(text).toBe("Town Main Library Visits 1,200 Returns 35.5");
    expect(html).not.toContain("<circle");
  });

  it("without any, says so", () => {
    expect(draw(pointsOf([])).text).toBe("No point has both measures.");
    expect(draw(pointsOf([["Main Library", "Town", null, 3]])).text).toBe(
      "No point has both measures. 1 row without both measures is not drawn.",
    );
  });

  it("with all of them the same, none goes out", () => {
    const same = pointsOf(Array.from({ length: 40 }, (_, at) => [`Same ${at}`, "Town", 12, 7]));
    const { text } = draw(same);
    expect(text).toContain("40 they barely change across: the usual is not marked");
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("with thousands counts them all, and draws those at the same place as one", () => {
    const rows = following(4000).map(([who, kind, x, y]) => [
      who,
      kind,
      Math.round(Number(x) / 200),
      Math.round(Number(y) / 10),
    ]);
    const { html, text } = draw(pointsOf(rows));
    expect(text).toContain("of 4,000");
    expect(text).not.toContain("not drawn");
    expect(html.length).toBeLessThan(400_000);
  });

  it("says every row it does not draw", () => {
    const { text } = draw(
      pointsOf([...following(40), ["Lost", "Town", null, 3], ["Gone", "Town", 3, null]]),
      { maxPoints: 30 },
    );
    expect(text).toContain("2 rows without both measures are not drawn.");
    expect(text).toContain("10 more points are not drawn.");
  });

  it("no name of the data is shown as the database has it", () => {
    const bare = pointsOf(following(40), measure("net_visits"), measure("net_returns"));
    for (const language of ["en", "es"] as const) {
      expect(draw(bare, {}, { language }).html).not.toContain("net_");
    }
  });

  it("says which way what goes out is, without leaving it to the color", () => {
    const { text } = draw(many);
    expect(text).toContain("More than expected");
    expect(text).toContain("Less than expected");
  });
});

describe("the scatter split in four", () => {
  const four = pointsOf([
    ["Downtown", "North", 40, 400],
    ["Harbor", "North", 10, 400],
    ["Square", "South", 10, 100],
    ["Market", "South", 40, 100],
  ]);

  it("says how many are in the corner that matters, with the name it was given or its own", () => {
    const named = draw(four, { normal: "corners", star: "topRight", topRight: "Stars" });
    expect(named.text).toMatch(/^Stars 1 of 4/);
    expect(named.text).toContain("3 in the other three");
    expect(draw(four, { normal: "corners", star: "topRight", topRight: "  " }).text).toMatch(
      /^Top right 1 of 4/,
    );
  });

  it("with one that does not matter more, none is told apart", () => {
    const { text } = draw(four, { normal: "corners", star: "none" });
    expect(text).not.toContain("in the other three");
  });
});

describe("how a point is chosen", () => {
  const interactions: WidgetInteractions = {
    events: { select: { writes: ["library"], selects: [], clears: [], opens: false } },
    variables: {},
    emit: () => {},
  };

  it("is said where it is heard: it is a button that goes from point to point", () => {
    const label = (html: string) => /aria-label="(Visits and [^"]*)"/.exec(html)?.[1];
    expect(label(draw(many, {}, { interactions }).html)).toBe(
      "Visits and Returns: 169 points. Go from point to point with the arrows and choose one with Enter.",
    );
  });

  it("the one the page is about has what is known of it above, and its line told apart", () => {
    const about: WidgetInteractions = {
      events: {
        select: {
          writes: ["library"],
          selects: [],
          clears: [],
          opens: false,
          fields: { library: "who" },
        },
      },
      variables: {
        library: {
          name: "library",
          label: "Library",
          type: "text",
          itemType: null,
          value: "Library 12",
          isDefault: false,
          choices: [],
        },
      },
      emit: () => {},
    };
    const { text } = draw(many, {}, { interactions: about });
    expect(text).toMatch(/^Archive|^Town|^School|^Mobile|^Campus/);
    expect(text.slice(0, 200)).toContain("Library 12");
    expect(text.slice(0, 200)).toContain("was expected");
  });
});

describe("on a phone", () => {
  it("keeps the names and what is known, with less beside each one", () => {
    across = 350;
    const { text } = draw(many);
    expect(text).toContain("2 of 169");
    expect(text).toContain("167 within the usual");
    expect(text).not.toContain("Place");
  });
});
