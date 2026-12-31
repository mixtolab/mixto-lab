import { createFormatter } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type CategoryLabels, categoryLabels, wrapName } from "./category-labels";
import { REST } from "./declared";

const LETTER = 7;
const LINE = 14;
const widthOf = (text: string) => text.length * LETTER;

/** An axis of `count` categories spread over a canvas, with its values at the left. */
interface Canvas {
  readonly width: number;
  readonly height?: number;
  readonly left?: number;
}

const EDGE = 8;
const placeOf = (count: number, { width, left = 40 }: Canvas) => {
  const band = (width - left - EDGE) / count;
  return (index: number) => left + band * (index + 0.5);
};

type Say = (value: unknown, index: number, extra: { leads: boolean }) => string;

const axisOf = (data: readonly unknown[], formatter?: Say, more: Record<string, unknown> = {}) => ({
  xAxis: { type: "category", data, ...(formatter ? { axisLabel: { formatter } } : {}), ...more },
});

/** What the axis ends up writing, by the place of each category. */
function written(
  labels: CategoryLabels | null,
  axis: "xAxis" | "yAxis",
  count: number,
): [number, string][] {
  const { axisLabel } = (labels?.[axis] ?? {}) as {
    axisLabel: {
      interval: number | ((index: number) => boolean);
      formatter(value: unknown, index: number): string;
    };
  };
  const { interval, formatter } = axisLabel;
  const shows = (index: number) =>
    typeof interval === "function" ? interval(index) : index % (interval + 1) === 0;
  return Array.from({ length: count }, (_, index): [number, string] => [
    index,
    formatter(null, index),
  ]).filter(([index]) => shows(index));
}

function below(option: ReturnType<typeof axisOf>, canvas: Canvas) {
  const { data } = option.xAxis;
  const positionOf = placeOf(data.length, canvas);
  const labels = categoryLabels(option, {
    positionOf,
    widthOf,
    width: canvas.width,
    height: canvas.height ?? 240,
    line: LINE,
    weekStart: 1,
  });
  const shown = written(labels, "xAxis", data.length);
  const { axisLabel } = (labels?.xAxis ?? {}) as { axisLabel: Record<string, unknown> };
  const { alignMinLabel, alignMaxLabel } = axisLabel;
  const boxes = shown.map(([index, text]) => {
    const wide = Math.max(...text.split("\n").map(widthOf));
    const at = positionOf(index);
    if (index === 0 && alignMinLabel === "left") return { left: at, right: at + wide };
    if (index === data.length - 1 && alignMaxLabel === "right")
      return { left: at - wide, right: at };
    return { left: at - wide / 2, right: at + wide / 2 };
  });
  return { texts: shown.map(([, text]) => text), places: shown.map(([index]) => index), boxes };
}

/** No name touches the next one nor leaves the canvas. */
function expectReadable({ boxes }: ReturnType<typeof below>, { width }: Canvas) {
  for (const [index, box] of boxes.entries()) {
    expect(box.left).toBeGreaterThanOrEqual(-0.01);
    expect(box.right).toBeLessThanOrEqual(width + 0.01);
    const before = boxes[index - 1];
    if (before) expect(box.left).toBeGreaterThan(before.right);
  }
}

const LONG = [
  "Reception of the sample in the central laboratory",
  "Review of identity and consent",
  "Preparation",
  "Analysis in the backup equipment",
  "Validation by a second person",
  "Report",
];

describe("the names of a category axis", () => {
  it("are written whole when they do not run into each other", () => {
    expect(below(axisOf(["ene", "feb", "mar"]), { width: 160 }).texts).toEqual([
      "ene",
      "feb",
      "mar",
    ]);
    // Each pair is measured, not each name against its stretch.
    expect(below(axisOf(["ene", "febrero 26", "mar"]), { width: 230 }).texts).toEqual([
      "ene",
      "febrero 26",
      "mar",
    ]);
  });

  it("a long one goes on in another line instead of being cut", () => {
    const canvas = { width: 760 };
    const drawn = below(axisOf(LONG), canvas);
    expect(drawn.texts.map((text) => text.replaceAll("\n", " "))).toEqual(LONG);
    expect(drawn.texts[0]).toContain("\n");
    expectReadable(drawn, canvas);
  });

  it("what is still left over is cut at its end, and all are named", () => {
    const canvas = { width: 420, height: 130 };
    const drawn = below(axisOf(LONG), canvas);
    expect(drawn.places).toEqual([0, 1, 2, 3, 4, 5]);
    for (const [index, text] of drawn.texts.entries()) {
      const name = LONG[index] ?? "";
      const said = text.replaceAll("\n", " ");
      if (said !== name) expect(name.startsWith(said.replace(/…$/, "").trimEnd())).toBe(true);
      expect(text.split("\n").length).toBeLessThanOrEqual(3);
    }
    expect(drawn.texts[0]).toMatch(/^Rece.*…$/s);
    expectReadable(drawn, canvas);
  });

  it("without room for each, one out of every few is written, with room for its words", () => {
    const names = Array.from({ length: 40 }, (_, i) => `Comuna número ${i + 1}`);
    const canvas = { width: 520 };
    const drawn = below(axisOf(names), canvas);
    expect(drawn.places.length).toBeGreaterThan(3);
    expect(drawn.texts[0]?.replaceAll("\n", " ")).toBe("Comuna número 1");
    const [first = 0, second = 0, third = 0] = drawn.places;
    expect(second - first).toBe(third - second);
    expectReadable(drawn, canvas);
  });

  it("many short ones are not cut", () => {
    const names = Array.from({ length: 40 }, (_, i) => `A${i + 1}`);
    const canvas = { width: 300 };
    const drawn = below(axisOf(names), canvas);
    expect(drawn.texts.every((text) => /^A\d+$/.test(text))).toBe(true);
    expect(drawn.texts.length).toBeGreaterThan(4);
    expectReadable(drawn, canvas);
  });

  it("a single category has the whole axis", () => {
    const canvas = { width: 340 };
    const drawn = below(axisOf([LONG[0]]), canvas);
    expect(drawn.texts[0]?.replaceAll("\n", " ")).toBe(LONG[0]);
    expectReadable(drawn, canvas);
  });

  it("measures what is written, not the data", () => {
    const drawn = below(
      axisOf([1_000_000, 2_000_000], () => "1 M"),
      { width: 110 },
    );
    expect(drawn.texts).toEqual(["1 M", "1 M"]);
  });

  it("the one that gathers the others is always named", () => {
    const names = [...Array.from({ length: 14 }, (_, i) => `Place ${i + 1}`), "Others (120)"];
    const canvas = { width: 340 };
    const rest = { [REST]: { at: 14, drawn: "figure" } };
    const drawn = below(axisOf(names, undefined, rest), canvas);
    expect(drawn.places).toContain(14);
    expect(drawn.texts.length).toBeGreaterThan(2);
    expectReadable(drawn, canvas);
  });

  it("does not touch an axis without categories nor a canvas that was not measured", () => {
    const measures = {
      positionOf: (index: number): unknown => 40 + 100 * index,
      widthOf,
      width: 700,
      height: 240,
      line: LINE,
      weekStart: 1,
    };
    const none = (option: Record<string, unknown>, more = {}) =>
      expect(categoryLabels(option, { ...measures, ...more })).toBeNull();
    none({ xAxis: { type: "time" } });
    none({ xAxis: { type: "value" }, yAxis: { type: "value" } });
    none({ xAxis: { type: "category", data: ["a", "b"], show: false } });
    none({});
    none(axisOf([]), { positionOf: () => Number.NaN });
    none(axisOf(["a", "b"]), { positionOf: () => undefined });
    none(axisOf(["a", "b"]), { positionOf: () => Number.NaN });
    none(axisOf(["a", "b"]), { positionOf: () => 40, width: 0 });
  });
});

const format = createFormatter({ locale: "es-CL", timeZone: "UTC" });
const DAY = 86_400_000;
const days = (count: number, from: string, step = 1) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(from) + index * step * DAY).toISOString().slice(0, 10),
  );
const isDay = (value: unknown) => /^\d{4}-/.test(String(value));
/** An axis as `value-format.ts` delivers it: the date that leads says the year. */
const datesOf = (values: readonly string[], more: Record<string, unknown> = {}) => {
  const all = values.filter(isDay);
  return axisOf(
    values,
    (value, _index, { leads }) =>
      isDay(value)
        ? (format.dateAxis(leads ? [value, ...all] : all, !leads)?.(value) ?? "")
        : String(value),
    more,
  );
};

describe("the dates of a category axis", () => {
  const textsOf = (values: readonly string[], canvas: Canvas) => {
    const drawn = below(datesOf(values), canvas);
    expectReadable(drawn, canvas);
    return drawn.texts;
  };

  it.each([340, 420, 480, 700, 1200])("four months of days at %i px say each month", (width) => {
    expect(textsOf(days(120, "2026-07-01"), { width })).toEqual(
      width < 1200
        ? ["1 jul 2026", "1 ago", "1 sept", "1 oct"]
        : expect.arrayContaining(["6 jul 2026", "13 jul"]),
    );
  });

  it("the last one is not cut at the edge", () => {
    // 25 October is the last day: with one out of every few, its name went off the canvas.
    for (let width = 300; width <= 900; width += 20) {
      textsOf(days(117, "2026-07-01"), { width });
      textsOf(days(30, "2026-07-01"), { width });
      textsOf(days(7, "2026-07-01"), { width });
    }
  });

  it("each length of time has its own marks", () => {
    expect(textsOf(days(31, "2026-07-01"), { width: 520 }).slice(0, 3)).toEqual([
      "1 jul 2026",
      "6 jul",
      "13 jul",
    ]);
    expect(textsOf(days(14, "2026-07-01"), { width: 520 }).slice(0, 3)).toEqual([
      "1 jul 2026",
      "3 jul",
      "5 jul",
    ]);
    expect(textsOf(days(62, "2026-07-01"), { width: 640 }).slice(0, 3)).toEqual([
      "6 jul 2026",
      "13 jul",
      "20 jul",
    ]);
    expect(textsOf(days(365, "2026-01-01"), { width: 340 })).toEqual([
      "1 ene 2026",
      "1 abr",
      "1 jul",
      "1 oct",
    ]);
  });

  it("the week starts on the day of the workspace", () => {
    const measures = {
      positionOf: placeOf(62, { width: 640 }),
      widthOf,
      width: 640,
      height: 240,
      line: LINE,
      weekStart: 7,
    };
    const labels = categoryLabels(datesOf(days(62, "2026-07-01")), measures);
    // 5 July 2026 is a Sunday.
    expect(written(labels, "xAxis", 62)[0]?.[1]).toBe("5 jul 2026");
  });

  it("a year is said by the first one that is written", () => {
    const texts = textsOf(days(62, "2026-07-01"), { width: 640 });
    expect(texts.filter((text) => text.includes("2026"))).toEqual([texts[0]]);
  });

  it("backwards and with days missing they are still starts", () => {
    const some = days(120, "2026-07-01").filter((_, index) => index % 9 !== 0);
    expect(textsOf(some, { width: 480 }).slice(1)).toEqual(["1 ago", "1 sept", "1 oct"]);
    const back = days(120, "2026-07-01").reverse();
    const texts = textsOf(back, { width: 480 });
    expect(texts.length).toBeGreaterThanOrEqual(3);
  });

  it("a date that does not fit is not cut", () => {
    const texts = textsOf(days(3, "2026-07-01"), { width: 120 });
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.join("")).not.toContain("…");
  });

  it("a row without a date does not take the starts away", () => {
    const values = [...days(120, "2026-07-01"), "-"];
    expect(textsOf(values, { width: 480 })).toEqual(["1 jul 2026", "1 ago", "1 sept", "1 oct"]);
  });
});

describe("the names beside bars that lie", () => {
  const aside = (names: readonly string[], { width, height = 240 }: Canvas) => {
    const band = height / names.length;
    return written(
      categoryLabels(
        { yAxis: { type: "category", data: names } },
        {
          positionOf: (index) => band * (index + 0.5),
          widthOf,
          width,
          height,
          line: LINE,
          weekStart: 1,
        },
      ),
      "yAxis",
      names.length,
    );
  };

  it("a long one goes on in another line and keeps its start", () => {
    const texts = aside(LONG, { width: 520 }).map(([, text]) => text);
    expect(texts.map((text) => text.replaceAll("\n", " "))).toEqual(LONG);
    for (const text of texts) {
      for (const line of text.split("\n")) expect(widthOf(line)).toBeLessThanOrEqual(520 * 0.4);
    }
  });

  it("if it does not fit even so, it is cut at its end", () => {
    const [first] = aside(LONG, { width: 240, height: 180 });
    expect(first?.[1]).toMatch(/^Reception.*…$/s);
  });

  it("with many, one out of every few is written", () => {
    const names = Array.from({ length: 40 }, (_, i) => `Comuna ${i + 1}`);
    const places = aside(names, { width: 420, height: 240 }).map(([index]) => index);
    expect(places.length).toBeLessThan(20);
    expect((places[1] ?? 0) * (240 / 40)).toBeGreaterThanOrEqual(LINE);
  });
});

describe("a name in several lines", () => {
  it("is not touched if it fits, and only its end is lost if it does not", () => {
    expect(wrapName("Whole", 100, 3, widthOf)).toBe("Whole");
    expect(wrapName("one two three", 7 * 7, 3, widthOf)).toBe("one two\nthree");
    expect(wrapName("one two three four five", 7 * 7, 2, widthOf)).toBe("one two\nthree…");
    expect(wrapName("Unbreakablename and more", 7 * 7, 3, widthOf)).toBe("Unbrea…");
    expect(wrapName("", 7, 3, widthOf)).toBe("");
  });
});
