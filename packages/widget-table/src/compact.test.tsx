/** The compact look as the server sends it (ADR 0450): what has to be measured comes afterwards. */
import { readFileSync } from "node:fs";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { initialsOf } from "./cell";
import Table from "./component";
import { DEFAULT_OPTIONS } from "./options";

const messages = (language: "es" | "en"): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const measure = (name: string) =>
  ({ name, type: "integer", role: "measure", agg: "sum" }) as WidgetResult["columns"][number];
const PERIODS = {
  current: { from: "2031-03-01", to: "2031-03-31" },
  comparison: { from: "2030-03-01", to: "2030-03-31" },
  inProgress: false,
};
/** Three branches against a year before; the last one did not exist then. */
const branches = (given: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [{ name: "branch", type: "text", role: "dimension" }, measure("loans"), measure("goal")],
  rows: [
    ["North Hill", 1500, 1600],
    ["South Bay", 900, 800],
    ["Harbour", -20, null],
  ],
  slots: { columns: ["branch", "loans", "goal"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
  comparison: {
    measures: ["loans", "goal"],
    values: [
      [1000, 1000],
      [1000, 800],
      [null, null],
    ],
    against: { kind: "previous_year" },
    periods: PERIODS,
  },
  ...given,
});
const totals: WidgetResult = {
  columns: [measure("loans")],
  rows: [[2380]],
  slots: { values: ["loans"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};

function render(
  main: WidgetResult,
  options: Record<string, unknown> = {},
  {
    extra = {},
    wholes,
    interactions,
    language = "en",
  }: {
    extra?: Record<string, WidgetResult>;
    wholes?: Record<string, WidgetResult | null>;
    interactions?: WidgetInteractions;
    language?: "es" | "en";
  } = {},
) {
  const problems: string[] = [];
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "table",
    options,
    data: { main, extra, ...(wholes === undefined ? {} : { wholes }) },
    locale: language,
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    interactions,
  };
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <Table {...props} />
    </NextIntlClientProvider>,
  );
  expect(problems).toEqual([]);
  return html;
}
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const rowsOf = (html: string, kind = "row") =>
  [...html.matchAll(new RegExp(`<tr[^>]*data-${kind}=.*?</tr>`, "g"))].map(([row]) => text(row));

describe("the compact look", () => {
  it("is the one of a new table, and goes without any width from the server", () => {
    expect(DEFAULT_OPTIONS.look).toBe("compact");
    const html = render(branches());
    expect(html).toContain('data-look="compact"');
    // The policy of the page drops a style attribute that comes written (ADR 0173).
    expect(html).not.toContain("style=");
  });

  it("says beside each figure how much it changed, and a dash where there is nothing", () => {
    const [north, , harbour] = rowsOf(render(branches()));
    expect(north).toMatch(/^NH North Hill 1,500 .*\+50\.0%.* 1,600 .*\+60\.0%/);
    expect(harbour).toMatch(/^HA Harbour -20 – /);
    // The missing figure says it in words to whoever does not see it.
    expect(harbour).toContain("(missing)");
  });

  it.each(["compact", "lines", "plain"])(
    "says once, by saying nothing, that a whole column has nothing to compare with (%s)",
    (look) => {
      const comparison = branches().comparison;
      if (!comparison || "failed" in comparison) throw new Error("It compares");
      const noGoal = branches({
        comparison: { ...comparison, values: comparison.values.map(([loans]) => [loans, null]) },
      });
      const harbour = (main: WidgetResult) => rowsOf(render(main, { look }))[2];
      const missing = (main: WidgetResult) => harbour(main)?.match(/No comparison/g)?.length ?? 0;
      // Its loans have nothing to compare with in this row; its goal, in none.
      expect(missing(branches())).toBe(look === "compact" ? 1 : 2);
      expect(missing(noGoal)).toBe(1);
      // And it is not offered to put the rows in order by what did not change.
      if (look === "compact") {
        expect(render(noGoal)).toContain("Sort by how much loans changed");
        expect(render(noGoal)).not.toContain("Sort by how much goal changed");
      }
    },
  );

  it.each(["compact", "lines", "plain"])(
    "says that the change of a percentage is in points (%s)",
    (look) => {
      const rate = { ...measure("loans"), type: "decimal", format: "percent" } as const;
      const comparison = branches().comparison;
      if (!comparison || "failed" in comparison) throw new Error("It compares");
      const main = branches({
        columns: [{ name: "branch", type: "text", role: "dimension" }, rate],
        rows: [["North Hill", 0.452]],
        slots: { columns: ["branch", "loans"] },
        comparison: { ...comparison, measures: ["loans"], values: [[0.448]] },
      });
      const html = render(main, { look });
      // Over the changes of its column in the compact look, which are one under another.
      if (look === "compact") {
        expect(html).toMatch(/<th[^>]*>(?:(?!<\/th>).)*>pp</);
        expect(rowsOf(html)[0]).toContain("+0.4");
      } else expect(rowsOf(html)[0]).toContain("+0.4 pp");
    },
  );

  it("shows only the change, or only the figure, if the column says so", () => {
    const only = (shows: string) =>
      rowsOf(render(branches(), { columns: [{}, { shows }, { shows: "value" }] }))[0];
    expect(only("change")).not.toContain("1,500");
    expect(only("change")).toContain("+50.0%");
    expect(only("value")).toContain("1,500");
    expect(only("value")).not.toContain("%");
  });

  it("puts the total first, or last if it is chosen", () => {
    const place = (html: string) =>
      html.indexOf("data-total=") < html.indexOf("data-row=") ? "first" : "last";
    const extra = { totals };
    expect(place(render(branches(), {}, { extra }))).toBe("first");
    expect(place(render(branches(), { totalsPlace: "end" }, { extra }))).toBe("last");
    expect(rowsOf(render(branches(), {}, { extra }), "total")[0]).toContain("2,380");
  });

  it("puts a number that names its rows under its heading, on the side that is chosen", () => {
    const main = branches({
      columns: [{ name: "day", type: "integer", role: "dimension" }, measure("loans")],
      rows: [[1, 1500]],
      slots: { columns: ["day", "loans"] },
      rowsBeforeLimit: 1,
      comparison: undefined,
    });
    const sides = (options: object) => {
      const html = render(main, options as Record<string, unknown>);
      const head = html.match(/<th[^>]*data-head="0"[^>]*>/)?.[0] ?? "";
      const cell = html.match(/<th[^>]*data-at="0"[^>]*>/)?.[0] ?? "";
      const words = html.match(/<(?:button|span)[^>]*data-name=""[^>]*>/)?.[0] ?? "";
      return [head, cell, words].map((tag) => /text-(left|right)/.exec(tag)?.[1]);
    };
    expect(sides({})).toEqual(["left", "left", "left"]);
    expect(sides({ columns: [{ align: "end" }] })).toEqual(["right", "right", "right"]);
  });

  it("says the total of what does not add up as the source says it, and how much it changed", () => {
    const given = (name: string, more: object) => ({ ...measure(name), agg: undefined, ...more });
    const main = branches({
      columns: [
        { name: "branch", type: "text", role: "dimension" },
        given("stock", { perDate: "sum" }),
        given("cover", { type: "decimal", divided: true }),
        given("readers", { agg: "count_distinct" }),
      ],
      rows: [
        ["North Hill", 300, 1.5, 70],
        ["South Bay", 100, 4.5, 50],
      ],
      slots: { columns: ["branch", "stock", "cover", "readers"] },
      rowsBeforeLimit: 2,
      comparison: undefined,
    });
    const whole: WidgetResult = {
      columns: main.columns.slice(1),
      rows: [[390, 1.8, 90]],
      slots: { columns: ["stock", "cover", "readers"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
      comparison: {
        measures: ["stock", "cover", "readers"],
        values: [[300, 2, 100]],
        against: { kind: "previous_year" },
        periods: PERIODS,
      },
    };
    const total = (wholes?: Record<string, WidgetResult | null>) =>
      rowsOf(render(main, {}, wholes ? { wholes } : {}), "total")[0];
    const said = total({ totals: whole });
    for (const figure of ["390", "1.8", "90", "+30.0%", "-10.0%"]) expect(said).toContain(figure);
    // Neither the sum of the rows nor anything in its place if nobody could say it.
    for (const sum of ["400", "6.0", "120"]) expect(said).not.toContain(sum);
    expect(total({ totals: null })).toBeUndefined();
    expect(total()).toBeUndefined();
  });

  it("draws one outline: behind the column the rows come sorted by, and none for a single row", () => {
    const outlines = (html: string) =>
      [...html.matchAll(/<td[^>]*data-at="(\d)"[^>]*>(?:(?!<\/td>).)*data-outline/g)].map(
        ([, at]) => at,
      );
    expect(outlines(render(branches()))).toEqual(["1", "1", "1"]);
    const byGoal = [
      ["North Hill", 10, 300],
      ["South Bay", 90, 200],
      ["Harbour", 20, 100],
    ];
    expect(outlines(render(branches({ rows: byGoal })))).toEqual(["2", "2", "2"]);
    expect(outlines(render(branches({ rows: [["North Hill", 10, 300]] })))).toEqual([]);
    expect(outlines(render(branches(), { silhouette: false }))).toEqual([]);
  });

  it("names what it compares with by its title, and warns apart of a period still open", () => {
    const comparison = branches().comparison;
    if (!comparison || "failed" in comparison) throw new Error("It compares");
    const against = (periods: object) =>
      text(
        render(branches({ comparison: { ...comparison, periods: { ...PERIODS, ...periods } } })),
      );
    expect(against({})).toMatch(/vs Mar(ch)? 2030|vs .*2030/);
    expect(against({})).not.toContain("Compared with");
    expect(against({ inProgress: true })).toMatch(/Period still in progress/);
    expect(text(render(branches({ comparison: { failed: true } })))).toMatch(/Couldn’t compare/);
  });

  it("a row opens, filters the page or does nothing, as it is chosen", () => {
    const interactions: WidgetInteractions = {
      variables: {
        branch: {
          name: "branch",
          label: "Branch",
          type: "text",
          itemType: null,
          value: "South Bay",
          isDefault: false,
          choices: [],
        },
      },
      events: {
        select: {
          writes: [],
          selects: ["branch"],
          fields: { branch: "branch" },
          clears: [],
          opens: false,
        },
      },
      emit: () => undefined,
    };
    const names = (touch: string, given?: WidgetInteractions) =>
      [
        ...render(branches(), { touch }, given ? { interactions: given } : {}).matchAll(
          /<(button|span)[^>]*data-name=""[^>]*>/g,
        ),
      ].map(([tag]) => /aria-\w+="\w+"/.exec(tag)?.[0] ?? "nothing");
    expect(names("open")).toEqual(Array(3).fill('aria-expanded="false"'));
    expect(names("nothing", interactions)).toEqual(Array(3).fill("nothing"));
    // Without the page connected there is nothing to filter: by itself, it opens.
    expect(names("auto")).toEqual(Array(3).fill('aria-expanded="false"'));
    expect(names("filter")).toEqual(Array(3).fill("nothing"));
    expect(names("auto", interactions)).toEqual([
      'aria-pressed="false"',
      'aria-pressed="true"',
      'aria-pressed="false"',
    ]);
  });

  it("writes its words in both languages", () => {
    for (const language of ["es", "en"] as const)
      render(branches(), {}, { language, extra: { totals } });
  });
});

it("takes the initials from the words of a name, and not from the number that tells it apart", () => {
  expect(initialsOf("Cerro Alegre Norte")).toBe("CN");
  expect(initialsOf("Diario de la costa 2453")).toBe("DC");
  expect(initialsOf("Harbour")).toBe("HA");
  expect(initialsOf("2453 18")).toBe("21");
  expect(initialsOf("  ")).toBe("");
  expect(initialsOf("ñandú")).toBe("ÑA");
});
