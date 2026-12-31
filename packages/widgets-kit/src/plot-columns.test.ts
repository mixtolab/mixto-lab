import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  aroundOf,
  cardPlace,
  endsWith,
  LONG_NAMES,
  PlotColumns,
  type PlotRoom,
  type PlotStrip,
  splitOf,
  toneOf,
} from "./plot-columns";

const room = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});

const NONE = { left: null, right: null };

describe("the room of the names", () => {
  it("is the narrowest where they all fit", () => {
    expect(splitOf(room(1200), ["Total"], NONE).start).toBe(64);
    expect(splitOf(room(1200), ["Total", "vs previous"], NONE).start).toBe(112);
    expect(splitOf(room(1200), [], NONE).start).toBe(64);
  });

  it("never takes from the figures more than its part of the box", () => {
    const long = ["A name that nobody would write in a table"];
    expect(splitOf(room(1200), long, NONE).start).toBe(144);
    expect(splitOf(room(360), long, NONE).start).toBe(112);
    // The narrowest one is always there.
    expect(splitOf(room(100), long, NONE).start).toBe(64);
  });

  it("is wider when only the name of a row says what its figures are", () => {
    const wide = { ...room(1200), names: [...room(1200).names, 160, 176, 192, 208, 224] };
    const long = ["Cost of each one reached"];
    expect(splitOf(wide, long, NONE).start).toBe(144);
    expect(splitOf(wide, long, NONE, 0, LONG_NAMES).start).toBe(208);
    expect(splitOf(wide, ["Total"], NONE, 0, LONG_NAMES).start).toBe(64);
  });

  it("is the one a person chose, and so is what is after the last column", () => {
    expect(splitOf(room(1200), ["Total"], { left: "huge", right: "medium" })).toEqual({
      names: "w-36",
      after: "w-8",
      start: 144,
      end: 32,
    });
    expect(splitOf(room(1200), ["Total"], { left: "none", right: "none" })).toMatchObject({
      start: 0,
      end: 0,
    });
    expect(splitOf(room(1200), ["Total"], NONE)).toMatchObject({ after: null, end: 0 });
  });

  it("a side nobody chose stays as it comes, and the others are in pixels", () => {
    const given = { top: "none", right: null, bottom: "large", left: null } as const;
    expect(aroundOf(room(600), given)).toEqual({
      top: 0,
      right: null,
      bottom: 64,
      left: null,
      inset: 20,
    });
  });
});

describe("what goes after the last column", () => {
  it("takes the narrowest width where it fits, and the widest there is if it fits in none", () => {
    expect(endsWith(room(1200), 70)).toEqual({ after: "w-20", end: 80 });
    expect(endsWith(room(1200), 64)).toEqual({ after: "w-16", end: 64 });
    expect(endsWith(room(1200), 900)).toMatchObject({ after: "w-36" });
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

  it("only at the bottom, over several drawings, even if it is taller than the last one", () => {
    for (const place of [plot, { width: 600, height: 60 }]) {
      const over = [{ x: 230, y: place.height - 20 }];
      // It would cover the line at its right: it goes to the other side, and not higher.
      expect(cardPlace(point(200, over), card, place, ["bottom"])).toMatchObject({
        side: "left",
        height: "bottom",
      });
    }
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

describe("the table around the plot", () => {
  const row = (key: string) => ({ key, name: key, figures: [{ text: `${key}!` }] });
  const strip = (key: string, more: Partial<PlotStrip> = {}): PlotStrip => ({
    key,
    label: `Figures of ${key}`,
    above: [row("value")],
    below: [row("difference")],
    chart: () => "PLOT",
    ...more,
  });
  const html = (more: Partial<Parameters<typeof PlotColumns>[0]>) =>
    renderToStaticMarkup(
      createElement(PlotColumns, {
        room: room(600),
        split: { names: "w-16", after: null, start: 64, end: 0 },
        count: 1,
        groups: [{ from: 0, to: 0 }],
        heads: [{ text: "3", full: "March 3" }],
        corner: { title: "", text: "Mar" },
        strips: [strip("figures")],
        shaded: () => false,
        card: null,
        ...more,
      }),
    );
  /** What is written, in order, without what is only behind it. */
  const order = (markup: string) =>
    ["Mar<", "value!", "PLOT", "difference!"]
      .map((text) => ({ text, at: markup.indexOf(text) }))
      .sort((a, b) => a.at - b.at)
      .map(({ text }) => text);

  it("goes around it, or whole on the side that was chosen", () => {
    expect(order(html({}))).toEqual(["Mar<", "value!", "PLOT", "difference!"]);
    expect(order(html({ place: "top" }))).toEqual(["Mar<", "value!", "difference!", "PLOT"]);
    expect(order(html({ place: "bottom" }))).toEqual(["PLOT", "Mar<", "value!", "difference!"]);
  });

  it("without the dates on sight, a screen reader still says them", () => {
    const hidden = html({ dated: false });
    expect(hidden).not.toContain("Mar<");
    expect(hidden).toContain("March 3");
    expect(hidden.match(/<thead class="sr-only">/g)).toHaveLength(2);
    expect(html({}).match(/<thead class="sr-only">/g)).toHaveLength(1);
  });

  it("says what the columns are over what they share", () => {
    expect(html({ corner: { title: "Day", text: "Mar" } })).toMatch(/Day<\/span>Mar/);
    expect(html({ corner: { title: "Day", text: null } })).toContain(">Day<");
  });

  it("splits its width as it is told, the same in every table", () => {
    const cols = (markup: string) => [...markup.matchAll(/<colgroup>.*?<\/colgroup>/g)].map(String);
    const own = cols(html({}));
    expect(new Set(own).size).toBe(1);
    const given = cols(html({ split: { names: "w-36", after: "w-8", start: 144, end: 32 } }));
    expect(given).toHaveLength(own.length);
    expect(new Set(given)).toEqual(
      new Set(['<colgroup><col class="w-36"/><col span="1"/><col class="w-8"/></colgroup>']),
    );
  });

  it("says what each row comes to after the last column, under what it is called", () => {
    const ended = html({
      end: "At the end",
      split: { names: "w-16", after: "w-20", start: 64, end: 80 },
      strips: [strip("figures", { above: [{ ...row("value"), end: { text: "900" } }] })],
    });
    expect(ended).toMatch(/<th scope="col"[^>]*>At the end<\/th><\/tr>/);
    expect(ended).toMatch(/value![\s\S]*?<td[^>]*>900<\/td><\/tr>/);
    expect(html({})).not.toContain("At the end");
  });

  it("has a line between columns unless it is told not to", () => {
    expect(html({})).toContain("border-l-");
    expect(html({ ruled: false })).not.toContain("border-l-");
  });

  it("several drawings go one under another, each with its figures, and only the first says the columns", () => {
    const two = html({
      strips: [
        strip("top", { above: [row("one")], below: [], height: "small", chart: () => "FIRST" }),
        strip("rest", { above: [row("two")], below: [row("three")], chart: () => "SECOND" }),
      ],
    });
    const at = ["Mar<", "one!", "FIRST", "two!", "SECOND", "three!"].map((text) =>
      two.indexOf(text),
    );
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
    expect(two.match(/Mar</g)).toHaveLength(1);
    // Every table says its columns to a screen reader.
    expect(two.match(/<thead class="sr-only">/g)).toHaveLength(2);
    expect(two).toContain("Figures of top");
    expect(two).toContain("Figures of rest");
    expect(two.match(/h-16/g)).toHaveLength(1);
  });

  it("a drawing read on a scale says what it is where its figures would go", () => {
    const named = html({ strips: [strip("scale", { title: "Pieces per lathe" })] });
    expect(named).toContain("Pieces per lathe");
    expect(named).not.toContain("value!");
    expect(named).toContain("PLOT");
  });

  it("tells apart the rows somebody asked for, and never one of several together", () => {
    const marks = (groups: readonly { from: number; to: number }[]) =>
      html({ count: groups.length, groups, marked: (at) => at === 1 }).match(/data-marked/g) ?? [];
    expect(
      marks([
        { from: 0, to: 0 },
        { from: 1, to: 1 },
      ]),
    ).toHaveLength(1);
    expect(marks([{ from: 0, to: 1 }])).toHaveLength(0);
  });
});
