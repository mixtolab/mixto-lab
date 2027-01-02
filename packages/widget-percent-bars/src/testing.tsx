/** What the tests of the 100 % bars share: what arrives, and how it is said and drawn. */
import type { WidgetColumn, WidgetData, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import {
  type Drawn,
  dimension,
  markup,
  measure,
  propsOf,
  roomOf,
} from "@mixto/widgets-kit/parts/testing";
import type { ReactNode } from "react";
import { Bars } from "./component";

export interface Given {
  /** Each row as it arrives: its bar and its part, if any, its measures and what each one was. */
  readonly rows: readonly (readonly unknown[])[];
  readonly category?: WidgetColumn;
  readonly series?: WidgetColumn | null;
  readonly values?: readonly WidgetColumn[];
  readonly compared?: boolean;
  readonly inProgress?: boolean;
  readonly rest?: { readonly row: number; readonly of: number };
  /** What the source says of everything, of each bar and of each part, in the same form. */
  readonly whole?: readonly (readonly unknown[])[] | null;
  readonly bars?: readonly (readonly unknown[])[] | null;
  readonly parts?: readonly (readonly unknown[])[] | null;
}

export const CLASS = dimension("class", { label: "Class" });
export const ZONE = dimension("zone", { label: "Zone" });
export const SOLD = measure("sold", { label: "Sold" });
const PERIODS = {
  current: { from: "2031-02-01", to: "2031-02-28" },
  comparison: { from: "2031-01-01", to: "2031-01-31" },
};

export function barsData({
  rows,
  category = CLASS,
  series = null,
  values = [SOLD],
  compared = false,
  inProgress = false,
  rest,
  whole,
  bars,
  parts,
}: Given): WidgetData {
  const result = (
    dimensions: Readonly<Record<string, WidgetColumn | null>>,
    all: readonly (readonly unknown[])[],
    more: Partial<WidgetResult> = {},
  ): WidgetResult => {
    const by = Object.entries(dimensions).filter(([, column]) => column !== null);
    const own = by.length + values.length;
    return {
      columns: [...by.flatMap(([, column]) => (column ? [column] : [])), ...values],
      rows: all.map((row) => row.slice(0, own)),
      slots: {
        ...Object.fromEntries(by.map(([slot, column]) => [slot, [column?.name ?? ""]])),
        values: values.map(({ name }) => name),
      },
      restRow: null,
      rowsBeforeLimit: all.length,
      truncated: false,
      ...(compared
        ? {
            comparison: {
              measures: values.map(({ name }) => name),
              values: all.map((row) => values.map((_, at) => (row[own + at] ?? null) as never)),
              against: { kind: "previous_period" },
              periods: { ...PERIODS, inProgress },
            },
          }
        : {}),
      ...more,
    };
  };
  const wholes = {
    ...(whole === undefined ? {} : { whole: whole && result({}, whole) }),
    ...(bars === undefined ? {} : { bars: bars && result({ category }, bars) }),
    ...(parts === undefined ? {} : { series: parts && result({ series }, parts) }),
  };
  return {
    main: result(
      { category, series },
      rows,
      rest ? { restRow: rest.row, rowsBeforeLimit: rows.length - 1 + rest.of } : {},
    ),
    extra: {},
    ...(Object.keys(wholes).length > 0 ? { wholes } : {}),
  };
}

export const viewOf = (
  given: Given,
  options: unknown = {},
  more: Drawn = {},
): WidgetViewProps<ReactNode> => ({
  ...propsOf({ rows: [] }, options, more),
  data: barsData(given),
});

/** What a person gets in a cell of this size. A drawing without a figure fails. */
export function drawn(
  given: Given,
  [width, height]: readonly [number, number],
  options: unknown = {},
  more: Drawn = {},
): string {
  const html = markup(
    <Bars view={viewOf(given, options, more)} room={roomOf(width, height)} />,
    more.language,
  );
  const broken = /.{60}(NaN|Infinity|undefined)/.exec(html);
  if (broken) throw new Error(`a drawing without a figure: ${broken[0]}`);
  return html;
}

/** One bar: what three classes sold, this time and the one before. */
export const ONE: Given = {
  compared: true,
  rows: [
    ["Shoes", 560, 580],
    ["Clothes", 340, 270],
    ["Bags", 100, 120],
  ],
};
/** The same without anything to compare it with. */
export const PLAIN: Given = { rows: ONE.rows.map(([name, now]) => [name, now]) };

const ZONES = [
  ["North", 62, 30, 8, 66, 26, 8],
  ["Coast", 50, 40, 10, 55, 35, 10],
  ["South", 120, 60, 20, 110, 70, 20],
  ["East", 30, 60, 10, 42, 50, 8],
] as const;
/** Several bars: the same classes in each zone. */
export const SEVERAL: Given = {
  compared: true,
  category: ZONE,
  series: CLASS,
  rows: ZONES.flatMap(([zone, a, b, c, x, y, z]) => [
    [zone, "Shoes", a, x],
    [zone, "Clothes", b, y],
    [zone, "Bags", c, z],
  ]),
};
/** And in each month. */
export const MONTHS: Given = {
  compared: true,
  category: dimension("month", { label: "Month", type: "date" }),
  series: CLASS,
  rows: Array.from({ length: 12 }, (_, at) => `2031-${String(at + 1).padStart(2, "0")}-01`).flatMap(
    (month, at) => [
      [month, "Shoes", 60 - at, 62],
      [month, "Clothes", 30 + at, 30],
      [month, "Bags", 10, 8],
    ],
  ),
};
/** Each measure is a part. */
export const MEASURES: Given = {
  category: ZONE,
  values: [
    measure("online", { label: "Online" }),
    measure("store", { label: "In store" }),
    measure("phone", { label: "By phone" }),
  ],
  rows: [
    ["North", 30, 60, 10],
    ["South", 20, 70, 30],
  ],
};
