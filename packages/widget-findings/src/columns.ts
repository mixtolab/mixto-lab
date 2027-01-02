/** Which figures go beside each name, and how much room they leave for it (ADR 0411). */
import type { Series } from "./news";
import type { FindingsOptions } from "./options";
import { type Group, type GroupKey, MARKED, ROW, type Row, TALL } from "./rows";
import type { Sayer } from "./say";

export type FigureColumn = "since" | "figure" | "share" | "rank" | "change";

/** What each one says; empty if there is nothing to say. */
export function cellOf(column: FigureColumn, { one, news: [first] }: Row, say: Sayer): string {
  const last = one.values.length - 1;
  const { t } = say;
  if (column === "since") return first ? say.since(first) : "";
  if (column === "figure") return say.bareOf(one, last);
  if (column === "share") return say.shareOf(one, last) ?? t("none");
  if (column === "change") return say.change(one, last) ?? t("none");
  return one.rank === null || one.at < 0 ? "" : t("ordinal", { place: one.rank });
}

/** Since when, where it is the same for all those of a group: it is said once over them. */
export function sharedSince(groups: readonly Group[], say: Sayer): ReadonlyMap<GroupKey, string> {
  const shared = new Map<GroupKey, string>();
  for (const { key, rows } of groups) {
    // Without what happened over them, each one says its own.
    if (key === "all" || key === "quiet" || rows.length < 2) continue;
    const [since, ...others] = new Set(rows.map((row) => cellOf("since", row, say)));
    if (since && others.length === 0) shared.set(key, since);
  }
  return shared;
}

export function headOf(column: FigureColumn, say: Sayer): string {
  if (column === "since") return "";
  if (column === "figure") return say.lastly ? say.shortDate(say.lastly) : "";
  return say.t(({ rank: "place", share: "ofItsGoal", change: "change" } as const)[column]);
}

/** Between the figures, and the padding at both sides. */
const AIR = 12;
const LEAST_NAME = 92;
const MARK = 36;
/** What tells what happened, before since when. */
const SIGN = 20;
/** What goes first when a name has no room. */
const LEAVING: readonly FigureColumn[] = ["rank", "since", "share", "change"];

export interface Shown {
  /**
   * In how many columns the list goes, of those that fit: fewer, if that way there is room for
   * everything somebody asked to see of each one.
   */
  readonly listIn: (most: number) => number;
  /** Those that go beside a name when the list takes that many columns. */
  readonly columnsIn: (count: number) => readonly FigureColumn[];
  /** Whether a name goes in one line, in a list of that many columns. */
  readonly unitsOf: (row: Row, count: number) => number;
}

export function shownColumns({
  rows,
  chosen,
  say,
  width,
  inset,
  widthOf,
}: {
  rows: readonly Row[];
  chosen: FindingsOptions;
  say: Sayer;
  width: number;
  inset: number;
  /** With the letter of the rows. */
  widthOf: (text: string) => number;
}): Shown {
  const wanted: readonly FigureColumn[] = [
    ...(chosen.showSince ? (["since"] as const) : []),
    ...(chosen.showFigure ? (["figure"] as const) : []),
    ...(chosen.showShare ? (["share"] as const) : []),
    ...(chosen.showRank ? (["rank"] as const) : []),
    ...(chosen.change === "none" ? [] : (["change"] as const)),
  ];
  const wide = new Map<FigureColumn, number>();
  for (const column of wanted) {
    const said = rows.map((row) => cellOf(column, row, say));
    // One that has nothing to say of anybody is not there.
    if (said.every((text) => text === "" || text === say.t("none"))) continue;
    const sign = column === "since" && !chosen.together ? SIGN : 0;
    wide.set(column, AIR + sign + Math.max(widthOf(headOf(column, say)), ...said.map(widthOf)));
  }
  const roomWith = (shown: readonly FigureColumn[], count: number) =>
    width / count -
    inset * 2 -
    (chosen.showMarks ? MARK : 0) -
    shown.reduce((sum, column) => sum + (wide.get(column) ?? 0), 0);
  const kept = new Map<number, readonly FigureColumn[]>();
  const columnsIn = (count: number): readonly FigureColumn[] => {
    const known = kept.get(count);
    if (known) return known;
    let shown: readonly FigureColumn[] = [...wide.keys()];
    for (const column of LEAVING) {
      if (shown.length < 2 || roomWith(shown, count) >= LEAST_NAME) break;
      shown = shown.filter((one) => one !== column);
    }
    kept.set(count, shown);
    return shown;
  };
  const named = new Map<Series, number>();
  const listIn = (most: number) => {
    for (let count = most; count > 0; count -= 1) {
      if (columnsIn(count).length === wide.size) return count;
    }
    return most;
  };
  return {
    listIn,
    columnsIn,
    unitsOf: ({ one }, count) => {
      const size = named.get(one) ?? widthOf(say.name(one));
      named.set(one, size);
      if (size > roomWith(columnsIn(count), count)) return TALL.units;
      return chosen.showMarks ? MARKED.units : ROW.units;
    },
  };
}
