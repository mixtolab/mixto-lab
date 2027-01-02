import type { WidgetInteractions } from "@mixto/widgets";
import { partKey } from "@mixto/widgets-kit/parts";
import { type Given, textOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { BUDGET, drawn, GENRES, LIBRARIES, linesIn, MANY, MONTHS, RATE } from "./testing";

const WIDE = [700, 420] as const;
const count = (html: string, text: string) => html.split(text).length - 1;
const open = (inside: readonly string[], all = false) => ({
  starts: { all, inside: new Set(inside.map(partKey)) },
});
const selecting = (fields: Readonly<Record<string, string>>, value: string): WidgetInteractions =>
  ({
    events: {
      select: { writes: Object.keys(fields), selects: [], clears: [], opens: false, fields },
    },
    variables: Object.fromEntries(
      Object.keys(fields).map((name) => [name, { type: "text", value }]),
    ),
    emit: () => {},
  }) as unknown as WidgetInteractions;

describe("the bridge on the page", () => {
  it("says what it came to, and each cause between both ends", () => {
    const html = drawn(LIBRARIES, WIDE);
    expect(html).toContain('aria-label="What moved the figure, cause by cause"');
    expect(textOf(html)).toMatch(/^Change \+370 \+3\.9% Up \+690 Down -320/);
    const lines = linesIn(html);
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe("Jan 9,500");
    expect(lines[1]).toBe("Central +400 5,000 +8.7%");
    expect(lines[2]).toBe("Harbor -300 2,600 -10.3%");
    expect(lines.at(-1)).toMatch(/9,870$/);
  });

  it("is read by who does not see it: each drawing says its figure", () => {
    const html = drawn(LIBRARIES, WIDE);
    const heard = [...html.matchAll(/<svg role="img" aria-label="([^"]*)"/g)].map(([, one]) => one);
    expect(heard).toEqual(["9,500", "+400", "-300", "+280", "-20", "+10", "0", "9,870"]);
    expect(drawn(MONTHS, [700, 300])).toMatch(/aria-label="Jan: \+129"/);
  });

  it("gathers what does not fit with both figures, and it is opened from the keyboard too", () => {
    const html = drawn(MANY, [700, 260]);
    const last = linesIn(html).at(-2);
    expect(last).toMatch(/^\d+ more \+\d+ {1,2}-\d+/);
    const line = /<tr[^>]*data-line="rest".*?<\/tr>/.exec(html)?.[0];
    expect(line).toContain('aria-expanded="false"');
    const all = drawn(MANY, [700, 260], {}, open([], true));
    expect(linesIn(all)).toHaveLength(27);
    expect(textOf(all)).toContain("Show fewer");
  });

  it("opens a cause in its place, with a button that says what it does", () => {
    const html = drawn(GENRES, WIDE);
    expect(html).toContain('aria-label="Inside Central"');
    expect(linesIn(html)).toHaveLength(5);
    const inside = linesIn(drawn(GENRES, WIDE, {}, open(["Central"])));
    expect(inside.slice(1, 5).map((line) => line.split(" ").slice(0, 2))).toEqual([
      ["Central", "+400"],
      ["Novel", "+300"],
      ["Poetry", "+160"],
      ["Comics", "-60"],
    ]);
    expect(drawn(GENRES, WIDE, {}, open(["Central"]))).toContain("data-bracket");
  });

  it("marks what the page is filtered by: a cause, or something inside it", () => {
    const chosen = (html: string) =>
      [...html.matchAll(/data-line="([^"]*)"[^>]*data-chosen=""/g)].map(([, key]) => key);
    const interactions = selecting({ branch: "library" }, "Harbor");
    expect(chosen(drawn(LIBRARIES, WIDE, {}, { interactions }))).toHaveLength(1);
    const all = open(["Central", "Harbor"]);
    // All of what is in Harbor is on the page, and saying it once is enough.
    expect(chosen(drawn(GENRES, WIDE, {}, { interactions, ...all }))).toHaveLength(1);
    const byGenre = selecting({ kind: "genre" }, "Poetry");
    expect(chosen(drawn(GENRES, WIDE, {}, { interactions: byGenre, ...all }))).toHaveLength(2);
  });

  it("says what some steps come to, with what there is on the way", () => {
    const options = { subtotals: [{ after: "Grants", name: "Income" }], nowName: "Balance" };
    const html = drawn(BUDGET, WIDE, options);
    expect(html).toContain('aria-label="What adds and what takes, step by step"');
    expect(linesIn(html)).toEqual([
      "Members +400",
      "Grants +250",
      "Income 650",
      "Books -300",
      "Staff -310",
      "Rent -50",
      "Light -20",
      "Balance -30",
    ]);
    expect(textOf(html)).toMatch(/^Balance -30 Add \+650 Take away -680/);
  });

  it("stands when its causes are dates and they fit", () => {
    const html = drawn(MONTHS, [700, 300]);
    expect(html).toContain("data-standing");
    expect(count(html, "data-line=")).toBe(6);
    expect(count(html, "data-end=")).toBe(2);
    expect(drawn(MONTHS, [230, 300])).not.toContain("data-standing");
  });

  it("does not draw what cannot be split, or has nothing to be compared with", () => {
    expect(textOf(drawn(RATE, WIDE))).toBe(
      "A percentage or an average is not split between causes.",
    );
    expect(textOf(drawn({ ...LIBRARIES, whole: null }, WIDE))).toBe(
      "There is nothing to compare with.",
    );
    const never: Given = { compared: true, rows: [["Central", 5, null]], whole: [5, null] };
    expect(textOf(drawn(never, WIDE))).toBe("There is nothing to compare with.");
    expect(textOf(drawn({ compared: true, rows: [] }, WIDE))).toBe("There are no causes to show.");
  });

  it("says what there was before and is not there now, and it is not a button", () => {
    const html = drawn({ ...LIBRARIES, whole: [9870, 9700] }, WIDE);
    const line = /<tr[^>]*data-line="gone".*?<\/tr>/.exec(html)?.[0] ?? "";
    expect(textOf(line)).toBe("No longer there -200 0");
    expect(line).not.toContain("<button");
  });

  it("does not say if it is good until somebody says what good is, nor with the period open", () => {
    const html = (options: object, given = LIBRARIES) => drawn(given, WIDE, options);
    expect(html({})).not.toMatch(/Better|Worse/);
    expect(html({ goodWhen: "up" })).toMatch(/\(?[Bb]etter/);
    expect(html({ goodWhen: "down" })).toMatch(/\(?[Ww]orse/);
    expect(html({ goodWhen: "up" }, { ...LIBRARIES, inProgress: true })).not.toMatch(/[Bb]etter/);
  });

  it("does not show the name of a column that nobody gave a name to", () => {
    const given: Given = {
      ...GENRES,
      category: { ...GENRES.within, name: "library_id", label: undefined } as never,
      value: { name: "net_loans", type: "integer", role: "measure", agg: "sum" },
    };
    for (const language of ["es", "en"] as const) {
      expect(drawn(given, WIDE, {}, { language })).not.toMatch(/library_id|net_loans/);
    }
  });

  it("is said in the language of whoever looks", () => {
    const html = drawn(MANY, [700, 260], {}, { language: "es" });
    expect(textOf(html)).toMatch(/Suben .* Bajan /);
    expect(textOf(html)).toMatch(/\d+ más/);
  });
});
