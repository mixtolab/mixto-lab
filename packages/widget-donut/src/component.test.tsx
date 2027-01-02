/** What a person reads of a donut (ADR 0193, 0403 and 0405). */
import type { WidgetInteractions } from "@mixto/widgets";
import { PartCard, type Pointed } from "@mixto/widgets-kit/parts/card";
import type { Part } from "@mixto/widgets-kit/parts/reading";
import {
  type Drawn,
  dimension,
  type Given,
  markup,
  measure,
  propsOf,
  roomOf,
  saying,
  textOf,
} from "@mixto/widgets-kit/parts/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Donut from "./component";

let size: readonly [number, number] = [620, 220];
let line = 900;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/parts/room", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/parts/room")>()),
  useRoom: () => roomOf(...size),
  useLineRoom: () => line,
}));
beforeEach(() => {
  size = [620, 220];
  line = 900;
});

const LOANS: Given = {
  compared: true,
  rows: [
    ["Central", 600, 700],
    ["Harbour", 300, 250],
    ["Mobile", 100, null],
  ],
  whole: [1000, 1000],
};
const PLAIN: Given = { rows: LOANS.rows.map(([name, now]) => [name, now]) };
const MONEY = measure("sold", {
  label: "Sold",
  type: "decimal",
  format: "currency",
  currency: "EUR",
  decimals: 0,
});

function draw(given: Given, options: unknown = {}, more: Drawn = {}) {
  const html = markup(<Donut {...propsOf(given, options, more)} />, more.language);
  const broken = /.{60}(NaN|Infinity|undefined)/.exec(html);
  if (broken) throw new Error(`a drawing without a figure: ${broken[0]}`);
  return { html, text: textOf(html) };
}
/** The lines of its table, each one as it is read. */
const linesOf = (html: string) =>
  [...html.matchAll(/<tr[^>]*data-part=.*?<\/tr>/g)].map(([row]) => textOf(row));
const count = (html: string, part: string) => html.split(part).length - 1;

describe("the donut", () => {
  it("says the whole in its middle and each part in a line, from the largest", () => {
    const { html, text } = draw(PLAIN);
    expect(html).toContain('aria-label="The parts of a whole"');
    expect(text).toMatch(/Total 1,000/);
    expect(linesOf(html)).toEqual(["Central 600 60.0%", "Harbour 300 30.0%", "Mobile 100 10.0%"]);
  });

  it("with nothing to compare leaves no gap: no column, no stretch, no word about before", () => {
    const { html, text } = draw(PLAIN);
    expect(text).not.toMatch(/vs|No comparison|Rose|Fell/);
    expect(count(html, 'data-stretch="lost"')).toBe(0);
    expect(count(html, 'data-stretch="added"')).toBe(0);
    for (const row of html.matchAll(/<tr[^>]*data-part=.*?<\/tr>/g)) {
      expect(count(row[0], "<td")).toBe(2);
      expect(row[0]).not.toMatch(/<td[^>]*><\/td>/);
    }
  });

  it("compared, draws and writes what moved it, and what is not there any more", () => {
    const { html, text } = draw(LOANS);
    expect(linesOf(html)).toEqual([
      "Central 600 60.0% -100 -14.3%",
      "Harbour 300 30.0% +50 +20.0%",
      "Mobile 100 10.0% +100",
      "No longer there 0 -50",
    ]);
    expect(text).toMatch(/Rose the most Mobile \+100/);
    expect(text).toMatch(/Fell the most Central -100/);
    expect(count(html, 'data-stretch="lost"')).toBe(2);
    expect(count(html, 'data-stretch="added"')).toBe(2);
  });

  it("says whether it is better or worse only when somebody said what is good", () => {
    expect(draw(LOANS).html).not.toMatch(/text-trend-(up|down)/);
    const { html, text } = draw(LOANS, { goodWhen: "up" });
    expect(html).toContain("text-trend-up");
    expect(text).toMatch(/-100 worse/);
    const open = draw({ ...LOANS, inProgress: true }, { goodWhen: "up" });
    expect(open.html).not.toContain("text-trend-up");
    expect(open.text).toMatch(/Period still in progress/);
    const judged = { goodWhen: "up", judgeOpenPeriod: true };
    expect(draw({ ...LOANS, inProgress: true }, judged).html).toContain("text-trend-up");
  });

  it("without its list each part is heard and chosen in the hoop itself", () => {
    const { html } = draw(LOANS, { showList: false });
    expect(linesOf(html)).toEqual([]);
    expect(html).toMatch(/<svg[^>]*role="group"[^>]*aria-label="The parts of a whole"/);
    const parts = [...html.matchAll(/<g[^>]*data-part=[^>]*>/g)].map(([tag]) => tag);
    const heard = parts.map((tag) => /aria-label="([^"]*)"/.exec(tag)?.[1]);
    expect(heard).toEqual([
      "Central, 600, 60.0%, -100, -14.3%",
      "Harbour, 300, 30.0%, +50, +20.0%",
      "Mobile, 100, 10.0%, +100",
      "No longer there, 0, -50",
    ]);
    // What is not there any more is heard, and there is nothing to choose in it.
    expect(parts.map((tag) => /role="(\w+)"/.exec(tag)?.[1])).toEqual([
      "button",
      "button",
      "button",
      "img",
    ]);
    expect(parts.filter((tag) => /tabindex="0"/i.test(tag))).toHaveLength(3);
    // With it, it is its lines that are buttons, and nothing is heard twice.
    const listed = draw(LOANS).html;
    expect(listed).toMatch(/<svg[^>]*role="img"[^>]*aria-label="The parts of a whole"/);
    expect(listed).not.toMatch(/<g[^>]*role="button"/);
  });

  it("takes half a hoop in a low cell, and keeps every line inside", () => {
    size = [460, 110];
    for (const given of [LOANS, PLAIN]) {
      const { html, text } = draw(given);
      expect(html).toContain('data-hoop="half"');
      expect(html).not.toContain("overflow-y-auto");
      expect(text).toMatch(/1,000/);
    }
  });

  it("writes the form of each column, and the whole as it comes", () => {
    const { text } = draw({ ...PLAIN, value: MONEY });
    expect(text).toMatch(/€1,000/);
    expect(draw({ ...PLAIN, value: MONEY }, { decimals: 1 }).text).toMatch(/€600\.0/);
  });

  it("writes all its parts in the same form, whatever that of the whole", () => {
    const sold = (...values: number[]) =>
      draw({ value: MONEY, rows: values.map((value, at) => [`Branch ${at}`, value]) }).text;
    // The whole goes past a million and no part does: none is shortened.
    expect(sold(600_000, 300_000, 200_000)).toMatch(/€600,000 .*€300,000 .*€200,000/);
    expect(sold(2_000_000, 300_000)).toMatch(/€2M .*€300K/);
  });

  it("never writes the name a column has in the source", () => {
    const given: Given = { ...PLAIN, value: measure("net_loans"), category: dimension("lib_id") };
    for (const language of ["es", "en"] as const) {
      expect(draw(given, {}, { language }).html).not.toMatch(/net_loans|lib_id/);
    }
    expect(draw(given).text).toMatch(/Value/);
  });

  it("does not split what does not add up: says how far each one is from all of them", () => {
    const rate = measure("open", { label: "Open", agg: "avg", type: "decimal", format: "percent" });
    const given: Given = {
      value: rate,
      rows: [
        ["Central", 0.9],
        ["Mobile", 0.5],
      ],
      whole: [0.8],
    };
    const { html, text } = draw(given);
    expect(html).toContain('aria-label="The figure of each part"');
    expect(text).toMatch(/Average 80/);
    expect(linesOf(html)[1]).toMatch(/Mobile 50.* -30.* pp/);
    expect(html).toContain("data-line");
    // Without the figure of all, nothing is said in its place.
    const unknown = draw({ ...given, whole: null });
    expect(unknown.text).not.toMatch(/Average/);
    expect(unknown.html).not.toContain("data-line");
  });

  it("puts what is below zero under a line that says it is subtracted", () => {
    const { html, text } = draw({
      rows: [
        ["Sold", 80],
        ["Returned", -30],
      ],
    });
    expect(text).toMatch(/Total 50/);
    expect(text).toMatch(/Not drawn, subtracted Returned -30/);
    expect(linesOf(html)).toEqual(["Sold 80", "Returned -30"]);
  });

  it("says less of each thing when the title leaves little room, and never cuts a figure", () => {
    const told = (room: number) => {
      line = room;
      const { text } = draw(LOANS);
      return text.slice(0, text.indexOf(" Total 1,000"));
    };
    expect(told(900)).toBe(
      "Rose the most Mobile +100 Fell the most Central -100 Makes half Central 60.0%",
    );
    expect(told(400)).toBe("Mobile +100 Central -100 Makes half Central 60.0%");
    expect(told(200)).toBe("Mobile +100 Central -100");
    expect(told(90)).toBe("Mobile +100");
    line = 30;
    expect(draw(LOANS).text).toMatch(/^Total 1,000/);
  });

  it("says the whole with the rest when the drawing has no middle", () => {
    const { text } = draw(LOANS, { shape: "pie" });
    expect(text).toMatch(/^Total 1,000 0.0% Rose the most/);
    expect(draw(LOANS, { shape: "pie", showTotal: false }).text).not.toMatch(/Total/);
  });

  it("says it when there is nothing to draw", () => {
    expect(draw({ rows: [["Central", 0]] }).text).toBe("No part is above zero.");
    expect(draw({ rows: [] }).text).toBe("No part is above zero.");
  });

  it("gathers what does not fit in a line that can be opened", () => {
    const rows = Array.from({ length: 14 }, (_, at) => [`Branch ${at}`, 100 - at]);
    const { html } = draw({ rows });
    expect(linesOf(html).at(-1)).toMatch(/^Others \(\d+\) /);
    expect(html).toContain('aria-expanded="false"');
    // What the source had gathered has nothing inside to show.
    const gathered = draw({
      rows: [
        ["Central", 60],
        [null, 40],
      ],
      rest: { row: 1, of: 9 },
    });
    expect(linesOf(gathered.html)).toEqual(["Central 60 60.0%", "Others (9) 40 40.0%"]);
    expect(gathered.html).not.toContain("aria-expanded");
  });

  it("calls each thing as whoever made the page calls it", () => {
    const { text } = draw(LOANS, {
      totalLabel: "All loans",
      goneName: "Closed",
      facts: [{ says: "up", name: "Star" }],
      columns: [
        { says: "value", name: "Now" },
        { says: "before", name: "Then" },
      ],
    });
    for (const word of ["All loans", "Closed", "Star", "Now", "Then"]) expect(text).toContain(word);
    expect(text).not.toMatch(/Total|No longer there|Rose|Fell/);
  });

  it("says what is inside the parts beside them when the cell is wide", () => {
    size = [1000, 240];
    const given: Given = {
      compared: true,
      within: dimension("genre", { label: "Genre" }),
      rows: [
        ["Central", "Novels", 400, 500],
        ["Central", "Comics", 200, 150],
        ["Harbour", "Novels", 300, 250],
      ],
    };
    const { text, html } = draw(given);
    expect(text).toMatch(/Largest changes by Genre/);
    expect(count(html, "data-inner=")).toBe(3);
    expect(draw(given, { withinOrder: "value" }).text).toMatch(/Largest by Genre/);
    expect(draw(given, { showWithin: false }).html).not.toContain("data-inner=");
  });

  it("is said in the language of whoever looks", () => {
    const { text, html } = draw(LOANS, {}, { language: "es" });
    expect(html).toContain('aria-label="Las partes de un total"');
    expect(text).toMatch(/Más subió Mobile/);
    expect(text).toMatch(/Ya no están/);
  });

  it("marks the part the page is filtered by, and says it in the middle", () => {
    const variable = { type: "text", value: "Harbour" };
    const interactions = {
      events: {
        select: {
          writes: ["branch"],
          selects: [],
          clears: [],
          opens: false,
          fields: { branch: "library" },
        },
      },
      variables: { branch: variable },
      emit: () => {},
    } as unknown as WidgetInteractions;
    const { html } = draw(LOANS, {}, { interactions });
    const pressed = [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/g)];
    expect(pressed.map(([, name]) => textOf(name ?? ""))).toContain("Harbour");
    const middle = /<svg[^>]*data-hoop.*?<\/svg>(.*?)<table/.exec(html)?.[1] ?? "";
    expect(textOf(middle)).toBe("Harbour 300 30.0%");
    expect(html).toContain("data-outline");
    // Where each part has the whole of its color, the chosen one is not left paler than the rest.
    const full = { says: "none", strength: "full" };
    const colorsOf = (drawn: string) =>
      [...drawn.matchAll(/data-stretch="had"[^>]*fill="([^"]+)"/g)].map(([, color]) => color);
    const plain = colorsOf(draw(LOANS, full).html);
    expect(plain.length).toBeGreaterThan(2);
    expect(colorsOf(draw(LOANS, full, { interactions }).html)).toEqual(plain);
  });
});

describe("the card of what is pointed at", () => {
  const card = (
    given: Given,
    find: (parts: readonly Part[]) => Part | undefined,
    options: Readonly<Record<string, unknown>> = {},
  ) => {
    const { reading, chosen, say } = saying(given, options);
    const part = find([...reading.parts, ...(reading.gone ? [reading.gone] : [])]);
    const pointed: Pointed = part ? { kind: "part", part } : { kind: "whole" };
    return textOf(
      markup(<PartCard pointed={pointed} reading={reading} say={say} chosen={chosen} />),
    );
  };
  const named = (name: string) => (parts: readonly Part[]) =>
    parts.find((part) => part.name === name || part.key === name);
  const given: Given = { ...LOANS, whole: [1000, 1100] };

  it("says both figures, how much it changed, its share and how much of the change is its own", () => {
    const text = card(given, named("Central"));
    expect(text).toMatch(/^Central /);
    expect(text).toMatch(/Fell 100 · 14.3%/);
    expect(text).toMatch(/Of the total 60.0% \(was 63.6%\)/);
    // All of them together fell 100: as much as Central alone.
    expect(text).toMatch(/Of everything that fell 100/);
  });

  it("says nothing of before when there was none", () => {
    const text = card(PLAIN, named("Central"));
    expect(text).toMatch(/Of the total 60.0%$/);
    expect(text).not.toMatch(/was|Rose|Fell/);
  });

  it("leaves out what was not wanted", () => {
    const quiet = { cardBefore: false, cardChange: false, cardShare: false, cardPart: false };
    expect(card(given, named("Central"), quiet)).toMatch(/^Central .* 600$/);
  });

  it("of the whole, says how many parts it has", () => {
    expect(card(given, () => undefined)).toMatch(/^Total .* 1,000 .* Parts 3$/);
  });
});
