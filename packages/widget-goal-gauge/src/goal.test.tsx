/** What a goal says since version 2 (ADR 0367): along its dates, in one bar and in an arc. */
import { readFileSync } from "node:fs";
import type { WidgetColumn, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import GoalGauge from "./component";

let across = 1000;
const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
vi.mock("@mixto/widgets-kit/measured", () => ({ useHeight: () => 212 }));

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
const measure = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  label: name,
  type: "integer",
  role: "measure",
  agg: "sum",
  ...more,
});
const WHEN: WidgetColumn = { name: "when", type: "date", role: "dimension" };
const result = (
  columns: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  slots: WidgetResult["slots"],
): WidgetResult => ({
  columns,
  rows,
  slots,
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});
const month = (at: number) => `2031-${String(at + 1).padStart(2, "0")}-01`;
const dates = (values: readonly (number | null)[], more: Partial<WidgetColumn> = {}) =>
  result(
    [WHEN, measure("Trees", more)],
    values.map((value, at) => [month(at), value]),
    { axis: ["when"], value: ["Trees"] },
  );
const pair = (value: number, goal: number) =>
  result([measure("Trees"), measure("goal")], [[value, goal]], {
    value: ["Trees"],
    goal: ["goal"],
  });

function drawn(
  main: WidgetResult,
  options: Record<string, unknown> = {},
  width = 1000,
  format = "en",
): string {
  across = width;
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "goal-gauge",
    options,
    data: { main, extra: {} },
    locale: "en",
    format: {
      environment: {
        locale: format,
        words: "en",
        timeZone: "UTC",
        currency: "EUR",
        weekStart: 1,
      },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={texts}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <GoalGauge {...props} />
    </NextIntlClientProvider>,
  );
}
/** What is read of it, without what only a screen reader hears. */
const said = (...asked: Parameters<typeof drawn>): string =>
  drawn(...asked)
    .replace(/<meter[^>]*>.*?<\/meter>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");

describe("a goal along its dates", () => {
  // 100 a month for six months: 600 of 1500, and 1200 by the end of the year.
  const steady = dates([100, 100, 100, 100, 100, 100]);

  it("says how much is done, how much is missing, at how much a month, and where it ends", () => {
    const text = said(steady, { goal: 1500 });
    expect(text).toContain("Trees, up to Jun 2031 600 40.0% of 1,500");
    expect(text).toContain("900 150 per month");
    expect(text).toContain("At this pace it ends at 1,200 -300");
  });

  it("says its months in the language of the screen, with the figures of any format", () => {
    const whole = drawn(steady, { goal: 1500 }, 1000, "es-CL");
    expect(whole).toContain("Trees, up to Jun 2031");
    expect(whole).toContain("1.500");
    expect(whole).toContain("April 2031");
    const days = dates([5, 6, 7]);
    const byDay = { ...days, rows: days.rows.map((row, at) => [`2031-08-0${at + 1}`, row[1]]) };
    for (const markup of [whole, drawn(byDay, { goal: 90 }, 1000, "es-CL")]) {
      // Also in what is only read out, and in what shows when a date is pointed at.
      expect(markup).not.toMatch(/\b(ene|abr|ago|dic|enero|abril|agosto|diciembre)\b/iu);
    }
  });

  it("goes until the end of the year or only as far as its data, as it is asked", () => {
    expect(said(steady, { goal: 1500 })).toContain("Dec");
    const short = said(steady, { goal: 1500, until: "data" });
    expect(short).not.toContain("Dec");
    expect(short).not.toContain("At this pace");
  });

  it("says when it gets there, and in a limit when it goes over", () => {
    expect(said(steady, { goal: 850 })).toContain("Gets there in Sep");
    expect(said(steady, { goal: 850, target: "limit" })).toContain("Goes over in Sep");
  });

  it("says that its figures are in thousands wherever they are, and what each one is of", () => {
    const days = (more: Partial<WidgetColumn>) =>
      result(
        [WHEN, measure("Cost", more)],
        Array.from({ length: 12 }, (_, at) => [
          `2031-03-${String(at + 1).padStart(2, "0")}`,
          6000 + 500 * at,
        ]),
        { axis: ["when"], value: ["Cost"] },
      );
    const cut: number[] = [];
    for (const width of [1300, 1100, 900, 700]) {
      for (const more of [{}, { format: "currency", currency: "USD" } as const]) {
        const text = said(days(more), { goal: 250_000 }, width);
        // From 11,000 to 11,500: in thousands, nobody would know of what.
        if (!text.includes("11 11 12")) continue;
        cut.push(width);
        expect(text, `${width}`).toMatch(/thousands/i);
      }
    }
    expect(cut).toContain(1100);
  });

  it("an end of the month with less than half a week goes with the week beside it", () => {
    // March of 2031 starts on a Saturday, and its last week has one day.
    const main = result(
      [WHEN, measure("Cost")],
      Array.from({ length: 12 }, (_, at) => [`2031-03-${String(at + 1).padStart(2, "0")}`, 900]),
      { axis: ["when"], value: ["Cost"] },
    );
    for (const width of [340, 700]) {
      const text = said(main, { goal: 25_000, form: "path" }, width);
      for (const week of ["1–9", "10–16", "17–23", "24–31"]) expect(text).toContain(week);
    }
  });

  it("with a goal in each date, what is compared is the sum of all of them", () => {
    const main = result(
      [WHEN, measure("Trees"), measure("goal")],
      [100, 100, 100, null, null, null].map((value, at) => [month(at), value, 50 + at * 50]),
      { axis: ["when"], value: ["Trees"], goal: ["goal"] },
    );
    // 50 + 100 + 150 + 200 + 250 + 300.
    expect(said(main)).toContain("300 28.6% of 1,050");
  });

  it("an average is not added up: each date is looked at against the goal", () => {
    const text = said(dates([0.8, 0.92, 0.95, 0.85], { agg: "avg", format: "percent" }), {
      goal: 0.9,
    });
    expect(text).toContain("85% goal 90%");
    expect(text).toContain("2 of 4 months");
    expect(text).not.toContain("At this pace");
  });

  it("with two dates it does not guess how it ends", () => {
    expect(said(dates([100, 120]), { goal: 1500 })).not.toContain("At this pace");
  });

  it("without a goal it says what is missing, and what is done", () => {
    const text = said(steady);
    expect(text).toContain("600");
    expect(text).toContain("It needs a goal greater than zero.");
  });

  it("in a narrow card it goes in one bar, unless its dates are asked for", () => {
    expect(drawn(steady, { goal: 1500 }, 320)).not.toContain("<table");
    expect(said(steady, { goal: 1500 }, 320)).not.toContain("Apr");
    expect(said(steady, { goal: 1500, form: "path" }, 320)).toContain("Apr");
  });
});

describe("a goal in one piece", () => {
  it("names each part of the bar with how much it is", () => {
    const text = said(pair(4310, 5000));
    expect(text).toContain("So far 86.2%");
    expect(text).toContain("690");
  });

  it("is written as it came, without what a number cannot keep", () => {
    const long = result(
      [measure("Trees"), measure("goal")],
      [["4503599627370497", "9007199254740993"]],
      { value: ["Trees"], goal: ["goal"] },
    );
    for (const form of ["band", "arc"]) {
      const text = said(long, { form, abbreviate: "never" });
      expect(text).toContain("9,007,199,254,740,993");
      expect(text).not.toContain("9,007,199,254,740,992");
    }
  });

  it("is never said to be all done when it is not", () => {
    for (const form of ["band", "arc"]) {
      const text = said(pair(99_999, 100_000), { form });
      expect(text).toContain("99.9%");
      expect(text).not.toContain("100.0%");
    }
  });

  it("over the goal it says by how much, and the bar goes beyond its mark", () => {
    const text = said(pair(132, 120));
    expect(text).toContain("110.0% of 120");
    expect(text).toContain("12");
    expect(drawn(pair(132, 120))).toContain("fill-success");
    expect(drawn(pair(132, 120), { highlightReached: false })).toContain("fill-chart-1");
  });

  it("over a limit it is a problem, whatever its color", () => {
    const html = drawn(pair(132, 120), { target: "limit", highlightReached: false });
    expect(html).toContain("fill-danger");
    expect(html).not.toContain("fill-success");
  });

  it("the arc has the figure inside and, if the goal has a name, says which mark it is", () => {
    const html = said(pair(4310, 5000), { form: "arc" });
    expect(html).toContain("86.2% of 5,000");
    expect(said(pair(4310, 5000), { form: "arc", goalName: "Quota" })).toContain("Quota 5,000");
  });

  it("the thin arc with dates is of all of them and not of the first one", () => {
    const html = drawn(dates([100, 100, 100, 100]), { form: "plain", goal: 800 });
    expect(html).toContain('value="50"');
  });
});
