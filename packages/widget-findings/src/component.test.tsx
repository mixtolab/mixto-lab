import { readFileSync } from "node:fs";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Findings from "./component";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "store", type: "text", role: "dimension" },
    { name: "week", type: "date", role: "dimension" },
    { name: "sales", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "goal", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows,
  slots: { member: ["store"], axis: ["week"], value: ["sales"], goal: ["goal"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const WEEKS = ["2026-12-06", "2026-12-13", "2026-12-20"];
const weeks = (stores: Record<string, readonly number[]>) =>
  result(
    Object.entries(stores).flatMap(([store, made]) =>
      made.map((value, i) => [store, WEEKS[i], String(value), "100"]),
    ),
  );

function render(
  language: Language,
  main: WidgetResult | null,
  options: unknown = {},
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "findings",
    options,
    data: main && { main, extra: {} },
    locale: language,
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "USD", weekStart: 0 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <Findings {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) =>
  html
    .replace(/<\/(?:li|p|span|div)>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
const lines = (html: string) =>
  [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => plain(m[1] ?? ""));

describe("what happened, in words", () => {
  const stores = weeks({
    Coast: [80, 78, 72],
    North: [90, 91, 103],
    South: [120, 118, 121],
    Downtown: [101, 104, 106],
  });

  it("a line for each, with how much of its goal it made and the dates of the last week", () => {
    const problems: string[] = [];
    const html = render("en", stores, {}, problems);
    expect(plain(html)).toContain("Dec 20 – 26");
    // The dates are those of the workspace, like the rest of the page, whatever language it is read in.
    expect(plain(render("es", stores, {}, problems))).toContain("Dec 20 – 26");
    const said = lines(html);
    expect(said).toHaveLength(3);
    expect(said[0]).toMatch(/Coast had its lowest week of the last 3 72\.0%$/);
    expect(said[1]).toMatch(/North passed its goal, first time in 3 weeks 103\.0%$/);
    expect(said[2]).toMatch(/South is 3 for 3, and so is Downtown 121\.0%$/);
    expect(html).not.toContain("style=");
    expect(problems).toEqual([]);
  });

  it("says each kind of fact whole, in es and in en, without a text missing", () => {
    const problems: string[] = [];
    const every = [
      { a: [120, 121, 119] },
      { a: [90, 80, 85] },
      { a: [90, 85, 80] },
      { a: [90, 110, 120] },
      { a: [90, 120, 110] },
      { a: [110, 80, 90] },
      { a: [90, 90, 101] },
      { a: [90, 110, 95] },
      { a: [90, 80, 85], b: [90, 80, 84], c: [90, 80, 83] },
      { a: [120, 120, 120], b: [120, 120, 120], c: [120, 120, 120] },
    ];
    for (const language of ["es", "en"] as const) {
      for (const one of every) {
        for (const said of lines(render(language, weeks(one), { limit: 10 }, problems))) {
          expect(said).not.toMatch(/[{}#]|widgets\./);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("one sentence about all of them, with what is short and what the others make", () => {
    const text = (stores: Record<string, readonly number[]>) =>
      plain(render("en", weeks(stores), { look: "sentence" }));
    expect(text({ Coast: [80], North: [105], South: [110] })).toBe(
      "Coast is $20 short. The other 2, together, are $15 over.",
    );
    expect(text({ Coast: [80], North: [95] })).toBe(
      "Coast is $20 short. The other one is $5 short.",
    );
    expect(text({ Coast: [80] })).toBe("Coast is $20 short.");
    expect(text({ Coast: [120], North: [105] })).toBe(
      "All 2 reached their goal, $25 over together.",
    );
  });

  it("says when there is nothing to compare, and draws nothing without data", () => {
    const none = result([["Coast", "2026-12-20", "80", null]]);
    expect(plain(render("en", none))).toContain("Nothing here has a goal");
    expect(plain(render("en", none, { look: "sentence" }))).toContain("Nothing here has a goal");
    expect(render("en", null)).toBe("");
  });
});

describe("what is not the same thing is not subtracted (ADR 0323)", () => {
  const priced = (goalCurrency: string, rows: unknown[][]): WidgetResult => {
    const base = result(rows);
    return {
      ...base,
      columns: base.columns.map((column) =>
        column.name === "goal" ? { ...column, currency: goalCurrency } : column,
      ),
    };
  };

  it.each(["list", "sentence"])("a goal in another currency gives no figure: %s", (look) => {
    const main = priced("EUR", [["Coast", "2026-12-20", "100", "90"]]);
    for (const [language, said] of [
      ["en", "The goal is in another currency or unit, so they are not compared."],
      ["es", "La meta está en otra moneda o unidad: no se comparan."],
    ] as const) {
      const problems: string[] = [];
      expect(plain(render(language, main, { look }, problems))).toBe(said);
      expect(problems).toEqual([]);
    }
  });

  it("percentages are not added up into one sentence, and the list still says each one", () => {
    const base = result([
      ["Coast", "2026-12-20", "0.90", "0.95"],
      ["North", "2026-12-20", "0.80", "0.95"],
      ["South", "2026-12-20", "0.85", "0.95"],
    ]);
    const main: WidgetResult = {
      ...base,
      columns: base.columns.map((column) =>
        column.role === "measure" ? { ...column, format: "percent" as const } : column,
      ),
    };
    expect(plain(render("en", main, { look: "sentence" }))).toBe(
      "Percentages, averages and counts of distinct things cannot be added up, so there is no total to say. The list shows each one.",
    );
    expect(lines(render("en", main))).toHaveLength(3);
  });

  it("a member without a name and one with an empty name are two", () => {
    const main = result([
      [null, "2026-12-20", "30", "20"],
      ["", "2026-12-20", "10", "20"],
    ]);
    expect(plain(render("en", main, { look: "sentence" }))).toBe(
      "(empty text) is $10 short. The other one is $10 over.",
    );
    const said = lines(render("es", main));
    expect(said).toHaveLength(2);
    expect(said.join(" ")).toContain("(texto vacío)");
    expect(said.join(" ")).toContain("(missing)");
  });
});
