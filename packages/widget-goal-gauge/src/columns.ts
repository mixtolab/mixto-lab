/**
 * The columns of the dates of a goal (ADR 0367): which ones fit with their figures, and what is
 * written over each one when they do not. The figures are those of every widget with columns
 * (`stripsView`); here are only the ones that a goal adds.
 */
import type { FormatEnvironment } from "@mixto/core/format";
import type { WidgetResult } from "@mixto/widgets";
import type { ColumnGroup } from "@mixto/widgets-kit/columns";
import {
  type Contrast,
  type FigureTexts,
  type Measure,
  type ShownLine,
  type StripAsked,
  stripsView,
} from "@mixto/widgets-kit/figures";
import { columnsIn, type TriedLevel } from "@mixto/widgets-kit/named-columns";
import type { Writers } from "@mixto/widgets-kit/numbers";
import {
  endsWith,
  type PlotHead,
  type PlotRoom,
  type PlotRow,
  type PlotSplit,
  splitOf,
} from "@mixto/widgets-kit/plot-columns";
import { MARGIN_STEPS, type MarginStep } from "@mixto/widgets-kit/series";
import type { GoalOptions } from "./options";
import { neededIn } from "./pace";
import type { Reading } from "./read";
import type { Sayer } from "./say";

export type Dated = Extract<Reading, { kind: "run" | "level" }>;

/** From how wide a cell there is room for what goes after the last date. */
export const ROOMY = 480;
/** The mark of how far the close is from the goal, before its figure. */
const BRACKET = 26;
const AIR = 16;
const EDGE = 6;
/** The narrowest column that still has a line at each side. */
const LEAST = 14;
/** What a sample takes beside its name, in letters: the names are measured as text. */
const SAMPLE = "mmm";

export interface GoalColumns {
  readonly split: PlotSplit;
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  readonly corner: string | null;
  /** The figures over the drawing; `null`, they do not fit or were not asked for. */
  readonly rows: readonly PlotRow[] | null;
  /** The names of what is drawn fit beside it. */
  readonly beside: boolean;
  /** After the last date there is room for where it ends. */
  readonly closes: boolean;
}

/** The dates as a result of their own: also those that did not come, and those still to come. */
export function datesResult({ axis, column, dates, values }: Dated): {
  readonly main: WidgetResult;
  readonly keys: Measure;
} {
  const when = axis ?? { name: "axis", type: "date" as const, role: "dimension" as const };
  const what = column ?? { name: "value", type: "decimal" as const, role: "measure" as const };
  return {
    main: {
      columns: [when, what],
      rows: dates.days.map((day, at) => [day, values[at] ?? null]),
      slots: { axis: [when.name], value: [what.name] },
      restRow: null,
      rowsBeforeLimit: dates.days.length,
      truncated: false,
    },
    keys: { column: when, values: dates.days },
  };
}

/** The heads that fit in columns of this width, counted from the one of now. */
function sparse(level: TriedLevel, each: number, now: number, room: PlotRoom): readonly PlotHead[] {
  const widest = Math.max(...level.heads.map(({ text }) => room.widthOf(text)));
  const every = Math.max(1, Math.ceil((widest + AIR) / each));
  return level.heads.map((head, at) =>
    Math.abs(at - now) % every === 0
      ? { full: head.full, text: head.text, loose: true }
      : { full: head.full, text: "" },
  );
}

const placeOf = (groups: readonly ColumnGroup[], row: number) =>
  groups.findIndex(({ from, to }) => from <= row && row <= to);

export function goalColumns({
  reading,
  room,
  chosen,
  say,
  names,
  write,
  environment,
  texts,
}: {
  reading: Dated;
  room: PlotRoom;
  chosen: GoalOptions;
  say: Sayer;
  /** What is drawn, as it is called beside the drawing. */
  names: readonly string[];
  write: Writers;
  environment: FormatEnvironment & { readonly weekStart: number };
  texts: FigureTexts;
}): GoalColumns {
  const { t } = say;
  const { main, keys } = datesResult(reading);
  const { passed } = reading.of;
  const now = passed - 1;
  const estimate = reading.kind === "run" ? reading.of.estimate : null;
  const closes = estimate !== null && room.width >= ROOMY;
  /** What goes after the dates: how far the close is and, in a table, the close and the goal. */
  const afterWith = (figures: readonly string[]) => {
    if (!estimate || !closes) return { after: null, end: 0 };
    const gap = room.widthOf(say.gap(estimate.close - reading.of.goal)) + BRACKET;
    return endsWith(room, Math.max(gap, ...[t("close"), ...figures].map(room.widthOf)) + EDGE);
  };
  /** Where the dates go: what is after them is not theirs. */
  const insideOf = ({ end }: { readonly end: number }): PlotRoom => ({
    ...room,
    width: room.width - end,
  });
  const triedIn = (inside: PlotRoom) =>
    columnsIn(main, keys, "", inside, environment, write, true).filter(
      // What is looked at one by one is not gathered.
      ({ level }) => reading.kind === "run" || level === "row",
    );
  const marked = (groups: readonly ColumnGroup[], heads: readonly PlotHead[]) => {
    const at = placeOf(groups, now);
    return heads.map((head, index) => (index === at ? { ...head, now: true } : head));
  };

  if (chosen.figures === "table") {
    const after = afterWith(
      estimate ? [say.amount(estimate.close), say.amount(reading.of.goal)] : [],
    );
    const inside = insideOf(after);
    const tried = triedIn(inside);
    const own: ShownLine = {
      column: reading.column,
      values: reading.values.map((value, at) =>
        at < passed ? (value ?? (reading.kind === "run" ? 0 : null)) : null,
      ),
      key: "value",
      name: t("each", { step: reading.dates.step }),
      swatch: undefined,
      projected: estimate
        ? reading.values.map((_, at) =>
            at < passed ? null : say.tidy(estimate.each[at - passed] ?? 0),
          )
        : null,
    };
    const goal: Contrast | null =
      reading.kind === "level"
        ? {
            key: "goal",
            name: say.goalName,
            lead: say.goalName,
            position: null,
            column: reading.column,
            values: reading.of.goals,
          }
        : null;
    const asked: StripAsked = {
      lines: [own],
      contrasts: goal ? [goal] : [],
      chosen: goal,
      choose: () => {},
      differences: "amount",
      showValues: true,
      changeDecimals: null,
      goodWhen: say.goodWhen,
      form: chosen,
      // What is over it says how much there is in all, and this row, how much in each date.
      named: true,
      more: (groups, row) => {
        if (reading.kind !== "run") return [];
        const needed = groups.map(({ from, to }) => say.tidy(neededIn(reading.of, from, to)));
        return [
          {
            key: "needed",
            name: t("toReach", { target: chosen.target }),
            ...row(reading.column, needed),
          },
        ];
      },
    };
    const beside = names.map((name) => `${SAMPLE}${name}`);
    const table = {
      keys: keys.values,
      axis: keys.column,
      columnDays: "auto" as const,
      columns: tried,
      margins: { left: null, right: null },
    };
    const inThousands = new Set<string>();
    const said: FigureTexts = {
      ...texts,
      thousands: (unit) => {
        const name = texts.thousands?.(unit) ?? "";
        inThousands.add(name);
        return name;
      },
    };
    const view = stripsView(table, [asked], inside, write, environment, said, beside);
    const [strip] = view?.strips ?? [];
    if (view && strip) {
      const { level = "row" } = tried.find(({ groups }) => groups === view.groups) ?? {};
      const step = level === "row" ? reading.dates.step : level;
      const [first] = strip.above;
      /** A row that fits whole or, if not, without what is said over it. A name cut says nothing. */
      const fitted = (row: PlotRow): PlotRow => {
        const { name, unit } = row;
        if (unit === undefined) return row;
        if (room.widthOf(`${name} ${unit}`) + room.inset + EDGE <= view.split.start) return row;
        const alone = { ...row, unit: undefined };
        // In thousands, only the table says so.
        if (chosen.showSummary && !inThousands.has(unit)) return alone;
        if (row.key !== "value") return unit === first?.unit ? alone : row;
        return { ...alone, name: `${unit.charAt(0).toLocaleUpperCase()}${unit.slice(1)}` };
      };
      const rows = [...strip.above, ...strip.below].map((row): PlotRow => {
        const named = fitted(row.key === "value" ? { ...row, name: t("each", { step }) } : row);
        if (!estimate || after.after === null) return named;
        return row.key === "value"
          ? { ...named, end: { text: say.amount(estimate.close), tone: "quiet" } }
          : { ...named, end: { text: say.amount(reading.of.goal), tone: "quiet" } };
      });
      const widest = Math.max(...beside.map(room.widthOf)) + room.inset;
      return {
        split: { ...view.split, ...after },
        groups: view.groups,
        heads: marked(view.groups, view.heads),
        corner: view.corner,
        rows,
        beside: widest <= view.split.start,
        closes,
      };
    }
  }

  const after = afterWith([]);
  const inside = insideOf(after);
  const tried = triedIn(inside);
  const ticks = chosen.figures === "none" ? [] : ticksOf(reading).map((tick) => say.amount(tick));
  const splitWith = (right: MarginStep | null) =>
    splitOf(inside, ticks, { left: chosen.figures === "none" ? "small" : null, right });
  const eachIn = ({ start, end }: PlotSplit, columns: number) =>
    (inside.width - start - end) / columns;
  // Days so narrow that they cannot be told apart go by weeks or by months.
  const alone = splitWith(null);
  const level = tried.find(({ groups }) => eachIn(alone, groups.length) >= LEAST) ?? tried.at(-1);
  const groups = level?.groups ?? keys.values.map((_, at) => ({ from: at, to: at }));
  const each = eachIn(alone, groups.length);
  // The name of the last date is wider than its column: without this, the edge would cut it.
  const beyond = (room.widthOf(level?.heads.at(-1)?.text ?? "") - each) / 2 + EDGE;
  const split =
    closes || beyond <= EDGE
      ? { ...alone, ...after }
      : splitWith(MARGIN_STEPS.find((step) => room.margins[step] >= beyond) ?? "small");
  return {
    split,
    groups,
    heads: level
      ? marked(groups, sparse(level, eachIn(split, groups.length), placeOf(groups, now), room))
      : [],
    corner: null,
    rows: null,
    beside: false,
    closes,
  };
}

/** What the scale at the side says. */
export function ticksOf(reading: Dated): readonly number[] {
  if (reading.kind === "run") return [0, reading.of.goal / 2, reading.of.goal];
  const values = reading.values.filter((value) => value !== null);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return low === high ? [low] : [low, high];
}
