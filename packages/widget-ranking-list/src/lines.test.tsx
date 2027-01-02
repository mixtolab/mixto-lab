/** The lines of a ranking (version 4, ADR 0366), with data about different things. */
import { readFileSync } from "node:fs";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RankingList from "./component";

type Language = "es" | "en";
const messages = (language: Language) =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const measure = (more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name: "loans",
  label: "Loans",
  type: "integer",
  role: "measure",
  agg: "sum",
  ...more,
});
/** Loans of made-up libraries, as they come: in no order. */
const libraries = (
  more: Partial<WidgetResult> = {},
  column: Partial<WidgetColumn> = {},
): WidgetResult => ({
  columns: [{ name: "library", type: "text", role: "dimension" }, measure(column)],
  rows: [
    ["Harbour", 300],
    ["Central", 600],
    ["Mobile", 100],
  ],
  slots: { label: ["library"], value: ["loans"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
  ...more,
});
const against = (
  values: readonly (number | null)[],
  inProgress = false,
): Partial<WidgetResult> => ({
  comparison: {
    measures: ["loans"],
    values: values.map((value) => [value]),
    against: { kind: "previous_period" },
    periods: {
      current: { from: "2031-02-01", to: "2031-02-28" },
      comparison: { from: "2031-01-01", to: "2031-01-31" },
      inProgress,
    },
  },
});

function draw(main: WidgetResult, options: unknown = {}, language: Language = "en"): string {
  const problems: string[] = [];
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <RankingList
        id="a"
        type="ranking-list"
        options={options}
        data={{ main, extra: {} }}
        locale={language}
        format={{
          environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
          reasonText: (reason) => `(${reason})`,
        }}
        areas={{}}
      />
    </NextIntlClientProvider>,
  );
  expect(problems).toEqual([]);
  return html.replace(/\s/g, " ");
}
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const rows = (html: string) =>
  [...html.matchAll(/<tr data-enter="row".*?<\/tr>/g)]
    .filter(([row]) => !row.includes("data-half"))
    .map(([row]) => plain(row));

describe("the lines of a ranking", () => {
  it("go from the highest, whatever the order they arrive in, unless asked otherwise", () => {
    expect(rows(draw(libraries()))).toEqual([
      "1 Central 600 60,0 %",
      "2 Harbour 300 30,0 %",
      "3 Mobile 100 10,0 %",
    ]);
    const first = (options: unknown) => rows(draw(libraries(), options))[0];
    expect(first({ order: "lowest" })).toContain("Mobile");
    expect(first({ order: "given" })).toContain("Harbour");
  });

  it("keep the order they arrive in when not all of them did", () => {
    // The highest of these three may not be the highest of the nine.
    expect(rows(draw(libraries({ rowsBeforeLimit: 9 })))[0]).toContain("Harbour");
  });

  it("move each comparison with its own line", () => {
    const html = draw(libraries(against([150, 1200, 100])));
    expect(rows(html)[0]).toContain("Central 600 -50,0 %");
    expect(rows(html)[1]).toContain("Harbour 300 +100,0 %");
    expect(rows(html)[2]).toContain("Mobile 100 0,0 %");
  });

  it("say which ones make half, and draw it under the last of them", () => {
    const html = draw(libraries());
    expect(plain(html)).toContain("Half of it comes from 1 of 3");
    // Of the table: the names are also in what is measured, out of sight.
    const table = html.slice(html.indexOf("<table"));
    expect(table.indexOf("data-half")).toBeGreaterThan(table.indexOf("Central"));
    expect(table.indexOf("data-half")).toBeLessThan(table.indexOf("Harbour"));
    expect(draw(libraries(), { showHalf: false })).not.toContain("data-half");
  });

  it("say something else of what cannot be added up", () => {
    const html = draw(libraries({}, { agg: "avg" }));
    expect(plain(html)).toContain("Highest in Loans Central");
    expect(plain(html)).toContain("Lowest in Loans Mobile");
    expect(html).not.toContain("data-total");
    expect(html).not.toContain("data-half");
  });

  it("add up those that are not seen, and what is seen and what is not makes the total", () => {
    const many = Array.from({ length: 6 }, (_, at) => [`Room ${at}`, 60 - at * 10]);
    const html = draw(libraries({ rows: many, rowsBeforeLimit: 6 }), { limit: 3 });
    expect(rows(html)).toHaveLength(3);
    expect(html).toMatch(/data-rest=""/);
    expect(plain(html)).toContain("3 more See all 60 28,6 % Total 210 100,0 %");
  });

  it("only judge a change if whoever builds the page said which way is good", () => {
    const compared = libraries(against([150, 1200, 100]));
    expect(draw(compared)).not.toMatch(/text-(success|danger)/);
    const judged = draw(compared, { goodWhen: "down" });
    expect(rows(judged)[1]).toContain("+100,0 % worse");
    // A period that is not over is compared with one that is: nothing is good or bad yet.
    expect(draw(libraries(against([150, 1200, 100], true)), { goodWhen: "down" })).not.toMatch(
      /text-(success|danger)/,
    );
  });

  it("are the same in both languages, with the numbers of the workspace", () => {
    const html = draw(libraries(), {}, "es");
    expect(rows(html)[0]).toBe("1 Central 600 60,0 %");
    expect(plain(html)).toContain("La mitad la hacen 1 de 3");
  });

  it("draw nothing broken without rows, with one, or without any value", () => {
    expect(rows(draw(libraries({ rows: [], rowsBeforeLimit: 0 })))).toEqual([]);
    const one = draw(libraries({ rows: [["Central", 12]], rowsBeforeLimit: 1 }));
    expect(rows(one)).toEqual(["1 Central 12 100,0 %"]);
    expect(one).not.toContain("data-half");
    const none = draw(libraries({ rows: [["Central", null]], rowsBeforeLimit: 1 }));
    expect(none).not.toMatch(/NaN|Infinity|undefined/);
  });
});

it("writes the figures of its names with the same decimals, which are read as a column (ADR 0474)", () => {
  const rates = [
    ["Harbour", 1.1],
    ["Central", 0.979],
    ["Mobile", 1.23],
  ];
  const html = draw(libraries({ rows: rates }, { type: "decimal", agg: "avg", divided: true }));
  for (const figure of ["1,10", "0,98", "1,23"]) expect(html).toContain(figure);
  expect(html).not.toContain("0,979");
});
