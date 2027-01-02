import type { WidgetInteractions } from "@mixto/widgets";
import { dimension, measure, textOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { drawn, GENRES, LATE, LIBRARIES } from "./testing";

const WIDE = [900, 400] as const;
const count = (html: string, text: string) => html.split(text).length - 1;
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

describe("the treemap on the page", () => {
  it("says what each part is, what it is worth and what moved it", () => {
    const html = drawn(LIBRARIES, WIDE);
    expect(html).toContain('aria-label="The parts of a whole, as rectangles"');
    expect(textOf(html)).toMatch(/Central 5,000 \+400 Harbor 2,600 -300/);
    expect(count(html, 'data-stretch="added"')).toBeGreaterThan(2);
    expect(count(html, 'data-stretch="lost"')).toBeGreaterThan(1);
  });

  it("is entered once with the keyboard, and each rectangle is heard whole", () => {
    const html = drawn(LIBRARIES, WIDE);
    const tiles = [...html.matchAll(/<g[^>]*data-tile=""[^>]*>/g)].map(([tag]) => tag);
    expect(tiles).toHaveLength(8);
    expect(tiles.every((tag) => tag.includes('role="button"'))).toBe(true);
    expect(tiles.filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
    expect(tiles[0]).toContain('aria-label="Central, 5,000, +400"');
    expect(drawn(GENRES, WIDE)).toContain('aria-label="Novel, Central, 3,000, +300"');
  });

  it("what is not there any more is heard too, and is not a button", () => {
    const html = drawn({ ...LIBRARIES, whole: [10_000, 10_500] }, WIDE);
    const gone = /<g[^>]*data-part="gone"[^>]*>/.exec(html)?.[0];
    expect(gone).toContain('role="img"');
    expect(gone).toMatch(/aria-label="No longer there, 0, -875"/);
  });

  it("says the titles of its parts, and that they can be seen closer", () => {
    const html = drawn(GENRES, WIDE);
    expect(textOf(html)).toMatch(/Central 5,000 \+8\.7% Harbor 2,600 -10\.3% Hill 700 \+66\.7%/);
    expect(html).toContain('aria-label="Inside Central"');
    expect(count(html, "data-inner=")).toBe(7);
    expect(html).not.toContain('aria-label="Back"');
  });

  it("marks what the page is filtered by, and it is where the keyboard enters", () => {
    const interactions = selecting({ branch: "library" }, "Harbor");
    const chosen = /<g[^>]*aria-current="true"[^>]*>/.exec(
      drawn(LIBRARIES, WIDE, {}, { interactions }),
    )?.[0];
    expect(chosen).toContain('aria-label="Harbor');
    expect(chosen).toContain('tabindex="0"');
    const inside = drawn(
      GENRES,
      WIDE,
      {},
      { interactions: selecting({ kind: "genre" }, "Poetry") },
    );
    expect(count(inside, 'aria-current="true"')).toBe(2);
  });

  it("says apart what has no area", () => {
    const rows = [
      ["Sold", 80],
      ["Returned", -30],
    ];
    expect(textOf(drawn({ rows }, WIDE))).toMatch(
      /1 part below zero is not drawn, but it takes 30 off the total\./,
    );
    // Of what does not add up, nothing is taken off anything.
    const below = drawn({ ...LATE, rows: [...LATE.rows, ["Van", -0.02, 0.01]] }, WIDE);
    expect(textOf(below)).toMatch(/1 row without a value above zero is not drawn\./);
    expect(textOf(below)).not.toMatch(/off the total/);
  });

  it("says that there is nothing when there is nothing", () => {
    expect(textOf(drawn({ rows: [] }, WIDE))).toBe("No part is above zero.");
    expect(textOf(drawn({ rows: [["Central", 0]] }, WIDE))).toBe("No part is above zero.");
  });

  it("does not show the name of a column that nobody gave a name to", () => {
    const given = {
      ...GENRES,
      category: dimension("library_id"),
      within: dimension("genre_id"),
      value: measure("net_loans"),
    };
    for (const language of ["es", "en"] as const) {
      expect(drawn(given, WIDE, {}, { language })).not.toMatch(/library_id|genre_id|net_loans/);
    }
  });

  it("is said in the language of whoever looks", () => {
    const html = drawn(GENRES, WIDE, {}, { language: "es" });
    expect(html).toContain('aria-label="Las partes de un total, en rectángulos"');
    expect(html).toContain('aria-label="Dentro de Central"');
    expect(drawn(LATE, WIDE, {}, { language: "es" })).toContain(
      'aria-label="La cifra de cada parte, en rectángulos"',
    );
  });
});
