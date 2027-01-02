/** What is said over the drawings and beside a column that is pointed at (ADR 0361). */
import type { WidgetResult } from "@mixto/widgets";
import { canTotal } from "@mixto/widgets-kit/columns";
import {
  amountOf,
  type Contrast,
  type Measure,
  type SharedTranslate,
  type Summary,
  summaryOf,
  type WholeFigure,
} from "@mixto/widgets-kit/figures";
import { type SaidSummary, saySummary } from "@mixto/widgets-kit/headline";
import { oneForm, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import { type Finding, Told } from "@mixto/widgets-kit/told";
import type { ComboOptions } from "./options";
import type { Main } from "./plan";
import type { Relation, Step } from "./together";

export type ComboTranslate = (
  key:
    | "highestAt"
    | "estimated"
    | "opposite"
    | "same"
    | "oppositeNamed"
    | "sameNamed"
    | "highest"
    | "highestLowest"
    | "times"
    | "steps"
    | "tell"
    | "since.opposite"
    | "since.up"
    | "since.down"
    | "since.other",
  values?: Readonly<Record<string, string | number>>,
) => string;

/** The row of the highest value; the one that gathers the others is not one more. */
const highestOf = ({ values }: Measure, rest: number | null): number | null =>
  values.reduce<number | null>((best, value, row) => {
    const known = toNumber(value);
    if (known === null || row === rest) return best;
    return best === null || known > (toNumber(values[best]) ?? 0) ? row : best;
  }, null);

const alone = ({ values }: Measure, contrast: Contrast | null, row: number): Summary => {
  const base = contrast?.values[row];
  const known = toNumber(base) !== null;
  return {
    value: values[row],
    row,
    pair: known ? { value: values[row], base } : null,
    partial: false,
  };
};

/**
 * What sums up a measure: over dates all of it, as its rows or its source say (ADR 0426), or the last
 * one if nobody could ask it. Over names, the bars if they add up, and if not the highest one: the
 * last is only the one that was written last.
 */
function sumUp(
  { own, contrast }: Main,
  {
    dated,
    bars,
    rest,
    whole,
  }: {
    dated: boolean;
    bars: boolean;
    rest: number | null;
    whole: WholeFigure | null | undefined;
  },
): { summary: Summary; how: "total" | "last" | "highest" } | null {
  if (dated || (bars && canTotal(own.column))) {
    const summary = summaryOf(own, contrast, "total", whole);
    return summary && { summary, how: summary.row === null ? "total" : "last" };
  }
  const row = highestOf(own, rest);
  return row === null ? null : { summary: alone(own, contrast, row), how: "highest" };
}

export interface Sayer {
  readonly main: WidgetResult;
  readonly dated: boolean;
  readonly chosen: ComboOptions;
  readonly names: readonly string[];
  /** From when to when all of it goes, or that it is all of it. */
  readonly span: string;
  /** What the source says of a measure in all the rows. */
  readonly whole: (one: Main) => WholeFigure | null | undefined;
  readonly write: Writers;
  readonly t: ComboTranslate;
  readonly shared: SharedTranslate;
}

/** The figure of a measure, as it is said large. */
export function sayMain(
  one: Main,
  name: string,
  which: "bars" | "lines",
  open: boolean,
  { main, dated, chosen, names, span, whole, write, t, shared }: Sayer,
): SaidSummary | null {
  const found = sumUp(one, {
    dated,
    bars: which === "bars",
    rest: main.restRow,
    whole: whole(one),
  });
  if (!found) return null;
  const { summary, how } = found;
  const at = summary.row === null ? "" : (names[summary.row] ?? "");
  const goodWhen = which === "bars" ? chosen.barsGoodWhen : chosen.linesGoodWhen;
  const said = saySummary({
    name,
    when: how === "total" ? span : how === "last" ? at : t("highestAt", { name: at }),
    own: one.own,
    contrast: one.contrast,
    summary,
    swatch: "",
    form: which === "bars" ? chosen.leftForm : chosen.rightForm,
    changeDecimals: chosen.changeDecimals,
    goodWhen: open && !chosen.judgeOpenPeriod ? "neither" : goodWhen,
    write,
    shared,
  });
  // With three figures side by side, only how much it changed fits beside each one: what it is
  // compared with is said in its row.
  return { ...said, base: null, amount: said.change === null ? said.amount : null };
}

/** The unit of the steps: ICU reads it, so that each language makes its own plural. */
const stepText = (t: ComboTranslate, step: Step, count: number) => t("steps", { step, count });

/** What the two measures have to do with each other, over its figure. */
export function sayRelation(
  relation: Relation,
  {
    bars,
    line,
    several,
    names,
    t,
  }: {
    readonly bars: string;
    readonly line: string;
    /** There are more than one of each: it is said of which. */
    readonly several: boolean;
    readonly names: readonly string[];
    readonly t: ComboTranslate;
  },
): Finding {
  if (relation.kind === "highest") {
    return {
      label: t(relation.lowest ? "highestLowest" : "highest", { bars, line }),
      figure: names[relation.rows[0]] ?? "",
      unit: "",
    };
  }
  const { way, rows, of, step } = relation;
  return {
    label: several ? t(way === "opposite" ? "oppositeNamed" : "sameNamed", { bars, line }) : t(way),
    figure: t("times", { count: rows.length, of }),
    unit: stepText(t, step, of),
  };
}

export const Together = ({
  said,
  marked,
  onMark,
  t,
}: {
  said: Finding;
  marked: boolean;
  /** `null`: there are no columns to tell apart. */
  onMark: (() => void) | null;
  t: ComboTranslate;
}) => <Told said={said} marked={marked} onMark={onMark} hint={t("tell")} />;

/** A measure as the card says it. */
export interface CardMeasure {
  readonly key: string;
  readonly name: string;
  readonly swatch: string;
  readonly own: Measure;
  readonly projected: readonly unknown[] | null;
  readonly contrast: Contrast | null;
  readonly form: ComboOptions["leftForm"];
}

export function ComboCard({
  row,
  names,
  dated,
  measures,
  bars,
  line,
  comparedSwatch,
  write,
  t,
}: {
  row: number;
  names: readonly string[];
  dated: boolean;
  measures: readonly CardMeasure[];
  /** The two that are looked at together. */
  bars: Measure | null;
  line: Measure | null;
  comparedSwatch: string;
  write: Writers;
  t: ComboTranslate;
}) {
  /** How much something moved since the row before; names have no before. */
  const movedIn = (values: readonly unknown[] | undefined) =>
    dated && row > 0 && values ? amountOf(values[row], values[row - 1]) : null;
  const lines = measures.flatMap(
    ({ key, name, swatch, own, projected, contrast, form }): CardLine[] => {
      const value = own.values[row];
      const ahead = projected?.[row];
      const goesOn = toNumber(value) === null && toNumber(ahead) !== null;
      const base = contrast?.values[row];
      const one = oneForm(form, [value, ahead, base]);
      const text = write.value(own.column, one);
      const moved = movedIn(own.values);
      return [
        {
          key,
          name: goesOn ? t("estimated", { name }) : name,
          text: text(goesOn ? ahead : value),
          swatch,
          strong: !goesOn,
          moved: moved === null ? undefined : write.value(own.column, one, true)(moved),
        },
        ...(contrast
          ? [
              {
                key: `${key}:compared`,
                name: contrast.lead,
                text: write.value(contrast.column, one)(base),
                swatch: comparedSwatch,
              },
            ]
          : []),
      ];
    },
  );
  const [bar, point] = [movedIn(bars?.values), movedIn(line?.values)];
  const when = names[row - 1] ?? "";
  const way =
    bar === null || point === null || bar === 0 || point === 0
      ? "since.other"
      : bar * point < 0
        ? "since.opposite"
        : bar > 0
          ? "since.up"
          : "since.down";
  const moves = lines.some(({ moved }) => moved !== undefined);
  return (
    <PlotCard
      title={names[row] ?? ""}
      lines={lines}
      outcome={null}
      note={moves ? t(way, { when }) : null}
    />
  );
}
