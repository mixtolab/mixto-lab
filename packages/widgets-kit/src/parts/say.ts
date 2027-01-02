/** How each thing of some parts is said, all of them the same way: names, figures and changes. */
import type { WidgetColumn } from "@mixto/widgets";
import { decimalsIn, toDecimals } from "../columns";
import { periodName, periodNames, type WriteAgainst } from "../compared-name";
import type { ComparisonNoteProps } from "../comparison-note";
import { listWriter } from "../even";
import type { SharedTranslate } from "../figures";
import { columnLabel } from "../name";
import { oneForm, type Writers } from "../numbers";
import { type FigureTone, toneOf } from "../plot-columns";
import type { WholeKind } from "../wholes";
import type { ChangeSaid, ColumnKey, PartsOptions } from "./options";
import { type Amount, changeOf, type Inner, type Part, type Reading } from "./reading";

type Values = Readonly<Record<string, string | number>>;
/** Writes what is said of some parts (`widgets.parts`): the kit does not know the language. */
export type PartsTranslate = (
  key:
    | "name"
    | "others"
    | "rest"
    | "gone"
    | "nothing"
    | "up"
    | "down"
    | "largest"
    | "half"
    | "over"
    | "under"
    | "of"
    | "rose"
    | "fell"
    | "same"
    | "both"
    | "was"
    | "ofPart"
    | "inPart"
    | "ofRise"
    | "ofFall"
    | "overIt"
    | "underIt"
    | "parts"
    | "skipped"
    | "inside"
    | "changesBy"
    | "changes"
    | "largestBy"
    | "largestOnes"
    | "belowZero"
    | "sortBy"
    | "fewer",
  values?: Values,
) => string;
/** What every widget says (`widgets.figures` and `widgets.shared`) and these do too. */
export type PartsFigures = WriteAgainst & ((key: "now" | "share" | "open") => string);
export type PartsShared = SharedTranslate &
  ComparisonNoteProps["t"] &
  ((key: "value" | "versus", values?: Values) => string) &
  ((key: "whole", values: { readonly kind: WholeKind }) => string);

/** The texts of a widget of parts, in the language of whoever looks. */
export interface PartsWords {
  readonly t: PartsTranslate;
  readonly figures: PartsFigures;
  readonly shared: PartsShared;
}

/** A change, in its two ways. */
export interface Said {
  readonly amount: string | null;
  readonly percent: string | null;
  readonly tone: FigureTone;
  /** Whether it is better or worse, for whoever does not see its color. */
  readonly word: string | null;
}
export type Compared = Pick<Part, "now" | "before">;

/** What goes in a place of the table. */
export interface Written {
  readonly text: string;
  readonly tone: FigureTone;
  readonly word: string | null;
}

export interface Sayer {
  readonly t: PartsTranslate;
  readonly name: (part: Part) => string;
  readonly inner: (one: Inner) => string;
  readonly value: (amount: Amount) => string;
  /** The whole goes with its own form: it may be in millions and its parts in thousands. */
  readonly whole: (amount: Amount) => string;
  readonly change: (one: Compared, whole?: boolean) => Said;
  readonly changed: (one: Compared, how: ChangeSaid, whole?: boolean) => string | null;
  readonly share: (share: number) => string;
  /** How much a figure is from that of the whole. */
  readonly apart: (amount: Amount) => string;
  readonly count: (count: number) => string;
  /** What a part, the measure, its two periods and the whole are called. */
  readonly part: string;
  readonly measure: string;
  readonly now: string;
  readonly before: string;
  readonly total: string;
  readonly within: string;
  readonly head: (column: ColumnKey) => string;
  /** The same without its dates, for when they take the room of the names. */
  readonly brief: (column: ColumnKey) => string;
  readonly cell: (column: ColumnKey, one: Compared) => Written;
  /** What share of the whole it is, and what it was. */
  readonly shareOf: (one: Compared, when?: "now" | "before") => number | null;
}

const COUNT: WidgetColumn = { name: "", type: "integer", role: null };
/** A percentage of something that started near zero is a figure nobody can read. */
const MOST = 9.995;

export function sayerOf({
  reading,
  chosen,
  write,
  t,
  figures,
  shared,
}: {
  reading: Reading;
  chosen: PartsOptions;
  write: Writers;
} & PartsWords): Sayer {
  const { main, measure, category, within, compares, pending, adds, shares, whole } = reading;
  const every = [...reading.parts, ...reading.below, ...(reading.rest ? [reading.rest] : [])];
  const { form, value, difference } = listWriter(
    write,
    measure,
    chosen,
    every.flatMap(({ now, before }) => [now.raw, before.raw]),
    every.map(changeOf),
  );
  const ownForm = oneForm(chosen, [whole.now.raw, whole.before.raw]);
  const [all, allSigned] = [write.value(measure, ownForm), write.value(measure, ownForm, true)];
  const goodWhen = pending && !chosen.judgeOpenPeriod ? "neither" : chosen.goodWhen;
  const count = write.of(COUNT);
  const nameOf = write.of(category);
  const innerOf = write.of(within);

  const change = (one: Compared, ofWhole = false): Said => {
    const { now, before } = one;
    const amount = changeOf(one);
    if (!compares || amount === null)
      return { amount: null, percent: null, tone: "quiet", word: null };
    const found = write.change(
      measure,
      form,
      now.raw ?? 0,
      before.raw,
      undefined,
      chosen.changeDecimals ?? undefined,
    );
    const tone = toneOf(found.points ? found.change : amount, goodWhen);
    const word = tone === "up" ? shared("tone.good") : tone === "down" ? shared("tone.bad") : null;
    // Between two percentages the difference already is in points.
    if (found.points) {
      return { amount: shared("points", { value: found.text }), percent: null, tone, word };
    }
    const relative =
      (before.value ?? 0) > 0 && (now.value ?? 0) >= 0 && Math.abs(found.change ?? 0) <= MOST;
    return {
      amount: (ofWhole ? allSigned : difference)(amount),
      percent: relative ? found.text : null,
      tone,
      word,
    };
  };

  const period = periodName(main, chosen.showPeriods, write, figures, chosen.comparedName.trim());
  const dates = compares && chosen.showPeriods ? periodNames(main, write) : null;
  const called = columnLabel(measure, shared("value"));
  const ownNow = chosen.nowName.trim();
  const now = ownNow || (dates?.current ?? called);
  const briefNow = ownNow || (dates === null ? called : figures("now"));
  // Beside «current», what it is compared with says how long before it is, and not its dates.
  const briefBefore =
    (dates === null ? period : periodName(main, false, write, figures, chosen.comparedName.trim()))
      ?.name ?? "";
  const before = chosen.comparedName.trim() || (dates?.compared ?? briefBefore);
  const total = chosen.totalLabel.trim() || shared("whole", { kind: reading.kind });
  const versus = (what: string) => shared("versus", { value: what });
  const headsWith = (one: string, other: string) => ({
    value: () => one,
    before: () => other,
    change: () => versus(other),
    percent: () => versus(other),
    share: () => (adds ? figures("share") : versus(all(whole.now.raw))),
  });
  const heads: Readonly<Record<ColumnKey, () => string>> = headsWith(now, before);
  const briefs: Readonly<Record<ColumnKey, () => string>> = headsWith(briefNow, briefBefore);
  /** Against the whole, and not against another period. */
  const apart = ({ raw, value: one }: Amount): string => {
    if (one === null || whole.now.value === null) return "";
    const found = write.change(measure, form, raw, whole.now.raw);
    return found.points
      ? shared("points", { value: found.text })
      : difference(toDecimals(one - whole.now.value, decimalsIn([raw, whole.now.raw])));
  };
  const shareOf = (one: Compared, when: "now" | "before" = "now"): number | null => {
    const { value: all } = whole[when];
    const { value: part } = one[when];
    return shares && all !== null && all > 0 && part !== null ? part / all : null;
  };
  /** What is gone is zero, and it went down all that it was: saying it twice says nothing. */
  const isGone = (one: Compared) => "kind" in one && one.kind === "gone";
  const plain = (text: string, tone: FigureTone = "quiet"): Written => ({ text, tone, word: null });
  const cells: Readonly<Record<ColumnKey, (one: Compared) => Written>> = {
    value: ({ now }) => plain(now.value === null ? "" : value(now.raw), "plain"),
    before: ({ before }) => plain(before.value === null ? "" : value(before.raw)),
    share: (one) => {
      if (isGone(one)) return plain("");
      if (!adds) return plain(apart(one.now));
      const share = shareOf(one);
      return plain(share === null ? "" : write.share(share));
    },
    change: (one) => {
      const { amount, tone, word } = change(one);
      return { text: amount ?? "", tone, word };
    },
    percent: (one) => {
      const { percent, tone } = isGone(one) ? { percent: "", tone: "quiet" as const } : change(one);
      return plain(percent ?? "", tone);
    },
  };
  return {
    t,
    name: (part) =>
      part.kind === "rest"
        ? t("rest", {
            name: chosen.restName.trim() || t("others"),
            count: count(part.count),
          })
        : part.kind === "gone"
          ? chosen.goneName.trim() || t("gone")
          : nameOf(part.name),
    inner: (one) => innerOf(one.name),
    value: ({ raw }) => value(raw),
    whole: ({ raw }) => all(raw),
    change,
    changed: (one, how, ofWhole) => {
      if (how === "none") return null;
      const { amount, percent } = change(one, ofWhole);
      if (how === "amount" || percent === null) return amount;
      return how === "percent" || amount === null ? percent : `${amount} ${percent}`;
    },
    share: write.share,
    apart,
    count,
    part: columnLabel(category, t("name")),
    measure: called,
    now,
    before,
    total,
    within: columnLabel(within, ""),
    head: (column) => heads[column](),
    brief: (column) => briefs[column](),
    cell: (column, one) => cells[column](one),
    shareOf,
  };
}
