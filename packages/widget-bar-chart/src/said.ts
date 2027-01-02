/**
 * What is said of some bars, already written (ADR 0336): the figure over them and what each part is.
 * It goes with the rows someone chose, or with all of them.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import type { GoodWhen } from "@mixto/widgets-kit/choices";
import { type ColumnGroup, canGather, stackColumn } from "@mixto/widgets-kit/columns";
import {
  amountOf,
  calledDifference,
  type FigureTexts,
  type Measure,
  type SharedTranslate,
  type Summary,
  summaryOf,
  type WholeFigure,
} from "@mixto/widgets-kit/figures";
import { type SaidSummary, saySummary } from "@mixto/widgets-kit/headline";
import { lineSample } from "@mixto/widgets-kit/legend";
import { toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { toneOf } from "@mixto/widgets-kit/plot-columns";
import { type BarContrast, type BarPart, type Seen, sharesOf } from "./model";
import type { BarOptions } from "./options";
import type { SaidPart } from "./parts";
import { type RowColumn, totalOf } from "./rows";

/** A measure of only some of its rows: the others are as if they were not there. */
export const within = <T extends Measure>(own: T, range: ColumnGroup | null): T =>
  range === null ? own : { ...own, values: own.values.slice(range.from, range.to + 1) };

/** What writes the figures over some bars. */
export interface Sayer {
  readonly chosen: BarOptions;
  readonly goodWhen: GoodWhen;
  readonly write: Writers;
  readonly shared: SharedTranslate;
  /** How some rows are called: their dates, the name of one or how many they are. */
  readonly when: (range: ColumnGroup | null, of?: WidgetColumn) => string;
  /** What those rows are compared with: some of them, not with all of the other period. */
  readonly against: (contrast: BarContrast, range: ColumnGroup | null) => BarContrast;
  /** Whether what goes along the axis is time: only then the last one is the one of now. */
  readonly dated: boolean;
  /** What the source says of some series in all the rows (ADR 0426): of several, added up. */
  readonly whole: (
    about: readonly BarPart[],
    contrast: BarContrast | null,
  ) => WholeFigure | null | undefined;
}

/**
 * The figure that sums up some rows. What is not added up has the one its source said for all of
 * them. Without it, it has a last value along time, and among names it has none: the last name is
 * not more than the others.
 */
export function sumUp(
  own: Measure,
  about: readonly BarPart[],
  contrast: BarContrast | null,
  range: ColumnGroup | null,
  { chosen, dated, whole }: Pick<Sayer, "chosen" | "dated" | "whole">,
): Summary | null {
  const seen = within(own, range);
  const alone = seen.values.length === 1;
  const last = dated && chosen.headline === "last";
  // One level for all of them is not a total they are measured against.
  const against = contrast && (alone || contrast.kind !== "limit") ? contrast : null;
  const told = alone || range !== null ? undefined : whole(about, against);
  if (!alone && !dated && !told && !canGather(own.column)) return null;
  return summaryOf(seen, against && within(against, range), last ? "last" : "total", told);
}

export function sayRows(
  name: string,
  own: Measure,
  /** The series the figure is of: several, what they add up to. */
  about: readonly BarPart[],
  contrast: BarContrast | null,
  range: ColumnGroup | null,
  sayer: Sayer,
): SaidSummary | null {
  const summary = sumUp(own, about, contrast, range, sayer);
  if (!summary) return null;
  const { chosen, goodWhen, write, shared, when, against } = sayer;
  const at = summary.row === null ? null : summary.row + (range?.from ?? 0);
  const rows = at === null ? range : { from: at, to: at };
  return saySummary({
    name,
    when: when(rows, own.column),
    own,
    contrast: contrast && against(contrast, rows),
    summary,
    // What a bar goes against is a level: it is drawn as a line.
    swatch: lineSample({ inColumns: true, color: contrast?.color }),
    form: chosen.form,
    changeDecimals: chosen.changeDecimals,
    goodWhen,
    write,
    shared,
  });
}

/** The parts of a total in some rows, with how much each one changed. */
export function sayParts(
  view: WidgetResult,
  parts: readonly BarPart[],
  period: (part: BarPart) => BarContrast | null,
  range: ColumnGroup | null,
  sayer: Sayer,
): readonly SaidPart[] {
  const { write, chosen, goodWhen, shared } = sayer;
  const summed = parts.map((one) => ({
    one,
    said: sumUp(one.own, [one], period(one), range, sayer),
  }));
  const amounts = summed.map(({ said }) => said?.value ?? null);
  // As if each part were a row: a share is only said of what adds up to a whole.
  const shares = sharesOf(view, {
    column: stackColumn(parts.map(({ own }) => own.column)),
    values: amounts,
  });
  return summed.map(({ one, said }, at): SaidPart => {
    const { part, own, key, swatch, accent } = one;
    const share = shares?.[at] ?? null;
    const change = said?.pair
      ? write.change(
          own.column,
          chosen.form,
          said.pair.value,
          said.pair.base,
          own.column,
          chosen.changeDecimals ?? 0,
        )
      : null;
    const tone = toneOf(change?.change ?? null, goodWhen);
    return {
      key,
      name: part.name,
      swatch,
      accent,
      text:
        toNumber(said?.value) === null ? "–" : write.value(own.column, chosen.form)(said?.value),
      share: shares ? (share ?? 0) : null,
      shareText: share === null || !chosen.showShare ? null : write.share(share),
      change:
        change === null || change.change === null || chosen.differences === "none"
          ? null
          : {
              text: change.points ? shared("points", { value: change.text }) : change.text,
              tone,
              word:
                tone === "up" || tone === "down"
                  ? shared(`tone.${tone === "up" ? "good" : "bad"}`)
                  : "",
            },
    };
  });
}

/** The figures of each row of a table of names, from the ones that say the most. */
export function rowColumns(
  view: WidgetResult,
  { shown, quiet, together }: Seen,
  told: BarPart | null,
  own: { readonly name: string; readonly measure: Measure } | null,
  contrasts: readonly BarContrast[],
  sayer: Sayer,
  texts: { readonly share: string } & Pick<FigureTexts, "called" | "versus">,
): readonly RowColumn[] {
  const { write, chosen, goodWhen, shared } = sayer;
  const value = (key: string, name: string, { column, values }: Measure): RowColumn => {
    const text = write.value(column, chosen.form);
    const said = (one: unknown) => (toNumber(one) === null ? NOTHING : text(one));
    return {
      key,
      name,
      values,
      text: (row) => said(values[row]),
      together: (rows) => {
        const total = totalOf(column, values, rows);
        return total === null ? null : said(total);
      },
    };
  };
  const main = own ?? (told ? { name: told.part.name, measure: told.own } : null);
  const found: RowColumn[] = [];
  if (main) {
    const { column, values } = main.measure;
    found.push(value("own", main.name, main.measure));
    for (const contrast of contrasts) {
      const amounts = chosen.differences === "amount";
      const between = (one: unknown, base: unknown) => {
        const change = write.change(
          column,
          chosen.form,
          one,
          base,
          contrast.column,
          chosen.changeDecimals ?? 0,
        );
        const amount = amountOf(one, base);
        if (change.change === null || amount === null) return null;
        if (amounts && !change.points) {
          return { size: amount, text: write.value(column, chosen.form, true)(amount), change };
        }
        const text = change.points ? shared("points", { value: change.text }) : change.text;
        return { size: change.change, text, change };
      };
      const each = values.map((one, row) => between(one, contrast.values[row]));
      const apart: RowColumn = {
        key: `change:${contrast.key}`,
        name: calledDifference(texts, contrast.name, contrasts.length < 2),
        values: each.map((one) => one?.size ?? null),
        bars: values,
        text: (row) => each[row]?.text ?? NOTHING,
        tone: (row) => toneOf(each[row]?.change.change ?? null, goodWhen),
        together: (rows) => {
          if (contrast.kind === "limit") return null;
          // Only of those that have both: a new one has nothing to be compared with.
          const both = rows.filter(
            (row) => toNumber(values[row]) !== null && toNumber(contrast.values[row]) !== null,
          );
          return (
            between(totalOf(column, values, both), totalOf(column, contrast.values, both))?.text ??
            null
          );
        },
      };
      if (chosen.differences !== "none") found.push(apart);
      if (chosen.showComparedValue) {
        found.push(value(`base:${contrast.key}`, contrast.lead, contrast));
      }
    }
    const shares = chosen.showShare ? sharesOf(view, main.measure) : null;
    if (shares) {
      const text = (share: number | null) => (share === null ? NOTHING : write.share(share));
      found.push({
        key: "share",
        name: texts.share,
        values: shares,
        bars: values,
        text: (row) => text(shares[row] ?? null),
        together: (rows) => text(rows.reduce((sum, row) => sum + (shares[row] ?? 0), 0)),
      });
    }
  }
  const others = together === "one" ? quiet : [...shown.filter((one) => one !== told), ...quiet];
  return [...found, ...others.map((one) => value(one.key, one.part.name, one.own))];
}

const NOTHING = "–";
