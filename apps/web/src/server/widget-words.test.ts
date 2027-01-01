/**
 * Every word a widget writes by itself can be changed or taken away by whoever builds the page,
 * without code (ADR 0396). Here it is said with which option of its panel. A new word of one of these
 * widgets, or a new widget, does not pass until somebody says it.
 */
import { describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import messages from "../../messages/es.json";
import { editorWidgetTypes } from "./page-editor";
import { buildWidgetRegistry } from "./widgets";

/** It is not part of the drawing: what is missing in it, or what only a screen reader says. */
const NOTICE = "notice";
/** It only joins names that come from the data. */
const DATA = "data";

const WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  heatmap: {
    label: NOTICE,
    repeated: NOTICE,
    hiddenColumns: NOTICE,
    hiddenRows: NOTICE,
    nothing: NOTICE,
    noValue: NOTICE,
    tell: NOTICE,
    where: DATA,
    high: "facts.name",
    low: "facts.name",
    under: "facts.name",
    over: "facts.name",
    orMore: "facts.name",
    orLess: "facts.name",
    of: "facts.detail",
    ofAll: "facts.detail",
    each: "facts.detail",
    figure: "sumsName",
    usual: "showUsual",
    same: "showUsual",
    share: "showShare",
    highOf: "showEnds",
    lowOf: "showEnds",
    ownLow: "showScale",
    ownHigh: "showScale",
  },
  table: {
    label: NOTICE,
    empty: NOTICE,
    noValue: NOTICE,
    noMatches: NOTICE,
    matches: NOTICE,
    noTotal: NOTICE,
    tone: NOTICE,
    trend: NOTICE,
    balance: NOTICE,
    views: NOTICE,
    total: "totalsName",
    totalAll: "totalsName",
    totalFiltered: "totalsName",
    ownAll: "totalsName",
    ownFiltered: "totalsName",
    group: "groupCount",
    columns: "chooseColumns",
    sortBy: "sortable",
    sortNone: "sortable",
    direction: "sortable",
    pages: "rows",
    search: "search",
    filters: "columnFilters",
    filtersOn: "columnFilters",
    clear: "columnFilters",
    from: "columnFilters",
    to: "columnFilters",
    contains: "columnFilters",
    chosen: "columnFilters",
    chip: "columnFilters",
    selected: "selectable",
    onlySelected: "selectable",
    showAll: "selectable",
    clearSelection: "selectable",
    selectRow: "selectable",
    selectAll: "selectable",
  },
};

/**
 * Those that still write words nobody can change. It only gets shorter: one is taken out of here
 * with its words above. A new widget does not go here.
 */
const PENDING: readonly string[] = [
  "bar-chart",
  "bullet-chart",
  "combo-chart",
  "declarative-chart",
  "donut",
  "findings",
  "goal-gauge",
  "kpi-card",
  "kpi-row",
  "line-chart",
  "percent-bars",
  "ranking-list",
  "scatter",
  "tabs",
  "treemap",
];

const types = editorWidgetTypes(buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false }));
const written: Readonly<Record<string, unknown>> = messages.widgets;
const wordsOf = (type: string) =>
  written[type.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase())];
const own = types.filter(({ type }) => wordsOf(type) !== undefined).map(({ type }) => type);

describe("the words of a widget", () => {
  it("are said here, or it is one of those that are still missing", () => {
    expect([...Object.keys(WORDS), ...PENDING].sort()).toEqual([...own].sort());
  });

  it.each(Object.entries(WORDS))("of %s are changed from its panel, all of them", (name, words) => {
    expect(Object.keys(words).sort()).toEqual(Object.keys(wordsOf(name) ?? {}).sort());
    const panel = types.find(({ type }) => type === name)?.panel;
    const options = [
      ...(panel?.sections.flatMap((section) => section.options) ?? []),
      ...(panel?.series.flatMap((series) => series.options) ?? []),
      ...(panel?.compare ?? []),
    ];
    const offered = options.flatMap(({ option, fields }) =>
      fields.length === 0 ? [option] : fields.map(({ key }) => `${option}.${key}`),
    );
    const asked = Object.values(words).filter((one) => one !== NOTICE && one !== DATA);
    expect(asked.filter((one) => !offered.includes(one))).toEqual([]);
  });
});
