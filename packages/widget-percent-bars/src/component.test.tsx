/** What a person reads of the 100 % bars (ADR 0193, 0403 and 0441). */
import type { WidgetInteractions } from "@mixto/widgets";
import { dimension, measure, textOf } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it, vi } from "vitest";
import {
  CLASS,
  drawn,
  type Given,
  MEASURES,
  MONTHS,
  ONE,
  PLAIN,
  SEVERAL,
  SOLD,
  ZONE,
} from "./testing";

// There is no page to measure here: the line of the title has room.
vi.mock("@mixto/widgets-kit/parts/room", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/parts/room")>()),
  useLineRoom: () => 900,
}));

const LOW = [600, 96] as const;
const TALL = [600, 300] as const;
const count = (html: string, part: string) => html.split(part).length - 1;
/** The lines of a list or of several bars, each one as it is read. */
const linesOf = (html: string, mark = "data-part") =>
  [...html.matchAll(new RegExp(`<tr[^>]*${mark}=.*?</tr>`, "g"))].map(([row]) => textOf(row));
/** What is written over two colors is drawn twice, each one where the other is not. */
const barsOf = (html: string) =>
  linesOf(html, "data-bar").map((text) => text.replace(/(\S+%) \1/g, "$1"));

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

describe("a single bar", () => {
  it("in two rows of the page says each part in its stretch, and lists only what does not fit", () => {
    const html = drawn(ONE, LOW);
    expect(html).toContain('aria-label="The parts, in a single bar"');
    expect(linesOf(html)).toEqual(["Bags 100 10.0% -20 -16.7%"]);
    for (const word of ["Shoes", "560", "56.0%", "Clothes", "340", "34.0%"]) {
      expect(textOf(html)).toContain(word);
    }
    expect(textOf(html)).toMatch(/^Total 1,000 \+3.1%/);
  });

  it("with height, says them all in a table under the bar", () => {
    const html = drawn(ONE, TALL);
    expect(linesOf(html)).toEqual([
      "Shoes 560 56.0% -20 -3.4%",
      "Clothes 340 34.0% +70 +25.9%",
      "Bags 100 10.0% -20 -16.7%",
    ]);
    expect(html).toContain("data-whole");
  });

  it("draws what moved it, and nothing of before when there was none", () => {
    const html = drawn(ONE, LOW);
    expect(count(html, 'data-stretch="lost"')).toBe(2);
    expect(count(html, 'data-stretch="added"')).toBe(1);
    const plain = drawn(PLAIN, TALL);
    expect(plain).not.toMatch(/data-stretch="(lost|added)"/);
    expect(textOf(plain)).not.toMatch(/vs|Rose|Fell/);
  });

  it("is reached with the keyboard: in its list or, without it, in the stretch itself", () => {
    const alone = drawn(ONE, LOW, { showList: false });
    expect(linesOf(alone)).toEqual([]);
    expect(alone).toMatch(
      /<g[^>]*role="button"[^>]*tabindex="0"[^>]*aria-label="Bags, 100, 10.0%/i,
    );
    // What is not there any more is heard too, and there is nothing to choose in it.
    const closed = drawn({ ...ONE, whole: [[1000, 1100]] }, LOW, { showList: false });
    const gone = /<g[^>]*data-part="gone"[^>]*>/.exec(closed)?.[0];
    expect(gone).toMatch(/role="img" aria-label="No longer there, 0, -130"/);
    const listed = drawn(ONE, TALL);
    expect(listed).not.toMatch(/<g[^>]*role="button"/);
    expect(count(listed, "<button")).toBeGreaterThan(2);
  });

  it("does not split what does not add up, and says so", () => {
    const rate = measure("open", { label: "Open", agg: "avg", type: "decimal", format: "percent" });
    const html = drawn(
      {
        values: [rate],
        rows: [
          ["North", 0.9],
          ["South", 0.5],
        ],
        whole: [[0.8]],
      },
      TALL,
    );
    expect(html).not.toContain("data-strip");
    expect(textOf(html)).toMatch(/doesn’t add up across its parts/);
    expect(linesOf(html)).toHaveLength(2);
  });

  it("gathers what does not fit in a line that can be opened", () => {
    const rows = Array.from({ length: 20 }, (_, at) => [`Class ${at}`, 100 - at]);
    const html = drawn({ rows }, TALL);
    expect(linesOf(html).at(-1)).toMatch(/^Others \(\d+\)/);
    expect(html).toContain('aria-expanded="false"');
  });

  it("marks the part the page is filtered by", () => {
    const interactions = selecting({ klass: "class" }, "Clothes");
    const html = drawn(ONE, TALL, {}, { interactions });
    const pressed = [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/g)];
    expect(pressed.map(([, name]) => textOf(name ?? ""))).toContain("Clothes");
  });
});

describe("several bars", () => {
  it("say the share of the same part in each one, from the largest, and that of all of them", () => {
    const html = drawn(SEVERAL, TALL);
    expect(html).toContain('aria-label="The share of each part in each bar"');
    expect(barsOf(html)).toEqual([
      "Total 52.4% 262 -2.2 pp",
      "North 62.0% 62 +9.6 pp -4.0 pp",
      "South 60.0% 120 +7.6 pp +5.0 pp",
      "Coast 50.0% 50 -2.4 pp -5.0 pp",
      "East 30.0% 30 -22.4 pp -12.0 pp",
    ]);
  });

  it("say what stands out of them: how many are over the total, and which ones moved", () => {
    const text = textOf(drawn(SEVERAL, [900, 300]));
    expect(text).toMatch(/Rose the most South \+5.0 pp/);
    expect(text).toMatch(/Fell the most East -12.0 pp/);
    expect(text).toMatch(/Over 52.4% 2 of 4/);
  });

  it("draw what is over the total, strong, and what is missing, empty", () => {
    const html = drawn(SEVERAL, TALL);
    expect(count(html, 'data-stretch="added"')).toBe(2);
    expect(count(html, 'data-stretch="lost"')).toBe(2);
    expect(count(html, 'data-line=""')).toBe(4);
    const changed = drawn(SEVERAL, TALL, { against: "change" });
    expect(count(changed, 'data-stretch="added"')).toBe(1);
    expect(drawn(SEVERAL, TALL, { against: "none" })).not.toMatch(/data-stretch="(added|lost)"/);
  });

  it("with little height, all of them together are a figure in the title", () => {
    const html = drawn(SEVERAL, [620, 100]);
    expect(barsOf(html)[0]).toMatch(/^North/);
    expect(barsOf(html).at(-1)).toMatch(/^Others \(\d\)/);
    expect(textOf(html)).toMatch(/^Total 52.4% -2.2 pp/);
    expect(textOf(drawn(SEVERAL, [620, 100], { showTotal: false }))).not.toMatch(/^Total/);
  });

  it("say their measures with their names, in the form of each figure", () => {
    const html = drawn(MEASURES, TALL);
    expect(textOf(html)).toMatch(/In store .*Online .*By phone/);
    expect(barsOf(html)[1]).toMatch(/^North 60.0% 60/);
  });

  it("start with the part that was asked for, or the largest if it is not there", () => {
    expect(barsOf(drawn(SEVERAL, TALL, { subject: "Clothes" }))[1]).toMatch(/^East 60.0%/);
    expect(barsOf(drawn(SEVERAL, TALL, { subject: "Hats" }))[1]).toMatch(/^North 62.0%/);
  });

  it("stand when they are dates, in their order, each one touched with the keyboard", () => {
    const html = drawn(MONTHS, TALL);
    expect(html).toContain("data-standing");
    const names = [...html.matchAll(/<g[^>]*aria-label="([^"]*)"[^>]*data-bar=/g)].map(
      ([, name]) => name?.split(":")[0],
    );
    expect(names.slice(0, 3)).toEqual(["Jan", "Feb", "Mar"]);
    expect(names).toHaveLength(12);
    expect(html).toMatch(/<g[^>]*role="button"[^>]*tabindex="0"/i);
    expect(drawn(MONTHS, TALL, { orientation: "horizontal" })).not.toContain("data-standing");
    expect(drawn(SEVERAL, TALL, { orientation: "vertical" })).toContain("data-standing");
  });

  it("say it when there is nothing to draw, when they do not add up and what was left out", () => {
    const say = (given: Given) => textOf(drawn(given, TALL));
    expect(say({ ...SEVERAL, rows: [] })).toBe("There is no bar to draw.");
    expect(say({ ...SEVERAL, values: [{ ...SOLD, agg: "avg" }] })).toMatch(/doesn’t add up/);
    const [euros, pesos] = ["EUR", "CLP"].map((currency) =>
      measure(currency.toLowerCase(), { format: "currency", currency }),
    );
    if (!euros || !pesos) throw new Error("no measures");
    expect(say({ ...MEASURES, values: [euros, pesos], rows: [["North", 1, 2]] })).toMatch(
      /different currencies or units/,
    );
    const rows = [...SEVERAL.rows, ["North", "Returned", -4, 0]];
    expect(say({ ...SEVERAL, rows })).toMatch(/1 negative value is left out of every bar/);
  });

  it("never write the name a column has in the source", () => {
    const given: Given = {
      ...SEVERAL,
      category: dimension("zone_id"),
      series: dimension("class_id"),
      values: [measure("net_sales")],
    };
    for (const language of ["es", "en"] as const) {
      expect(drawn(given, TALL, {}, { language })).not.toMatch(/zone_id|class_id|net_sales/);
    }
  });

  it("mark the bar and the stretch the page is filtered by", () => {
    const html = drawn(SEVERAL, TALL, {}, { interactions: selecting({ zone: "zone" }, "Coast") });
    expect(/<tr[^>]*data-chosen=""[^>]*>.*?<\/tr>/.exec(html)?.[0]).toMatch(/Coast/);
  });

  it("say the share before the bar when it does not fit in all of them, and never half a name", () => {
    const parts = ["Shoes", "Clothes", "Bags", "Hats", "Socks", "Belts", "Gloves", "Scarves"];
    const given: Given = {
      ...SEVERAL,
      rows: ["North", "South"].flatMap((zone, at) =>
        parts.map((part, turn) => [zone, part, 20 + ((turn * 5 + at * 3) % 7), 20]),
      ),
    };
    const html = drawn(given, [420, 300]);
    expect(html).toMatch(/<td class="numeric[^>]*>\d+\.\d%<\/td>/);
    for (const part of parts) expect(textOf(html)).toContain(part);
    expect(drawn(SEVERAL, TALL)).not.toMatch(/<td class="numeric[^>]*>62\.0%<\/td>/);
  });

  it("give two names that start the same the room to be told apart", () => {
    const nameBox = (zones: readonly string[]) =>
      drawn(
        {
          ...SEVERAL,
          rows: zones.flatMap((zone) => [
            [zone, "Shoes", 60, 50],
            [zone, "Bags", 40, 50],
          ]),
        },
        [300, 300],
      ).match(/truncate (w-\d+)/)?.[1];
    expect(nameBox(["Metropolitan area", "The southern islands"])).toBe("w-24");
    expect(nameBox(["Metropolitan area east", "Metropolitan area west"])).toBe("w-36");
  });

  it("leave the figures that can be spared out before cutting a name or a bar", () => {
    const heads = (width: number) =>
      [...drawn(SEVERAL, [width, 300]).matchAll(/<th scope="col"[^>]*numeric.*?<\/th>/g)].map(
        ([head]) => textOf(head),
      );
    expect(heads(700)).toEqual(["Shoes", "vs total", "vs Jan"]);
    expect(heads(420).length).toBeLessThan(3);
    expect(heads(420).at(-1)).toBe("vs Jan");
    expect(heads(200)).toEqual([]);
  });

  it("are said in the language of whoever looks", () => {
    const html = drawn(SEVERAL, TALL, {}, { language: "es" });
    expect(html).toContain('aria-label="La parte de cada una en cada barra"');
    expect(textOf(html)).toMatch(/Más subió South/);
    expect(textOf(html)).toMatch(/vs total/);
  });

  it("call each thing as whoever made the page calls it", () => {
    const text = textOf(
      drawn(SEVERAL, [900, 300], {
        totalLabel: "Country",
        facts: [{ says: "up", name: "Star" }],
        figures: [
          { says: "value", name: "Sold" },
          { says: "whole", name: "" },
        ],
      }),
    );
    for (const word of ["Country", "Star", "Sold", "vs Country"]) expect(text).toContain(word);
    expect(text).not.toMatch(/Total|Rose/);
  });
});

it("keeps every line in the cell, in any size", () => {
  const many: Given = {
    ...SEVERAL,
    rows: Array.from({ length: 30 }, (_, at) => at).flatMap((at) => [
      [`Zone number ${at}`, "Shoes", 50 + at, 40],
      [`Zone number ${at}`, "Clothes", 50, 40],
    ]),
  };
  for (const given of [ONE, PLAIN, SEVERAL, MONTHS, MEASURES, many, { ...ONE, category: ZONE }]) {
    for (const width of [260, 380, 600, 1100]) {
      for (const height of [96, 160, 320]) {
        expect(drawn(given, [width, height]), `${width}x${height}`).not.toContain(
          "overflow-y-auto",
        );
      }
    }
  }
  expect(CLASS.label).toBe("Class");
});
