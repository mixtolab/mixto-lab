/**
 * The columns of the dates of a figure in its range (ADR 0376): the ones that fit with their figures
 * and, under them, how far out of the range each one was. A date is never gathered with others: what
 * is asked is where each one was.
 */
import { createFormatter, type FormatEnvironment } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import type { ColumnGroup } from "@mixto/widgets-kit/columns";
import {
  type FigureTexts,
  headsOf,
  type Measure,
  type RowWriter,
  type ShownLine,
  type StripAsked,
  stripsView,
} from "@mixto/widgets-kit/figures";
import {
  columnsIn,
  datedResult,
  namesIn,
  sparseHeads,
  type TriedLevel,
} from "@mixto/widgets-kit/named-columns";
import type { Writers } from "@mixto/widgets-kit/numbers";
import {
  type PlotHead,
  type PlotRoom,
  type PlotRow,
  type PlotSplit,
  splitOf,
} from "@mixto/widgets-kit/plot-columns";
import { MARGIN_STEPS } from "@mixto/widgets-kit/series";
import type { BulletOptions } from "./options";
import { alarmTone } from "./paint";
import type { Reading } from "./read";
import type { Sayer } from "./say";
import { edgesOf } from "./zones";

export type Dated = Extract<Reading, { kind: "dates" }>;

const EDGE = 6;
/** What the point of the last date takes at its right. */
const LAST = 10;
/** Between the name of a zone and the limit written beside it, in letters. */
const APART = "mm";

export interface RangeColumns {
  readonly split: PlotSplit;
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  readonly corner: string | null;
  /** The figures over the drawing; none, they do not fit or were not asked for. */
  readonly rows: readonly PlotRow[];
  /** What each date is called on its own, whole. */
  readonly names: readonly string[];
  /** The first date and the last one, as short as they are over their columns. */
  readonly ends: readonly [string, string];
}

/** An instant, and how it is read: in the zone of the page, or as it was written if it has none. */
const MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/;

/** The heads of some instants: their hour and, where a day starts, that day. */
function momentHeads(
  keys: readonly unknown[],
  names: readonly string[],
  environment: FormatEnvironment,
): { readonly heads: readonly PlotHead[]; readonly corner: string | null } {
  const inZone = createFormatter({ ...environment, timeZone: environment.timeZone ?? "UTC" });
  const asWritten = createFormatter({ ...environment, timeZone: "UTC" });
  const said = keys.map((key, at) => {
    const text = String(key);
    if (!MOMENT.test(text)) return { hour: names[at] ?? "", day: "" };
    const instant = text.endsWith("Z");
    const time = Date.parse(instant ? text : `${text.replace(" ", "T")}Z`);
    const mark = (unit: "minute" | "day") =>
      (instant ? inZone : asWritten).markLabel(time, { unit }) ?? "";
    return { hour: mark("minute"), day: mark("day") };
  });
  const [first] = said;
  const oneDay = said.every(({ day }) => day === first?.day);
  return {
    corner: oneDay ? (first?.day ?? null) : null,
    heads: said.map(({ hour, day }, at) => ({
      text: hour,
      full: names[at] ?? hour,
      ...(oneDay ? {} : { under: day === said[at - 1]?.day ? "" : day }),
    })),
  };
}

/** The dates as they are tried in columns: each one on its own, called by what it lasts. */
function datesIn(
  reading: Dated,
  room: PlotRoom,
  write: Writers,
  environment: FormatEnvironment & { readonly weekStart: number },
): {
  readonly keys: Measure;
  readonly level: TriedLevel;
  /** The heads that say which date they are of without the one before: for when not all fit. */
  readonly loose: readonly PlotHead[];
  readonly names: readonly string[];
} {
  const { axis, column, keys, places, step } = reading;
  const values = places.map(({ value }) => value);
  const each = keys.map((_, at) => ({ from: at, to: at }));
  if (axis?.type !== "date") {
    const names = keys.map((key) => write.of(axis)(key));
    // An instant has no even place in a table: here it goes by its order, like a name.
    const named: WidgetColumn = { name: axis?.name ?? "axis", type: "text", role: "dimension" };
    const level = { level: "row" as const, groups: each, ...momentHeads(keys, names, environment) };
    return { keys: { column: named, values: names }, level, loose: level.heads, names };
  }
  const { main, keys: dated } = datedResult(axis, column, keys, values);
  const names = namesIn(main, dated, "", write, environment);
  const [level] = columnsIn(main, dated, "", room, environment, write, true);
  const known: TriedLevel = level ?? { level: "row", groups: each, heads: [], corner: null };
  if (step !== "day") return { keys: dated, level: known, loose: known.heads, names };
  // Days without those on which nothing is measured are still days one after another.
  const days = headsOf({ keys, axis }, each, write, environment, { daily: true });
  const { heads: loose } = headsOf({ keys, axis }, each, write, environment, {
    daily: false,
    starts: null,
  });
  return { keys: dated, level: { ...known, ...days }, loose, names };
}

/**
 * How far out each one was, written like the figures over it. One so small that it would read as
 * nothing has a form of its own, which its row says.
 */
function outIn(
  row: RowWriter,
  column: WidgetColumn | undefined,
  out: readonly (number | null)[],
  like: readonly unknown[],
): ReturnType<RowWriter> {
  const alike = row(column, out, undefined, { withSign: true, like });
  const lost = alike.figures.some(({ text }, at) => (out[at] ?? 0) !== 0 && !/[1-9]/.test(text));
  return lost ? row(column, out, undefined, { withSign: true }) : alike;
}

export function rangeColumns({
  reading,
  room,
  chosen,
  say,
  write,
  environment,
  texts,
}: {
  reading: Dated;
  room: PlotRoom;
  chosen: BulletOptions;
  say: Sayer;
  write: Writers;
  environment: FormatEnvironment & { readonly weekStart: number };
  texts: FigureTexts;
}): RangeColumns {
  const { t } = say;
  const { places, lasts, column, now } = reading;
  const { keys, level, loose, names } = datesIn(reading, room, write, environment);
  const zones = places[now]?.zones ?? [];
  const limits = chosen.showScale ? edgesOf(zones).map(say.bare) : [];
  const widest = (some: readonly string[]) =>
    some.reduce((a, b) => (room.widthOf(b) > room.widthOf(a) ? b : a), "");
  // Beside the drawing, the name of each zone and the limits between them.
  const beside =
    zones.length > 0 ? [`${widest(zones.map(({ name }) => name))}${APART}${widest(limits)}`] : [];
  const marked = (heads: readonly PlotHead[]) =>
    heads.map((head, at) => (at === now ? { ...head, now: true } : head));

  const eachIn = ({ start, end }: PlotSplit) => (room.width - start - end) / places.length;
  const sparse = (each: number) => sparseHeads(loose, each, now, room);
  /** The last date is wider than its column, or its point: without this, the edge would cut it. */
  const roomAfter = (each: number) => {
    const last = Math.max(LAST, room.widthOf(loose.at(-1)?.text ?? "") / 2 + EDGE);
    const beyond = last - each / 2;
    return beyond <= 0
      ? null
      : (MARGIN_STEPS.find((step) => room.margins[step] >= beyond) ?? "medium");
  };
  const [first, last] = [loose[0], loose.at(-1)];
  const ends = [first?.text ?? "", last?.text ?? ""] as const;

  if (chosen.figures === "table") {
    const own: ShownLine = {
      column,
      values: places.map(({ value }) => value),
      key: "value",
      name: t("each", { step: lasts }),
      swatch: undefined,
      projected: null,
    };
    const asked: StripAsked = {
      lines: [own],
      contrasts: [],
      chosen: null,
      choose: () => {},
      differences: "none",
      showValues: true,
      changeDecimals: null,
      goodWhen: "neither",
      form: chosen,
      named: true,
      more: (_, row) => {
        if (!chosen.showBack || !places.some(({ judged }) => judged?.known)) return [];
        const name = t("outside", { ...say.home });
        const out = places.map(({ judged }) => (judged?.off ? say.tidy(judged.out) : null));
        const written = say.percent
          ? row(
              { name: "", type: "decimal", role: null, decimals: 1 },
              out.map((one) => (one === null ? null : one * 100)),
              undefined,
              { withSign: true },
            )
          : outIn(row, column, out, own.values);
        return [
          {
            key: "out",
            name: say.percent ? texts.inPoints(name) : name,
            unit: say.percent ? undefined : written.unit,
            figures: written.figures.map((figure, at) =>
              out[at] === null
                ? { text: "", tone: "quiet" }
                : { ...figure, tone: alarmTone(chosen) },
            ),
          },
        ];
      },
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
    /** The figures of all of them may fit where the names of all of them do not. */
    const tried = [
      { all: true, columns: level, right: null },
      {
        all: false,
        columns: { ...level, corner: null, heads: loose, needs: loose.map(() => 0) },
        right: roomAfter((room.width - (room.names[2] ?? 0)) / places.length),
      },
    ];
    for (const { all, columns, right } of tried) {
      const table = {
        keys: keys.values,
        axis: keys.column,
        columnDays: "auto" as const,
        columns: [columns],
        margins: { left: null, right },
      };
      const view = stripsView(table, [asked], room, write, environment, said, beside);
      const [strip] = view?.strips ?? [];
      if (!view || !strip) continue;
      // What is said over them already has their unit; in thousands, only the table says so.
      const rows = [...strip.above, ...strip.below].map((row) =>
        chosen.showSummary && row.unit !== undefined && !inThousands.has(row.unit)
          ? { ...row, unit: undefined }
          : row,
      );
      const { split, groups, heads, corner } = view;
      const fitting = all ? heads : sparse(eachIn(split));
      return { split, groups, heads: marked(fitting), corner, rows, names, ends };
    }
  }

  const splitWith = (right: Parameters<typeof splitOf>[2]["right"]) =>
    splitOf(room, beside, { left: beside.length === 0 ? "small" : null, right });
  const split = splitWith(roomAfter(eachIn(splitWith(null))));
  return {
    split,
    groups: level.groups,
    heads: marked(sparse(eachIn(split))),
    corner: null,
    rows: [],
    names,
    ends,
  };
}
