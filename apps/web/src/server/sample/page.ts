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
import type { SampleColumns, SampleContent } from "./content";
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
        ...(AMOUNTS.includes(key) ? { format: "currency" as const } : {}),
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

export function samplePage(content: SampleContent, dates: SampleDates, datasetId: string) {
  const { columns, labels, titles, table } = content;
  const period = periodName(content);
  const byVariable = (field: string) =>
    ({ field, op: "eq", value: { kind: "variable", name: field } }) as const;
  const filters = {
    store: byVariable(columns.store),
    channel: byVariable(columns.channel),
    category: byVariable(columns.category),
  };
  const every = [filters.store, filters.channel, filters.category];
  const sum = (field: string) => ({ name: field, agg: "sum", field }) as const;
  const ratio = (name: string, numerator: string, denominator: string) =>
    ({ name, op: "ratio", numerator, denominator }) as const;
  const previous = { against: { kind: "previous_period" }, rangeParam: period } as const;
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
    title: string,
    places: { phone: Box; wide: Box; parent?: { widget: string; area: string } },
    rest: object,
  ) => ({
    id,
    type,
    typeVersion,
    title,
    layout: {
      ...(places.parent ? { parent: places.parent } : {}),
      phone: places.phone,
      tablet: places.wide,
      desktop: places.wide,
    },
    options: {},
    ...rest,
  });

  const inBar = { widget: "filters", area: "filters" };
  const pickerOf = (
    id: string,
    key: "store" | "channel" | "category",
    place: number,
    all: string,
  ) =>
    widget(
      id,
      "control-select",
      2,
      labels[key],
      { phone: box(0, place, 12, 1), wide: box(3 * place, 0, 3, 1), parent: inBar },
      {
        options: { allLabel: all },
        data: data({
          shape: {
            groupBy: [columns[key]],
            sort: [{ field: columns[key], direction: "asc" }],
          },
          slots: { value: [columns[key]] },
        }),
        interactions: [{ on: "change", action: "set_variable", variable: columns[key] }],
      },
    );
  /** Touching a part of a chart filters the rest of the page by it. */
  const filterBy = (key: "channel" | "category") => [
    {
      on: "select",
      action: "set_variable",
      variable: columns[key],
      from: { kind: "point", field: columns[key] },
    },
  ];
  const choice = (key: "store" | "channel" | "category") => ({
    type: "choice",
    label: labels[key],
    default: null,
  });
  const price = "price";
  const marginShare = "margin_share";

  return {
    schemaVersion: pageDocument.currentVersion,
    title: content.page,
    description: content.pageDescription,
    datasets: { [table]: { id: datasetId } },
    models: {},
    variables: {
      [period]: {
        type: "date_range",
        label: labels.period,
        // The dates of the file, and not «the last weeks»: the sample does not empty with time.
        default: { kind: "fixed", from: dates.from, to: dates.to },
      },
      [columns.store]: choice("store"),
      [columns.channel]: choice("channel"),
      [columns.category]: choice("category"),
    },
    widgets: [
      widget(
        "filters",
        "filter-bar",
        1,
        titles.filters,
        { phone: box(0, 0, 12, 1), wide: box(0, 0, 12, 1) },
        {},
      ),
      widget(
        "period",
        "control-date-range",
        1,
        labels.period,
        { phone: box(0, 0, 12, 1), wide: box(0, 0, 3, 1), parent: inBar },
        { interactions: [{ on: "change", action: "set_variable", variable: period }] },
      ),
      pickerOf("store", "store", 1, content.all.stores),
      pickerOf("channel", "channel", 2, content.all.channels),
      pickerOf("category", "category", 3, content.all.categories),
      widget(
        "indicators",
        "kpi-row",
        4,
        titles.indicators,
        { phone: box(0, 1, 12, 1), wide: box(0, 1, 12, 1) },
        {
          options: {
            indicators: [
              { label: labels.sales },
              { label: labels.units },
              { label: labels.price, format: "currency" },
              { label: labels.marginShare, format: "percent", decimals: 1 },
            ],
          },
          data: data({
            shape: {
              filters: every,
              measures: [
                sum(columns.sales),
                sum(columns.units),
                sum(columns.margin),
                sum(columns.goal),
              ],
              calculated: [
                ratio(price, columns.sales, columns.units),
                ratio(marginShare, columns.margin, columns.sales),
              ],
            },
            slots: {
              values: [columns.sales, columns.units, price, marginShare],
              goal: [columns.goal],
            },
            compare: previous,
            extra: {
              trend: {
                shape: {
                  filters: every,
                  groupBy: [columns.week],
                  measures: [sum(columns.sales), sum(columns.units), sum(columns.margin)],
                  calculated: [
                    ratio(price, columns.sales, columns.units),
                    ratio(marginShare, columns.margin, columns.sales),
                  ],
                  sort: [{ field: columns.week, direction: "asc" }],
                },
                slots: {
                  axis: [columns.week],
                  values: [columns.sales, columns.units, price, marginShare],
                },
              },
            },
          }),
        },
      ),
      widget(
        "trend",
        "line-chart",
        3,
        titles.trend,
        { phone: box(0, 2, 12, 4), wide: box(0, 2, 8, 4) },
        {
          options: { names: [labels.sales, labels.goal], styles: ["solid", "target"] },
          data: data({
            shape: {
              filters: every,
              groupBy: [columns.week],
              measures: [sum(columns.sales), sum(columns.goal)],
              sort: [{ field: columns.week, direction: "asc" }],
            },
            slots: { axis: [columns.week], values: [columns.sales, columns.goal] },
          }),
        },
      ),
      widget(
        "stores",
        "ranking-list",
        2,
        titles.stores,
        { phone: box(0, 6, 12, 3), wide: box(8, 2, 4, 4) },
        {
          data: data({
            shape: {
              filters: [filters.channel, filters.category],
              groupBy: [columns.store],
              measures: [sum(columns.sales)],
              sort: [{ field: columns.sales, direction: "desc" }],
            },
            slots: { label: [columns.store], value: [columns.sales] },
          }),
        },
      ),
      widget(
        "channels",
        "donut",
        1,
        titles.channels,
        { phone: box(0, 9, 12, 4), wide: box(0, 6, 5, 4) },
        {
          data: data({
            shape: {
              filters: [filters.store, filters.category],
              groupBy: [columns.channel],
              measures: [sum(columns.sales)],
              sort: [{ field: columns.sales, direction: "desc" }],
            },
            slots: { category: [columns.channel], value: [columns.sales] },
          }),
          interactions: filterBy("channel"),
        },
      ),
      widget(
        "categories",
        "bar-chart",
        1,
        titles.categories,
        { phone: box(0, 13, 12, 3), wide: box(5, 6, 7, 4) },
        {
          options: { horizontal: true, showLegend: false, names: [labels.sales] },
          data: data({
            shape: {
              filters: [filters.store, filters.channel],
              groupBy: [columns.category],
              measures: [sum(columns.sales)],
              sort: [{ field: columns.sales, direction: "desc" }],
            },
            slots: { axis: [columns.category], values: [columns.sales] },
          }),
          interactions: filterBy("category"),
        },
      ),
      widget(
        "products",
        "table",
        5,
        titles.products,
        { phone: box(0, 16, 12, 5), wide: box(0, 10, 12, 5) },
        {
          options: {
            columns: [
              { label: labels.product, display: "tile" },
              { label: labels.category },
              { label: labels.sales },
              { label: labels.units },
              { label: labels.marginShare, format: "percent", decimals: 1 },
            ],
          },
          data: data({
            shape: {
              filters: every,
              groupBy: [columns.product, columns.category],
              measures: [sum(columns.sales), sum(columns.units), sum(columns.margin)],
              calculated: [ratio(marginShare, columns.margin, columns.sales)],
              sort: [{ field: columns.sales, direction: "desc" }],
            },
            slots: {
              columns: [
                columns.product,
                columns.category,
                columns.sales,
                columns.units,
                marginShare,
              ],
            },
            compare: previous,
            extra: {
              totals: {
                shape: {
                  filters: every,
                  measures: [sum(columns.sales), sum(columns.units), sum(columns.margin)],
                  calculated: [ratio(marginShare, columns.margin, columns.sales)],
                },
                slots: { values: [columns.sales, columns.units, marginShare] },
              },
            },
          }),
        },
      ),
    ],
  };
}
