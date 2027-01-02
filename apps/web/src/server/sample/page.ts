/**
 * The dataset and the page of the sample (ADR 0304). They are a normal dataset and a normal page:
 * whoever opens them can change everything, and that is what they are for.
 */
import {
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetDefinition,
  pageDocument,
  plainColumn,
} from "@mixto/core";
import type { SampleColumns, SampleContent, SampleLook } from "./content";
import type { SampleDates } from "./file";

/** The parameter of the period: it is a name inside the query and the page, not a text on screen. */
const periodName = (content: SampleContent): string =>
  content.labels.period
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase();

const TYPES: Readonly<Record<keyof SampleColumns, DatasetColumnType>> = {
  day: "date",
  week: "date",
  store: "text",
  channel: "text",
  category: "text",
  product: "text",
  units: "integer",
  sales: "decimal",
  margin: "decimal",
  goal: "decimal",
};
const AMOUNTS: readonly (keyof SampleColumns)[] = ["sales", "margin", "goal"];
const COLUMNS = Object.keys(TYPES) as (keyof SampleColumns)[];

/** The type of each column of the file, by its name: nothing is guessed on loading it. */
export function sampleTypes(content: SampleContent): Record<string, DatasetColumnType> {
  return Object.fromEntries(COLUMNS.map((key) => [content.columns[key], TYPES[key]]));
}

export function sampleQuery(content: SampleContent): string {
  const period = periodName(content);
  return [
    "select *",
    `from ${content.table}`,
    `where ${content.columns.day} between {{${period}.from}} and {{${period}.to}}`,
  ].join("\n");
}

export function sampleDefinition(content: SampleContent, dates: SampleDates): DatasetDefinition {
  return {
    parameters: [
      {
        name: periodName(content),
        label: content.labels.period,
        required: true,
        type: "date_range",
        default: { kind: "fixed", from: dates.from, to: dates.to },
        validation: { maxDays: null },
        // The charts go by week: it is the column a comparison between periods shifts.
        column: content.columns.week,
      },
    ],
    columns: COLUMNS.map(
      (key): DatasetColumn => ({
        ...plainColumn(content.columns[key], TYPES[key]),
        label: content.labels[key],
        // Weeks and quarters are read without cents; the file keeps them.
        ...(AMOUNTS.includes(key) ? { format: "currency" as const, decimals: 0 } : {}),
      }),
    ),
    references: [],
    summaryOf: null,
  };
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

/** From which share of its goal something is close to it. */
const CLOSE = 0.95;
/** What is told of a store in its last week: how it is doing with its goal. */
const GOAL_NEWS = (
  ["lowest", "never", "missed", "reached", "highest", "always", "missing", "reaching"] as const
).map((says) => ({ says, name: "" }));
/** The products the list names; the others go together in its last line. */
const NAMED_PRODUCTS = 6;

/**
 * The page answers one question, how the quarter is going against its goals: a sentence, four
 * figures, and then who is short, of what and since when. Touching a store opens its products.
 */
export function samplePage(content: SampleContent, dates: SampleDates, datasetId: string) {
  const { columns, labels, titles, standing, table } = content;
  const period = periodName(content);
  const ofGoal = "of_goal";
  const gap = "gap";
  const sum = (field: string) => ({ name: field, agg: "sum", field }) as const;
  const measures = [sum(columns.sales), sum(columns.goal)];
  const measure = (name: string) => ({ kind: "measure", name }) as const;
  const share = {
    name: ofGoal,
    op: "ratio",
    numerator: columns.sales,
    denominator: columns.goal,
  } as const;
  /** What was sold over the goal, or what was missing. */
  const over = {
    name: gap,
    op: "formula",
    formula: {
      kind: "call",
      fn: "subtract",
      args: [measure(columns.sales), measure(columns.goal)],
    },
    showFormula: false,
  } as const;
  const calculated = [share, over];
  /** What weighs the most comes first, whether the store is short or over. */
  const weight = {
    name: "weight",
    op: "formula",
    formula: {
      kind: "call",
      fn: "abs",
      args: [
        {
          kind: "call",
          fn: "subtract",
          args: [measure(columns.sales), measure(columns.goal)],
        },
      ],
    },
    showFormula: false,
  } as const;
  const up = (field: string) => ({ field, direction: "asc" }) as const;
  const chosenStore = [
    { field: columns.store, op: "eq", value: { kind: "variable", name: columns.store } },
  ] as const;

  const looks = (names: readonly (SampleLook & { readonly name: string })[]) =>
    names.map(({ name, icon, accent }) => ({ value: name, icon, accent }));
  const stores = looks(content.stores);
  const categories = looks(content.categories);
  /** The page opens on the store that is furthest from its goal. */
  const worst = content.stores.reduce((least, one) => (one.growth < least.growth ? one : least));

  const behind = { when: "below", value: CLOSE, tone: "danger" } as const;
  const close = { when: "below", value: 1, tone: "warning" } as const;
  const ahead = { when: "atLeast", value: 1, tone: "success" } as const;

  // The data always goes by the period of the page.
  const data = (rest: object) => ({
    dataset: table,
    params: { [period]: { kind: "variable", name: period } },
    ...rest,
  });
  const widget = (
    id: string,
    type: string,
    typeVersion: number,
    title: string | null,
    [phone, tablet, desktop]: readonly [Box, Box, Box],
    rest: object,
  ) => ({
    id,
    type,
    typeVersion,
    ...(title === null ? {} : { title }),
    layout: { phone, tablet, desktop },
    ...rest,
  });
  /** A table to read, not to work on: what it shows is already chosen. */
  const quiet = {
    look: "plain",
    // «$25,974» is written whole and «CLP 26M» is not: a long currency fits like a short one.
    abbreviate: "auto",
    rows: "pages",
    pinFirst: false,
    sortable: false,
    headerIcons: false,
    chooseColumns: false,
    search: false,
    columnFilters: false,
    selectable: false,
    bars: false,
    showChange: false,
  } as const;
  /** Each of a few things, with what it sold and what it had to. */
  const against = (by: readonly string[], slots: object) => ({
    shape: { groupBy: by, measures, sort: by.map(up) },
    slots: { ...slots, value: [columns.sales], goal: [columns.goal] },
  });

  return {
    schemaVersion: pageDocument.currentVersion,
    title: content.page,
    datasets: { [table]: { id: datasetId } },
    models: {},
    measures: {},
    variables: {
      [period]: {
        type: "date_range",
        label: labels.period,
        // The dates of the file, and not «the last weeks»: the sample does not empty with time.
        default: { kind: "fixed", from: dates.from, to: dates.to },
      },
      [columns.store]: { type: "choice", label: labels.store, default: worst.name },
    },
    widgets: [
      widget(
        "answer",
        "findings",
        2,
        null,
        [box(0, 0, 12, 1), box(0, 0, 12, 1), box(0, 0, 12, 1)],
        {
          options: { look: "sentence", about: "goal", abbreviate: "auto" },
          data: data(against([columns.store], { member: [columns.store] })),
        },
      ),
      widget(
        "indicators",
        "kpi-row",
        5,
        null,
        [box(0, 1, 12, 1), box(0, 1, 12, 1), box(0, 1, 12, 1)],
        {
          options: {
            look: "strip",
            indicators: [
              { label: labels.sales, icon: "money" },
              {
                label: labels.ofGoal,
                icon: "target",
                format: "percent",
                decimals: 1,
                gap: 0,
                gapDecimals: 0,
              },
            ],
            members: { label: labels.storesOnGoal, icon: "store" },
            steps: { label: labels.weeksOnGoal, icon: "calendar" },
          },
          data: data({
            shape: { measures, calculated },
            slots: { values: [columns.sales, ofGoal], gap: [gap] },
            compare: { against: { kind: "previous_period" }, rangeParam: period },
            extra: {
              members: against([columns.store], { name: [columns.store] }),
              steps: against([columns.week], { axis: [columns.week] }),
            },
          }),
        },
      ),
      widget(
        "stores",
        "table",
        6,
        titles.stores,
        [box(0, 2, 12, 2), box(0, 2, 12, 2), box(0, 2, 7, 2)],
        {
          options: {
            ...quiet,
            columns: [
              { label: labels.store, display: "tile", names: stores },
              {
                label: labels.status,
                display: "status",
                rules: [
                  { ...behind, label: standing.behind },
                  { ...close, label: standing.close },
                  { ...ahead, label: standing.ahead },
                ],
              },
              {
                label: labels.ofGoal,
                display: "progress",
                format: "percent",
                decimals: 1,
                upTo: 1.2,
                rules: [behind, ahead],
              },
              { label: labels.weeks, display: "balance" },
              {
                label: labels.gap,
                decimals: 0,
                signed: true,
                toneBy: 1,
                rules: [behind, close],
              },
            ],
          },
          data: data({
            shape: { groupBy: [columns.store], measures, calculated, sort: [up(gap)] },
            slots: { columns: [columns.store, ofGoal, ofGoal, gap, gap] },
            extra: {
              trend: {
                shape: {
                  groupBy: [columns.store, columns.week],
                  measures,
                  calculated: [over],
                  sort: [up(columns.week)],
                },
                slots: { key: [columns.store], axis: [columns.week], values: [gap] },
              },
            },
          }),
          interactions: [
            {
              on: "select",
              action: "set_variable",
              variable: columns.store,
              from: { kind: "point", field: columns.store },
            },
          ],
        },
      ),
      widget(
        "products",
        "ranking-list",
        3,
        titles.products,
        [box(0, 4, 12, 2), box(0, 4, 6, 2), box(7, 2, 5, 2)],
        {
          options: {
            look: "compact",
            limit: NAMED_PRODUCTS,
            decimals: 0,
            signed: true,
            detailFormat: "percent",
            detailDecimals: 1,
            names: [...categories, ...stores],
          },
          data: data({
            shape: {
              filters: chosenStore,
              groupBy: [columns.product, columns.category],
              measures,
              calculated: [...calculated, weight],
              sort: [{ field: weight.name, direction: "desc" }],
              limit: { count: NAMED_PRODUCTS, rest: true },
            },
            slots: {
              label: [columns.product],
              value: [gap],
              group: [columns.category],
              detail: [ofGoal],
            },
            extra: {
              about: {
                shape: {
                  filters: chosenStore,
                  groupBy: [columns.store],
                  measures,
                  calculated: [over],
                },
                slots: { label: [columns.store], value: [gap] },
              },
            },
          }),
        },
      ),
      widget(
        "short",
        "table",
        6,
        titles.short,
        [box(0, 6, 12, 3), box(0, 6, 12, 2), box(0, 4, 7, 2)],
        {
          options: {
            ...quiet,
            showHeader: false,
            views: [
              { label: standing.underGoal, column: 2, when: "below", value: 1 },
              { label: standing.onGoal, column: 2, when: "atLeast", value: 1 },
            ],
            columns: [
              { label: labels.category, display: "glyph", names: categories },
              { label: labels.store, display: "square", names: stores },
              { label: labels.ofGoal, format: "percent", decimals: 1 },
              {
                label: labels.gap,
                decimals: 0,
                signed: true,
                toneBy: 2,
                rules: [behind, close],
              },
            ],
          },
          data: data({
            shape: {
              groupBy: [columns.category, columns.store],
              measures,
              calculated,
              sort: [up(gap)],
            },
            slots: { columns: [columns.category, columns.store, ofGoal, gap] },
          }),
        },
      ),
      widget(
        "weeks",
        "bar-chart",
        2,
        titles.weeks,
        [box(0, 9, 12, 1), box(6, 4, 6, 1), box(7, 4, 5, 1)],
        {
          options: {
            names: [labels.gap],
            note: titles.weeksNote,
            showLegend: false,
            bySign: true,
            showValueAxis: false,
            decimals: 0,
          },
          data: data({
            shape: {
              groupBy: [columns.week],
              measures,
              calculated: [over],
              sort: [up(columns.week)],
            },
            slots: { axis: [columns.week], values: [gap] },
          }),
        },
      ),
      widget(
        "last_week",
        "findings",
        2,
        titles.lastWeek,
        [box(0, 10, 12, 1), box(6, 5, 6, 1), box(7, 5, 5, 1)],
        {
          // How each store is doing with its goal, and nothing else: the figures are beside it.
          options: {
            look: "list",
            often: "all",
            news: GOAL_NEWS,
            limit: 3,
            showFigure: false,
            showShare: true,
            change: "none",
            showQuiet: false,
            showTotal: false,
            showMarks: true,
            names: stores,
          },
          data: data(
            against([columns.store, columns.week], {
              member: [columns.store],
              axis: [columns.week],
            }),
          ),
        },
      ),
    ],
  };
}
