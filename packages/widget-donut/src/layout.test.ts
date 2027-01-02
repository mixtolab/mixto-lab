/** How the donut takes its room, and what leaves first when it does not fit (ADR 0405). */

import { planned } from "@mixto/widgets-kit/parts/columns";
import { dimension, type Given, measure, roomOf, saying } from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it } from "vitest";
import { type Layout, layoutOf } from "./layout";
import { readOptions } from "./options";

interface Seen extends Layout {
  readonly keys: readonly string[];
}
function laid(
  given: Given,
  [width, height]: readonly [number, number],
  options: Readonly<Record<string, unknown>> = {},
  more: { open?: boolean; chosenPart?: string } = {},
): Seen {
  const { reading, chosen, say } = saying(given, options, readOptions);
  const room = roomOf(width, height);
  const lines = [...reading.parts, ...reading.below, reading.rest, reading.gone].filter(
    (part) => part !== null,
  );
  const layout = layoutOf({
    reading,
    chosen,
    say,
    room,
    unit: 4,
    choices: planned(chosen.columns, lines, say, room.letters, 4),
    order: chosen.order,
    open: more.open ?? false,
    chosenPart: more.chosenPart ?? null,
  });
  return { ...layout, keys: layout.columns.map(({ key }) => key) };
}

const named = (count: number, name = (at: number) => `Branch ${at + 1}`) =>
  Array.from({ length: count }, (_, at) => [name(at), 1000 - at * 37, 900 - at * 20]);
const FIVE: Given = { compared: true, rows: named(5) };
const PLAIN: Given = { rows: named(5) };

describe("the room of a donut", () => {
  it("is for the hoop and its table, side by side, as soon as both fit", () => {
    const seen = laid(FIVE, [620, 210]);
    expect(seen).toMatchObject({ mode: "beside", headed: true, scrolls: false, innerAt: null });
    expect(seen.hoop.form).toBe("donut");
    expect(seen.hoop.height).toBeLessThanOrEqual(210);
    expect(seen.keys).toEqual(["value", "share", "change", "percent"]);
    expect(seen.shown).toHaveLength(5);
  });

  it("is for half a hoop when the cell is low: a whole one would leave no room in its middle", () => {
    for (const height of [80, 94, 110]) {
      const seen = laid(FIVE, [460, height]);
      const whole = laid(FIVE, [460, height], { shape: "donut" });
      expect(seen.hoop.form, `${height}`).toBe("half");
      expect(seen.hoop.height).toBeLessThanOrEqual(height);
      expect(seen.hoop.hole).toBeGreaterThan(whole.hoop.hole);
      expect(seen.scrolls).toBe(false);
    }
    // Where its table leaves it no more width than height, half of it gains nothing.
    for (const height of [140, 200]) {
      expect(laid(FIVE, [460, height]).hoop.form, `${height}`).toBe("donut");
    }
    expect(laid(FIVE, [460, 110], { shape: "donut" }).hoop.form).toBe("donut");
  });

  it("has no column without anything to say: with nothing to compare, two are enough", () => {
    for (const size of [
      [900, 220],
      [460, 110],
      [320, 300],
    ] as const) {
      expect(laid(PLAIN, size).keys).toEqual(["value", "share"]);
    }
    const all = ["value", "before", "share", "change", "percent"].map((says) => ({ says }));
    expect(laid(PLAIN, [900, 220], { columns: all }).keys).toEqual(["value", "share"]);
  });

  it("leaves without what another column says before cutting a name", () => {
    const rows = named(4, (at) => `The library of the neighbourhood ${at + 1}`);
    const long = { ...FIVE, rows };
    expect(laid(long, [900, 220]).keys).toContain("percent");
    expect(laid(long, [480, 220]).keys).toEqual(["value", "change"]);
    // On a phone the names take two lines before what changed goes out.
    expect(laid(long, [320, 300]).keys).toEqual(["value", "change"]);
    expect(laid(long, [230, 300]).keys).toEqual(["value"]);
  });

  it("counts the names in two lines: none is written outside the cell", () => {
    const rows = named(7, (at) => `The library of the neighbourhood of the harbour ${at + 1}`);
    for (const height of [120, 160, 220, 300]) {
      const seen = laid({ compared: true, rows }, [480, height]);
      expect(seen.scrolls, `${height}`).toBe(false);
      expect(seen.shown.length).toBeGreaterThan(1);
    }
  });

  it("gathers the smallest when their lines do not fit, and opens them when asked", () => {
    const many: Given = { compared: true, rows: named(20) };
    const seen = laid(many, [520, 200]);
    expect(seen.scrolls).toBe(false);
    expect(seen.shown.at(-1)).toMatchObject({ kind: "rest", count: seen.hidden.length });
    expect(seen.shown.length - 1 + seen.hidden.length).toBe(20);
    const opened = laid(many, [520, 200], {}, { open: true });
    expect(opened.hidden).toEqual([]);
    expect(opened.scrolls).toBe(true);
  });

  it("goes on beside the table, when it is wide, with what did not fit in it", () => {
    const seen = laid({ compared: true, rows: named(11) }, [1100, 190]);
    expect(seen.mode).toBe("wide");
    expect(seen.first).toBeLessThan(seen.shown.length);
    expect(seen.scrolls).toBe(false);
  });

  it("goes over the table on a phone only when the names are long: beside it more lines fit", () => {
    const beside = laid(FIVE, [370, 320]);
    expect(beside).toMatchObject({ mode: "tight", factsAt: "under" });
    expect(beside.keys).toContain("change");
    expect(beside.factsFit).toBeGreaterThan(1);
    const long = named(5, (at) => `The library of the neighbourhood ${at + 1}`);
    const over = laid({ compared: true, rows: long }, [370, 320]);
    expect(over).toMatchObject({ mode: "over", factsAt: "beside" });
    expect(laid(FIVE, [370, 90])).toMatchObject({ mode: "tight", hoop: { form: "half" } });
    // Where there is no room under it, what stands out goes in the line of the title.
    expect(laid(FIVE, [370, 90]).factsAt).toBe("title");
  });

  it("takes the whole width of a narrow and tall cell, and says what stands out under it", () => {
    const three: Given = { compared: true, rows: FIVE.rows.slice(0, 3) };
    const alone = laid(three, [228, 360]);
    expect(alone).toMatchObject({ mode: "over", factsAt: "under", scrolls: false });
    expect(alone.hoop.width).toBeGreaterThan(160);
    // With many lines there is no room for that: it goes back to the side, with what fits beside it.
    const many = laid({ compared: true, rows: named(8, (at) => `Genre ${at + 1}`) }, [228, 340]);
    expect(many).toMatchObject({ mode: "over", factsAt: "beside", scrolls: false });
    expect(many.factsFit * 42).toBeLessThanOrEqual(many.hoop.height + 8);
    // A whole circle has no middle, and its total keeps a place.
    expect(laid(three, [228, 330], { shape: "pie" }).factsFit).toBeGreaterThanOrEqual(1);
  });

  it("does not break a name for a hoop: in a small cell half of one goes over them", () => {
    const given: Given = {
      compared: true,
      rows: [
        ["Neighbour", 5_000_000, 4_400_000],
        ["Central", 4_100_000, 3_500_000],
        ["Mobile", 940_500, 933_000],
      ],
    };
    const seen = laid(given, [228, 180]);
    expect(seen).toMatchObject({ mode: "over", cuts: false, hoop: { form: "half" } });
    // Whoever wants a whole one has it, as large as the names leave it.
    const whole = laid(given, [228, 180], { shape: "donut" });
    expect(whole).toMatchObject({ cuts: false, hoop: { form: "donut" } });
  });

  it("is a hoop where the whole can be read, before a column another one already says", () => {
    const seen = laid({ compared: true, rows: [["Mobile", 940_500, 933_000]] }, [400, 170]);
    expect(seen.hoop.width).toBeGreaterThanOrEqual(104);
    expect(seen.keys).toEqual(["value", "change"]);
  });

  it("leaves the names of both tables their words, in every width", () => {
    const inside: Given = {
      compared: true,
      within: dimension("age", { label: "Age" }),
      rows: ["Novels", "Science", "Children"].flatMap((genre, x) =>
        ["To 12", "13 to 17", "60 and over"].map((age, y) => [genre, age, 2000 - 90 * x - y, 1800]),
      ),
    };
    const { row } = roomOf(0, 0).letters;
    for (let width = 740; width < 1000; width += 7) {
      const { columns, hoop, innerAt } = laid(inside, [width, 220]);
      expect(innerAt).toBe("beside");
      // The cell, without the hoop nor what goes between the three: each table has half of it.
      const each = (width - 14 - hoop.width - 2 * 20) / 2;
      const name = each - 14 - 6 - 22 - columns.reduce((sum, one) => sum + one.width + 10, 0);
      expect(name, `${width}`).toBeGreaterThanOrEqual(row.widthOf("Children"));
    }
  });

  it("writes the number of lines that was chosen, even when more fit", () => {
    const seen = laid(FIVE, [620, 260], { maxParts: 3 });
    expect(seen.shown).toHaveLength(3);
    expect(seen.hidden).toHaveLength(3);
  });

  it("without its table, is all for the hoop", () => {
    const seen = laid(FIVE, [500, 260], { showList: false });
    expect(seen.mode).toBe("alone");
    // The largest size of the theme that fits in it.
    expect(seen.hoop.width).toBe(256);
    expect(seen.hoop.box).toBe("w-64");
  });
});

describe("what is inside the parts", () => {
  const inside: Given = {
    compared: true,
    within: dimension("genre", { label: "Genre" }),
    rows: ["North", "South"].flatMap((branch, x) =>
      ["Novels", "Comics", "Maps", "Films"].map((genre, y) => [
        branch,
        genre,
        100 + 40 * x + 11 * y,
        120 + 30 * x - 4 * y,
      ]),
    ),
  };

  it("goes in a third column when there is one, under the table when it is tall, and nowhere else", () => {
    expect(laid(inside, [1000, 220])).toMatchObject({ innerAt: "beside", mode: "wide" });
    const below = laid(inside, [560, 300]);
    expect(below.innerAt).toBe("below");
    expect(below.inner.length).toBeGreaterThan(1);
    expect(below.scrolls).toBe(false);
    expect(laid(inside, [560, 110]).innerAt).toBeNull();
    expect(laid(inside, [1000, 220], { showWithin: false }).innerAt).toBeNull();
  });

  it("is of the part that was chosen", () => {
    const { reading } = saying(inside);
    const part = reading.parts[0]?.key ?? "";
    const seen = laid(inside, [1000, 220], {}, { chosenPart: part });
    expect(seen.inner.every(({ of }) => of === part)).toBe(true);
    expect(seen.says).toBe(false);
    expect(laid(inside, [1000, 220]).says).toBe(true);
  });
});

it("nothing breaks from the smallest cell to the largest, with any data", () => {
  const rate = measure("open", { agg: "avg", type: "decimal", format: "percent" });
  const given: readonly Given[] = [
    FIVE,
    PLAIN,
    { rows: [["Only", 3]] },
    { compared: true, rows: [["Only", 3, 9]], whole: [3, 12] },
    { value: rate, rows: named(4).map(([name]) => [name, 0.4]), whole: [0.5] },
    {
      rows: [
        ["Sold", 80],
        ["Returned", -30],
        ["Lost", -4],
      ],
    },
    { compared: true, rows: [["New", 5, null]], whole: [5, 0] },
  ];
  for (const one of given) {
    for (const width of [150, 320, 460, 760, 1400]) {
      for (const height of [80, 110, 150, 240, 420]) {
        for (const shape of ["auto", "donut", "half", "pie"]) {
          const seen = laid(one, [width, height], { shape });
          const drawn = JSON.stringify(seen.hoop);
          expect(drawn, `${width}×${height} ${shape}`).not.toMatch(/NaN|Infinity/);
          expect(seen.hoop.width).toBeGreaterThan(0);
          expect(seen.hoop.height, `${width}×${height} ${shape}`).toBeLessThanOrEqual(height + 4);
          expect(seen.shown.length).toBeGreaterThan(0);
        }
      }
    }
  }
});
