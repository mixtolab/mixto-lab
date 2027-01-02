/**
 * How what happened is written (ADR 0411): every figure of the measure in the same form, every date
 * by what it lasts, and every phrase from the language keys. It supposes nothing of what the data is
 * about: what each one is called, and what is measured, come with it.
 */
import { calendarWriter } from "@mixto/core/calendar";
import { periodWriter } from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat } from "@mixto/widgets";
import type { ValueForm } from "@mixto/widgets-kit/choices";
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { columnLabel } from "@mixto/widgets-kit/name";
import { goalProgress, oneForm, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import { monthsText } from "@mixto/widgets-kit/period";
import { type FigureTone, toneOf } from "@mixto/widgets-kit/plot-columns";
import type { useTranslations } from "next-intl";
import type { News, Series } from "./news";
import type { FindingsOptions, NewsKind } from "./options";
import { type Reading, shareAt } from "./read";
import type { Moment } from "./steps";

export type FindingsTexts = ReturnType<typeof useTranslations<"widgets.findings">>;
export type SharedTexts = ReturnType<typeof useTranslations<"widgets.shared">>;

export interface Sayer {
  readonly t: FindingsTexts;
  readonly shared: SharedTexts;
  readonly locale: string;
  readonly name: (one: Series) => string;
  /** What is measured, what each one is, and how many there are. */
  readonly measure: string;
  readonly each: string;
  readonly total: string;
  /** A figure as it came, and what one was at a time, with its goal. */
  readonly raw: (value: unknown) => string;
  readonly valueOf: (one: Series, at: number) => string;
  readonly goalOf: (one: Series, at: number) => string;
  /** How much of its goal it is, if it can be said. */
  readonly shareOf: (one: Series, at: number) => string | null;
  /** One that was worked out: a median, a line of the scale. */
  readonly value: (value: number) => string;
  /** Without its unit, for a column or a scale. */
  readonly bareOf: (one: Series, at: number) => string;
  readonly ticks: (values: readonly number[]) => (value: number) => string;
  /** How far it is from something, always with its sign; `bareGap`, without its unit. */
  readonly gap: (value: number) => string;
  readonly bareGap: (value: number) => string;
  /** How much one changed: in a column, and with all there is to say of it. */
  readonly change: (one: Series, at: number) => string | null;
  readonly fullChange: (one: Series, at: number) => string | null;
  readonly tone: (change: number | null) => FigureTone;
  /** A time on its own, inside a sentence, in a column and on the axis. */
  readonly date: (moment: Moment) => string;
  readonly inDate: (moment: Moment) => string;
  readonly shortDate: (moment: Moment) => string;
  readonly tick: (moment: Moment, withYear: boolean) => string;
  /** The last one under the drawing, which says more than the others. */
  readonly tickOfNow: (moment: Moment) => string;
  readonly on: (moment: Moment) => string;
  /** The same in few words: «in Dec 2026». */
  readonly shortOn: (moment: Moment) => string;
  readonly year: (moment: Moment) => string;
  readonly span: (count: number) => string;
  /** How long what happened goes back: what is of them all counts all of them. */
  readonly lasts: (news: News) => string;
  /** From what it changed: «than in November», «a year earlier». */
  readonly than: (one: Series, at: number) => string;
  readonly versus: (one: Series, at: number) => string;
  readonly kind: (kind: NewsKind) => string;
  /** The whole phrase, and since when in a few words. */
  readonly tells: (news: News) => string;
  readonly since: (news: News) => string;
  readonly lastly: Moment | null;
  /** What is said when nothing is told: nothing happened, or it cannot be known. */
  readonly untold: string;
}

const POINTS = { kind: "number", compact: false, signed: true } as const;
/** Over this many times as much, a percentage is not read: it says how much it is instead. */
const MOST_SHARE = 5;
const MOST_DECIMALS = 10;
const SHORT_DECIMALS = 2;

/** What each one is told by: in how many, for how many, after how many. */
const SINCE: Readonly<Record<NewsKind, "in" | "after" | "for" | "none">> = {
  gone: "none",
  new: "in",
  highest: "in",
  lowest: "in",
  rise: "in",
  fall: "in",
  up: "for",
  down: "for",
  broke: "after",
  back: "after",
  first: "after",
  still: "for",
  missed: "after",
  reached: "after",
  missing: "for",
  reaching: "for",
  never: "in",
  always: "in",
};

/** Told as the most of them all, and not only since another one. */
const OF_THEM_ALL: ReadonlySet<NewsKind> = new Set(["highest", "lowest", "rise", "fall"]);

/** A name in the middle of a sentence: with a small letter, unless it is written all in large ones. */
export const inSentence = (name: string, locale: string): string =>
  /^\p{Lu}{2}/u.test(name) ? name : name.charAt(0).toLocaleLowerCase(locale) + name.slice(1);

/** What it is how many of each hundred of: from 11 % to 13.6 % there are 2.6 points, and not 2.6 %. */
const isShare = (column: WidgetColumn | undefined): boolean => column?.unit?.trim() === "%";
const isInPoints = (
  column: WidgetColumn | undefined,
  { format, decimals, abbreviate }: FindingsOptions,
  write: Writers,
): boolean => isShare(column) || write.isPercent(column, { format, decimals, abbreviate });

/** Whether a change is told by how much it is: that of a percentage, or of what goes under zero. */
export const isByAmount = (
  { value, series }: Reading,
  chosen: FindingsOptions,
  write: Writers,
): boolean =>
  chosen.change === "amount" ||
  (chosen.change === "auto" &&
    (isInPoints(value, chosen, write) ||
      series.some(({ values }) => values.some((one) => one !== null && one < 0))));

export function sayerOf({
  reading,
  chosen,
  write,
  format,
  t,
  shared,
  locale,
}: {
  reading: Reading;
  chosen: FindingsOptions;
  write: Writers;
  format: WidgetFormat;
  t: FindingsTexts;
  shared: SharedTexts;
  locale: string;
}): Sayer {
  const { value: column, goal: goalColumn, member, axis, times, series } = reading;
  const { moments, step } = times;
  const all = series.flatMap(({ raw }) => raw);
  const form = oneForm(
    { format: chosen.format, decimals: chosen.decimals, abbreviate: chosen.abbreviate },
    all,
  );
  const percent = write.isPercent(column, form);
  const asPoints = percent || isShare(column);
  const plain = column && { ...column, unit: undefined };
  const [whole, bare] = [write.value(column, form), write.value(plain, form)];
  const ofGoal = write.value(goalColumn ? { ...goalColumn, unit: column?.unit } : column, form);
  const came = decimalsIn(all);

  // How far it is from something has the decimals of what it was worked out with.
  const fixed = form.decimals ?? column?.decimals ?? null;
  const gapDecimals = fixed ?? Math.max(percent ? 1 : 0, came - (percent ? 2 : 0));
  const gapForm: ValueForm =
    form.abbreviate === "always" ? form : { ...form, decimals: gapDecimals };
  const inPoints = write.inShape({ ...POINTS, decimals: gapDecimals });
  const tidy = (value: number) => toDecimals(value, gapDecimals + (percent ? 2 : 0)) || 0;
  const [signed, bareSigned] = [
    write.value(column, gapForm, true),
    write.value(plain, gapForm, true),
  ];
  const points = (value: number) =>
    shared("points", { value: inPoints(tidy(value) * (percent ? 100 : 1)) });
  const gap = (value: number) => (asPoints ? points(value) : signed(tidy(value)));
  const bareGap = (value: number) => (asPoints ? points(value) : bareSigned(tidy(value)));

  const byAmount = isByAmount(reading, chosen, write);
  /** In percent, or nothing when a percentage would not be read. */
  const inPercent = (one: Series, at: number): string | null => {
    const share = shareAt(one, at);
    if (share === null || asPoints || Math.abs(share) > MOST_SHARE) return null;
    const base = one.base[at] ?? null;
    const said = write.change(
      column,
      { ...form, format: "number" },
      one.raw[at],
      base === null ? null : one.raw[base],
      column,
      chosen.changeDecimals ?? undefined,
    );
    return said.change === null ? null : said.text;
  };
  const both = (one: Series, at: number): string | null => {
    const change = one.changes[at] ?? null;
    if (change === null) return null;
    const share = inPercent(one, at);
    return share === null ? gap(change) : t("changeOf", { amount: gap(change), percent: share });
  };
  const change = (one: Series, at: number): string | null => {
    const amount = one.changes[at] ?? null;
    if (amount === null || chosen.change === "none") return null;
    if (chosen.change === "both") return both(one, at);
    return (byAmount ? null : inPercent(one, at)) ?? bareGap(amount);
  };
  const fullChange = (one: Series, at: number): string | null => {
    const amount = one.changes[at] ?? null;
    if (amount === null || chosen.change === "none") return null;
    if (chosen.change === "amount" || (chosen.change === "auto" && byAmount)) return gap(amount);
    return chosen.change === "percent" ? (inPercent(one, at) ?? gap(amount)) : both(one, at);
  };

  const calendar = calendarWriter(format.environment);
  const longMonth = periodWriter(format.environment, { month: "long" });
  const timed = write.of(axis);
  const isTimed = step === "hour";
  const yearOf = ({ from }: Moment) => calendar.year(from);
  const isNow = moments.at(-1);
  /** Without its year: «Dec», «Oct – Dec», «14 – 20 Dec», «14 Dec»; a year is its number. */
  const short = (moment: Moment): string => {
    const { from, to, raw } = moment;
    if (isTimed) return timed(raw);
    if (step === "year") return yearOf(moment);
    if (step === "month") return monthsText(calendar, from, from);
    if (step === "quarter") return monthsText(calendar, from, to);
    return calendar.range(from, to, false);
  };
  const withYear = (moment: Moment): string => {
    if (isTimed || step === "year") return short(moment);
    if (step === "month" || step === "quarter") return `${short(moment)} ${yearOf(moment)}`;
    return calendar.range(moment.from, moment.to, true);
  };
  const date = (moment: Moment): string =>
    step === "month" ? calendar.month(moment.from) : withYear(moment);
  const isOfNow = (moment: Moment) => !isNow || yearOf(isNow) === yearOf(moment);
  /** In a sentence and under a drawing a week is told by the day it starts. */
  const started = (moment: Moment) => (step === "week" ? { ...moment, to: moment.from } : moment);
  // The one before is of the same year or the December that came just before: its name is enough.
  const inDate = (moment: Moment): string =>
    step === "month"
      ? longMonth(moment.from, moment.from)
      : step === "quarter" && !isOfNow(moment)
        ? withYear(moment)
        : short(started(moment));
  const on = (moment: Moment) => t("on", { step, date: inDate(moment) });
  const shortDate = (moment: Moment): string =>
    step === "month" || step === "quarter" || !isOfNow(moment) ? withYear(moment) : short(moment);
  const span = (count: number) => t("span", { step, count });
  const against =
    step === "year" || step === "hour" || step === "step" ? "previous" : chosen.against;
  const compared = against === "week" && step !== "day" ? "previous" : against;
  const based = (one: Series, at: number) => {
    const base = moments[one.base[at] ?? -1];
    return { against: compared, step, date: base ? inDate(base) : "" };
  };

  const names = write.of(member);
  const measure = chosen.valueName.trim() || columnLabel(column, t("value"));
  const total =
    chosen.totalName.trim() || shared("whole", { kind: reading.total?.kind ?? "total" });
  const nameOf = (one: Series): string => {
    if (one.at < 0) return total;
    if (!member) return measure;
    return one.who === "" ? shared("emptyText") : names(one.who);
  };
  const lasts = ({ kind, size, all }: News) => span(all && OF_THEM_ALL.has(kind) ? size + 1 : size);
  const given = new Map(chosen.news.map(({ says, name }) => [says, name.trim()]));
  const { goalIs } = chosen;
  const tells = (news: News): string => {
    const { kind, size, all, from } = news;
    const these = t("these", { step, span: lasts(news) });
    return t(`tells.${kind}`, {
      span: span(size),
      these,
      every: t("every", { step, span: span(size) }),
      inRow: t("inRow", { step }),
      of: isNow ? t("of", { step, date: inDate(isNow) }) : "",
      from: from ? nameOf(from) : "",
      all: all ? "yes" : "no",
      against: compared,
      goalIs,
    });
  };
  return {
    t,
    shared,
    locale,
    name: nameOf,
    measure,
    each: columnLabel(member, t("each")),
    total,
    raw: whole,
    valueOf: (one, at) => (one.values[at] == null ? t("none") : whole(one.raw[at])),
    goalOf: (one, at) => (one.goals[at] == null ? t("none") : ofGoal(one.rawGoals[at])),
    shareOf: (one, at) => {
      const share = goalProgress(one.values[at] ?? null, one.goals[at] ?? null);
      return share === null ? null : write.progress(share).text;
    },
    value: (value) => whole(toDecimals(value, came + 1)),
    bareOf: (one, at) => (one.values[at] == null ? t("none") : bare(one.raw[at])),
    ticks: (values) => {
      const largest = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
      const isShort = form.abbreviate === "always" && largest > 0;
      const unit = isShort ? 1000 ** Math.max(0, Math.floor(Math.log10(largest) / 3)) : 1;
      const decimals =
        decimalsIn(values.map((value) => toDecimals(value / unit, MOST_DECIMALS))) -
        (percent ? 2 : 0);
      const most = isShort ? SHORT_DECIMALS : MOST_DECIMALS;
      return write.value(plain, { ...form, decimals: Math.max(0, Math.min(most, decimals)) });
    },
    gap,
    bareGap,
    change,
    fullChange,
    tone: (amount) => toneOf(amount, chosen.goodWhen),
    date,
    inDate,
    shortDate,
    tick: (moment, year) => (year ? withYear : short)(started(moment)),
    tickOfNow: (moment) => shortDate(started(moment)),
    on,
    shortOn: (moment) => t("on", { step, date: shortDate(started(moment)) }),
    year: yearOf,
    span,
    lasts,
    than: (one, at) => t("than", based(one, at)),
    versus: (one, at) => t("versus", based(one, at)),
    kind: (kind) => given.get(kind) || t(`names.${kind}`, { against: compared, goalIs }),
    tells,
    since: (news) => {
      const how = news.kind === "first" && news.all ? "in" : SINCE[news.kind];
      if (how === "none") return "";
      return how === "for" ? lasts(news) : t(how, { span: lasts(news) });
    },
    lastly: isNow ?? null,
    untold:
      reading.untold === "few"
        ? t("few", { count: moments.length, span: span(moments.length) })
        : t(reading.untold ?? "calm"),
  };
}

/** What is measured, when nothing else says it: a number that is not one is not written. */
export const isKnown = (value: unknown): boolean => toNumber(value) !== null;
