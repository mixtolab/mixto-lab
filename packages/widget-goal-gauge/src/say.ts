/**
 * How what is known of a goal is written (ADR 0367): every figure of the widget in the same form,
 * every difference with its sign and its tone, and every date by what it lasts.
 */
import { calendarWriter } from "@mixto/core/calendar";
import type { FormatEnvironment } from "@mixto/core/format";
import type { GoodWhen } from "@mixto/widgets-kit/choices";
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import type { StepName } from "@mixto/widgets-kit/goal";
import { columnLabel } from "@mixto/widgets-kit/name";
import { oneForm, type Writers } from "@mixto/widgets-kit/numbers";
import { type FigureTone, toneOf } from "@mixto/widgets-kit/plot-columns";
import type { useTranslations } from "next-intl";
import type { GoalOptions } from "./options";
import type { Reading } from "./read";
import { lastDayOf } from "./steps";

export type GoalTexts = ReturnType<typeof useTranslations<"widgets.goalGauge">>;
type FigureWords = ReturnType<typeof useTranslations<"widgets.figures">>;
type SharedWords = ReturnType<typeof useTranslations<"widgets.shared">>;

export interface Sayer {
  readonly t: GoalTexts;
  readonly f: FigureWords;
  readonly shared: SharedWords;
  readonly goodWhen: GoodWhen;
  /** What the figures are of. */
  readonly what: string;
  /** What the goal is called, and it with its figure: at the start of a text, and in it. */
  readonly goalName: string;
  readonly goal: (value: number) => string;
  readonly goalInside: (value: number) => string;
  readonly amount: (value: number) => string;
  /** How far one figure is from another, with its sign or without it. */
  readonly gap: (value: number) => string;
  readonly distance: (value: number) => string;
  /** What each date has to bring: a small count is said with a decimal, or it would be none. */
  readonly rate: (value: number) => string;
  readonly share: (part: number) => string;
  readonly tone: (gap: number) => FigureTone;
  /** A date by what it lasts: a day, a week, a month. */
  readonly date: (day: string, step: Exclude<StepName, "step">) => string;
  /** Without what a calculation adds beyond the decimals the figures bring. */
  readonly tidy: (value: number) => number;
}

/** Under this, a whole number of something per date says too little of it. */
const SMALL = 10;
const POINTS = { kind: "number", decimals: 1, compact: false } as const;

export function sayerOf({
  reading,
  chosen,
  write,
  environment,
  t,
  f,
  shared,
}: {
  reading: Reading;
  chosen: GoalOptions;
  write: Writers;
  environment: FormatEnvironment;
  t: GoalTexts;
  f: FigureWords;
  shared: SharedWords;
}): Sayer {
  const { column } = reading;
  const { target, goalName } = chosen;
  const large =
    reading.kind === "none"
      ? [reading.value]
      : [
          reading.of.done,
          reading.of.goal,
          ...(reading.kind === "run" ? [reading.of.estimate?.close] : []),
        ];
  const form = oneForm(chosen, large);
  const own = "values" in reading ? reading.values : large;
  const places = decimalsIn(own.filter((value) => value !== null && value !== undefined));
  const tidy = (value: number) => toDecimals(value, places);
  const percent = write.isPercent(column, form);
  const written = write.value(column, form);
  const came = reading.kind === "single" ? reading.came : null;
  const amount = (value: number) => written(came?.get(value) ?? value);
  const signed = write.value(column, form, true);
  const points = write.inShape({ ...POINTS, signed: false });
  const signedPoints = write.inShape({ ...POINTS, signed: true });
  const finer = write.value(column, { ...form, decimals: 1 });
  const goodWhen = target === "limit" ? "down" : "up";
  const calendar = calendarWriter(environment.locale);
  return {
    t,
    f,
    shared,
    goodWhen,
    what: columnLabel(column, shared("value")),
    goalName: goalName || t("goal", { target }),
    goal: (value) => t("named", { name: goalName || t("goal", { target }), goal: amount(value) }),
    goalInside: (value) =>
      goalName
        ? t("named", { name: goalName, goal: amount(value) })
        : t("goalInside", { target, goal: amount(value) }),
    amount: (value) => amount(came?.has(value) ? value : tidy(value)),
    gap: (value) =>
      percent ? t("points", { value: signedPoints(value * 100) }) : signed(tidy(value)),
    distance: (value) =>
      percent
        ? t("points", { value: points(Math.abs(value) * 100) })
        : amount(Math.abs(tidy(value))),
    rate: (value) =>
      !percent && form.decimals === null && places === 0 && column?.decimals === undefined
        ? Math.abs(value) < SMALL
          ? finer(toDecimals(value, 1))
          : amount(tidy(value))
        : amount(percent ? value : tidy(value)),
    share: (part) => write.progress(part).text,
    tone: (gap) => toneOf(tidy(gap), goodWhen),
    tidy,
    date: (day, step) => {
      const last = lastDayOf(day, step);
      if (step === "day" || step === "week") return calendar.range(day, last, false);
      if (step === "year") return calendar.year(day);
      return `${calendar.months(day, last)} ${calendar.year(day)}`;
    },
  };
}
