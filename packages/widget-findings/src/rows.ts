/**
 * What is told in short columns (ADR 0411): those the same thing happened to go together, and each
 * group goes where there is less written. When all of it does not fit, each group says how many more
 * there are, and nothing is cut.
 */
import type { News, Series } from "./news";
import { type FindingsOptions, MAX_ROWS, type NewsKind } from "./options";
import type { Edition } from "./read";

/** `quiet`, those nothing happened to; `all`, when they do not go together. */
export type GroupKey = NewsKind | "quiet" | "all";

export interface Row {
  readonly one: Series;
  readonly news: readonly News[];
}
export interface Group {
  readonly key: GroupKey;
  readonly rows: readonly Row[];
}

/** A piece of a group, in a column. `part`: the group goes on from the column before. */
export interface Section {
  readonly key: GroupKey;
  readonly rows: readonly Row[];
  readonly hidden: number;
  readonly part: number;
  /** The names of the columns of figures are said once over each column. */
  readonly isFirst: boolean;
}
export interface Columns {
  readonly columns: readonly (readonly Section[])[];
  /** Groups that did not fit. */
  readonly hidden: number;
  /** In units of the space of the theme. */
  readonly height: number;
}

/** In units of space, with the class that is that tall. */
export const HEAD = { units: 6.5, row: "h-6.5" } as const;
export const ROW = { units: 7, row: "h-7" } as const;
/** One with its drawing or its initials, which would touch those of the next one. */
export const MARKED = { units: 8, row: "h-8" } as const;
/** One whose name takes two lines: it grows on its own. */
export const TALL = { units: 10 } as const;
export const MORE = { units: 6.5, row: "h-6.5" } as const;
/** Over and under the whole list. */
export const LIST_PAD = { units: 2.5, pad: "pt-1 pb-1.5" } as const;

const size = ({ one }: Row) => Math.abs(one.values.at(-1) ?? 0);

export function groupsOf(
  { told, quiet }: Edition,
  {
    together,
    found,
    isCalm,
  }: {
    together: boolean;
    /** Only those somebody looked for. */
    found: ((one: Series) => boolean) | null;
    /** Those nothing happened to are seen too. */
    isCalm: boolean;
  },
): readonly Group[] {
  const asked = (one: Series) => found === null || found(one);
  const rows: readonly Row[] = told.filter(({ one }) => asked(one));
  const calm: readonly Row[] =
    isCalm || found
      ? quiet
          .filter(asked)
          .map((one) => ({ one, news: [] }))
          .sort((a, b) => size(b) - size(a))
      : [];
  const groups = new Map<GroupKey, Row[]>();
  for (const row of rows) {
    const key = together ? (row.news[0]?.kind ?? "quiet") : "all";
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [
    ...[...groups].map(([key, list]) => ({
      key,
      // All of them together go before each one of them.
      rows: list.sort((a, b) => Number(b.one.at < 0) - Number(a.one.at < 0)),
    })),
    ...(calm.length > 0 ? [{ key: "quiet" as const, rows: calm }] : []),
  ];
}

export interface Placing {
  readonly groups: readonly Group[];
  readonly columns: number;
  /** How many of each are seen, and how many groups. */
  readonly each: number;
  readonly most: number;
  /** The first ones, when there is room for one more of them and not of all. */
  readonly longer?: number;
  /** Those somebody asked to see whole. */
  readonly isOpen: (key: GroupKey) => boolean;
  /** How tall a row is, in units. */
  readonly unitsOf: (row: Row, columns: number) => number;
}

const LEAST_IN_COLUMN = 3;

export function placeGroups({
  groups,
  columns,
  each: usual,
  most,
  longer = 0,
  isOpen,
  unitsOf,
}: Placing): Columns {
  const shown = groups.slice(0, most);
  const [alone] = shown;
  if (!alone) return { columns: [], hidden: 0, height: 0 };
  const open = (key: GroupKey, count: number, each: number) =>
    // One more takes the same room as saying that there is one more.
    isOpen(key) || count === each + 1 ? count : Math.min(count, each);
  const heights: number[] = [];
  const stacks: Section[][] = [];
  const add = (at: number, section: Omit<Section, "isFirst">, count: number) => {
    const stack = stacks[at] ?? [];
    stacks[at] = stack;
    const isFirst = stack.length === 0;
    stack.push({ ...section, isFirst });
    heights[at] =
      (heights[at] ?? 0) +
      HEAD.units +
      section.rows.reduce((sum, row) => sum + unitsOf(row, count), 0) +
      (section.hidden > 0 ? MORE.units : 0);
  };
  if (groups.length === 1) {
    // One group on its own goes on from one column to the next.
    const count = isOpen(alone.key)
      ? alone.rows.length
      : Math.min(alone.rows.length, usual * (alone.key === "all" ? 1 : columns));
    const wanted = Math.min(columns, Math.max(1, Math.ceil(count / LEAST_IN_COLUMN)));
    const length = Math.ceil(count / wanted);
    for (let part = 0; part < wanted; part += 1) {
      const rows = alone.rows.slice(part * length, Math.min(count, (part + 1) * length));
      const isLast = part === wanted - 1;
      if (rows.length === 0) continue;
      const hidden = isLast ? alone.rows.length - count : 0;
      add(part, { key: alone.key, rows, hidden, part }, wanted);
    }
  } else {
    const wanted = Math.min(columns, shown.length);
    for (const [turn, { key, rows }] of shown.entries()) {
      const count = open(key, rows.length, usual + (turn < longer ? 1 : 0));
      let at = 0;
      for (let one = 1; one < wanted; one += 1) {
        if ((heights[one] ?? 0) < (heights[at] ?? 0)) at = one;
      }
      add(at, { key, rows: rows.slice(0, count), hidden: rows.length - count, part: 0 }, wanted);
    }
  }
  return {
    columns: stacks,
    hidden: groups.length - shown.length,
    height: Math.max(...heights) + LIST_PAD.units + (groups.length > shown.length ? MORE.units : 0),
  };
}

/** As much as fits: first as many things as there are, and then as many of each as there is room for. */
export function fitGroups(placing: Placing, units: number): Columns {
  const most = Math.min(placing.most, placing.groups.length);
  let least = placeGroups({ ...placing, most: Math.min(1, most), each: 1 });
  for (let groups = most; groups > 0; groups -= 1) {
    for (let each = placing.each; each > 0; each -= 1) {
      let fits = placeGroups({ ...placing, most: groups, each });
      least = fits;
      if (fits.height > units) continue;
      for (let longer = 1; each < placing.each && longer < groups; longer += 1) {
        const more = placeGroups({ ...placing, most: groups, each, longer });
        if (more.height > units) break;
        fits = more;
      }
      return fits;
    }
  }
  return least;
}

/**
 * How many of a list are seen by what somebody chose, when it is a single one or several. With too few
 * times nothing has happened yet: there is nothing to choose some of, and as many as fit are seen.
 */
export const eachOf = ({ together, each, limit }: FindingsOptions, isFew: boolean): number =>
  isFew ? MAX_ROWS : together ? each : limit;
