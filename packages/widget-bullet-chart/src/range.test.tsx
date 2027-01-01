/** What a person reads of a figure in its range, in each of its forms (ADR 0376). */
import { readFileSync } from "node:fs";
import type { WidgetColumn, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BulletChart from "./component";

let across = 900;
const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});

// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
vi.mock("@mixto/widgets-kit/measured", () => ({ useHeight: () => 212, useWidth: () => 320 }));

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
const measure = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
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
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots,
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});

const day = (at: number) => new Date(Date.UTC(2031, 9, 1 + at)).toISOString().slice(0, 10);
const ZONES = [
  { name: "Normal", from: null, is: "good" },
  { name: "Slow", from: 30, is: "watch" },
  { name: "Critical", from: 45, is: "bad" },
];
const WAITED = [24, 33, 41, 28, null, 34, 52, 38];
const WAIT = measure("read", { label: "Wait", agg: "avg", unit: "min" });
const waited = result(
  [WHEN, WAIT],
  WAITED.map((read, at) => [day(at), read]),
  { axis: ["when"], value: ["read"] },
);

function draw(
  main: WidgetResult,
  options: Readonly<Record<string, unknown>> = { zones: ZONES },
  format = "en",
) {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "bullet-chart",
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
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={texts}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <BulletChart {...props} />
    </NextIntlClientProvider>,
  );
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
  return { html, text };
}

beforeEach(() => {
  across = 900;
});

describe("along its dates", () => {
  it("says where it is, how much to get back, since when and how many dates it was out", () => {
    const { text } = draw(waited);
    expect(text).toContain("38 min: Slow.");
    expect(text).toContain("To get back to Normal Down 8 min out for 3 days");
    expect(text).toContain("Out of Normal 5 of 7 days");
  });

  it("under each date, how far out it was; the ones in their range say nothing", () => {
    const { html } = draw(waited);
    const row = html.slice(html.lastIndexOf("Out of Normal"));
    expect([...row.matchAll(/>([+-]\d+)</g)].map(([, one]) => one)).toEqual([
      "+3",
      "+11",
      "+4",
      "+22",
      "+8",
    ]);
  });

  it("in a narrow card they become a strip, with the last figure on a scale", () => {
    across = 320;
    const { html, text } = draw(waited);
    expect(html).not.toContain("<table");
    expect(text).toContain("5 of 7 out");
    expect(html).toContain('aria-label="In which zone each day was"');
  });

  it("says its dates in the language of the screen, with the figures of any format", () => {
    const along = (type: "date" | "datetime", keys: readonly string[]) =>
      result(
        [
          { ...WHEN, type },
          { ...WAIT, type: "decimal" },
        ],
        keys.map((key, at) => [key, [24.5, 33.5, 41.5, 38.5][at] ?? null]),
        { axis: ["when"], value: ["read"] },
      );
    const days = along("date", ["2031-07-31", "2031-08-01", "2031-08-02", "2031-08-03"]);
    const months = along("date", ["2031-01-01", "2031-02-01", "2031-03-01", "2031-04-01"]);
    const hours = along("datetime", [
      "2031-08-01T22:00:00Z",
      "2031-08-01T23:00:00Z",
      "2031-08-02T00:00:00Z",
      "2031-08-02T01:00:00Z",
    ]);
    for (const [main, width, month] of [
      [days, 900, "Aug"],
      [days, 320, "Aug"],
      [months, 900, "Apr"],
      [months, 320, "Apr"],
      // In a strip there is only room for the first hour and the last one.
      [hours, 900, "Aug"],
      [hours, 320, ""],
    ] as const) {
      across = width;
      const { html, text } = draw(main, { zones: ZONES }, "es-CL");
      expect(text).toContain("38,5");
      expect(html).toContain(month);
      // «Ago», «abr» and «ene» are only of the other language.
      expect(html).not.toMatch(/\b(ene|abr|ago|enero|abril|agosto|julio)\b/iu);
    }
  });

  it("under the first hour of each day goes its day, and under the first month of each year its year", () => {
    const along = (type: "date" | "datetime", keys: readonly string[]) =>
      result(
        [{ ...WHEN, type }, WAIT],
        keys.map((key, at) => [key, 30 + at]),
        { axis: ["when"], value: ["read"] },
      );
    const head = (main: WidgetResult) => draw(main).html.split("</thead>")[0] ?? "";
    const hours = head(along("datetime", ["2031-08-01T23:00:00Z", "2031-08-02T00:00:00Z"]));
    expect(hours).toContain(">Aug 1<");
    expect(hours).toContain(">Aug 2<");
    const months = head(along("date", ["2031-11-01", "2031-12-01", "2032-01-01"]));
    expect(months).toContain(">2031<");
    expect(months).toContain(">2032<");
  });

  it("without a range it is drawn, and says what is missing", () => {
    const { html, text } = draw(waited, {});
    expect(text).toContain("It has not been said what its range is.");
    expect(text).not.toContain("Out of");
    expect(html).toContain("<table");
  });

  it("in percent, the distance is said in points", () => {
    const share = result(
      [WHEN, measure("read", { type: "decimal", format: "percent", agg: "avg" })],
      [0.93, 0.95, 0.77].map((read, at) => [`2031-0${at + 1}-01`, read]),
      { axis: ["when"], value: ["read"] },
    );
    const zones = [
      { name: "Poor", from: null, is: "bad" },
      { name: "Good", from: 0.9, is: "good" },
    ];
    expect(draw(share, { zones }).text).toContain("Up 13.0 points");
  });
});

describe("a single figure", () => {
  const one = (value: number) =>
    result([measure("read", { label: "Lasts", type: "decimal" })], [[value]], { value: ["read"] });
  const zones = [
    { name: "", from: null, is: "bad" },
    { name: "", from: 3, is: "watch" },
    { name: "", from: 5, is: "good" },
    { name: "", from: 10, is: "watch" },
  ];

  it("goes on a scale, and the zones without a name take one by their side of the good one", () => {
    const { text } = draw(one(4.2), { zones });
    expect(text).toContain("4.2: Low.");
    expect(text).toContain("To get back in range Up 0.8");
    expect(draw(one(2), { zones }).text).toContain("2: Very low.");
    expect(draw(one(12), { zones }).text).toContain("12: High.");
  });

  it("where it has to be, there is nothing to get back from", () => {
    const { html, text } = draw(one(7), { zones });
    expect(text).toContain("7: In range.");
    expect(text).not.toContain("To get back");
    expect(html).not.toContain("danger");
  });

  it("red is only for what is out, and whoever builds the page may not want it", () => {
    for (const main of [one(4.2), waited]) {
      for (const given of [ZONES, zones]) {
        const options = { zones: given, tint: "all" };
        expect(draw(main, options).html).toMatch(/danger|trend-down/);
        expect(draw(main, { ...options, redOut: false }).html).not.toMatch(/danger|trend-down/);
      }
    }
  });
});

describe("several at once", () => {
  const NAME: WidgetColumn = { name: "thing", label: "Test", type: "text", role: "dimension" };
  const several = result(
    [NAME, measure("read"), measure("low"), measure("high")],
    [
      ["Potassium", 4, 3, 5],
      ["Glucose", 112, 70, 100],
      ["Iron", 40, 60, 170],
      ["Cholesterol", 190, null, 200],
    ],
    { label: ["thing"], value: ["read"], ranges: ["low", "high"] },
  );
  const names = (html: string) =>
    [...html.matchAll(/<th scope="row"[^>]*>([^<]*)</g)].map(([, name]) => name);

  it("each one with its range and what it takes to get back, the furthest first", () => {
    const { html, text } = draw(several, {});
    expect(names(html)).toEqual(["Glucose", "Iron", "Potassium", "Cholesterol"]);
    expect(text).toContain("Out of range 2 of 4");
    expect(text).toContain("Furthest from its range Glucose +12");
    expect(text).toContain("Glucose 112 High 70 – 100 -12");
    expect(text).toContain("up to 200");
    expect(html.match(/data-out=/g)).toHaveLength(2);
  });

  it("only those asked for, and the rest behind a button", () => {
    expect(names(draw(several, { shown: "out" }).html)).toEqual(["Glucose", "Iron"]);
    const { html, text } = draw(several, { limit: 1 });
    expect(names(html)).toEqual(["Glucose"]);
    expect(text).toContain("3 more See all");
  });

  it("if all of them are fine and only the others are asked for, it says so", () => {
    const fine = { ...several, rows: [["Potassium", 4, 3, 5]] };
    expect(draw(fine, { shown: "out" }).text).toContain("Everything is in its range.");
  });
});

describe("the bullet made before", () => {
  it("takes the zones by hand as its background, with what each one means", () => {
    const main = result([measure("read")], [[38]], { value: ["read"] });
    const { html } = draw(main, { form: "plain", zones: ZONES });
    // From 0 to 60: the last zone takes as much as the one before it.
    expect(
      [...html.matchAll(/<path d="M[\d.]+ 0H([\d.]+)V12[^>]*class="([^"]*)"/g)].map((one) =>
        one.slice(1),
      ),
    ).toEqual([
      ["50", "fill-chart-sequential-1"],
      ["75", "fill-chart-sequential-2"],
      ["100", "fill-chart-sequential-3"],
    ]);
    expect(html).toContain("Zone: Slow.");
  });
});
