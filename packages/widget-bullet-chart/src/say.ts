/**
 * How what is known of a figure in its range is written (ADR 0376): every figure in the same form,
 * how far it is with the unit of what it is, and every date by what it lasts.
 */
import { calendarWriter } from "@mixto/core/calendar";
import type { FormatEnvironment } from "@mixto/core/format";
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { type DateStep, lastDayOf } from "@mixto/widgets-kit/date-steps";
import { columnLabel } from "@mixto/widgets-kit/name";
import { oneForm, type Writers } from "@mixto/widgets-kit/numbers";
import type { useTranslations } from "next-intl";
import type { BulletOptions } from "./options";
import type { Placed, Reading } from "./read";
import { type Called, edgesOf, type Judged, type Zone, type ZoneNames } from "./zones";

export type RangeTexts = ReturnType<typeof useTranslations<"widgets.bulletChart">>;
type SharedWords = ReturnType<typeof useTranslations<"widgets.shared">>;
export type Known = Exclude<Reading, { kind: "none" }>;

/** A zone as the texts name it. */
export interface Spoken {
  readonly called: Called;
  readonly name: string;
}

export interface Sayer {
  readonly t: RangeTexts;
  /** What the figures are of. */
  readonly what: string;
  readonly amount: (value: number) => string;
  /** Without what is said once beside it: its unit, its currency or its percentage sign. */
  readonly bare: (value: number) => string;
  /** How far one is from another, without its sign, and with it. */
  readonly distance: (value: number) => string;
  readonly gap: (value: number) => string;
  /** The way back to where it has to be; `null` while it is there. */
  readonly back: (judged: Judged) => string | null;
  /** A date by what it lasts, or an instant as the page writes it. */
  readonly date: (key: unknown, step: DateStep | null) => string;
  readonly count: (count: number) => string;
  /** How the good zone of all of them is called. With several, it is only their range. */
  readonly home: Spoken;
  readonly spoken: (zone: Zone | null) => Spoken;
  /** The range of a figure: from its limit to its limit, or the one there is. */
  readonly range: (zones: readonly Zone[]) => string;
  readonly percent: boolean;
  /** Without what a calculation adds beyond the decimals the figures bring. */
  readonly tidy: (value: number) => number;
}

const POINTS = { kind: "number", decimals: 1, compact: false } as const;
const COUNT = { kind: "number", decimals: 0, compact: false } as const;

export const zoneNames = (t: RangeTexts): ZoneNames => ({
  of: "range",
  good: t("good"),
  low: t("low"),
  lower: t("lower"),
  high: t("high"),
  higher: t("higher"),
  other: (number) => t("zoneNumber", { number }),
});
export const goalZones = (t: RangeTexts): ZoneNames => ({
  ...zoneNames(t),
  of: "goal",
  good: t("goalMet"),
  low: t("goalUnder"),
  high: t("goalOver"),
});

/** Every figure in its place, whatever it is of. */
export const placesOf = (reading: Known): readonly Placed[] =>
  reading.kind === "one"
    ? [reading.place]
    : reading.kind === "dates"
      ? reading.places
      : reading.rows;

export function sayerOf({
  reading,
  chosen,
  write,
  environment,
  t,
  shared,
}: {
  reading: Known;
  chosen: BulletOptions;
  write: Writers;
  environment: FormatEnvironment;
  t: RangeTexts;
  shared: SharedWords;
}): Sayer {
  const { column, axis, came } = reading;
  const places = placesOf(reading);
  const figures = places.flatMap(({ value }) => (value === null ? [] : [value]));
  const limits = [...new Set(places.flatMap(({ zones }) => edgesOf(zones)))];
  const goals = places.flatMap(({ goal }) => (goal === null ? [] : [goal]));
  const form = oneForm(chosen, [...figures, ...limits, ...goals]);
  const decimals = decimalsIn([...figures, ...limits].map((value) => came.get(value) ?? value));
  const tidy = (value: number) => toDecimals(value, decimals);
  const percent = write.isPercent(column, form);
  const written = write.value(column, form);
  const signed = write.value(column, form, true);
  // The unit and the currency are said with the large figure: on a limit they would only take room.
  const plain = write.value(column && { ...column, unit: undefined }, form);
  const amount = (value: number) => written(came.get(value) ?? value);
  const points = write.inShape({ ...POINTS, signed: false });
  const signedPoints = write.inShape({ ...POINTS, signed: true });
  const calendar = calendarWriter(environment.locale);
  const moment = write.of(axis);
  const spoken = (zone: Zone | null): Spoken => ({
    called: zone?.called ?? "range",
    name: zone?.name ?? "",
  });
  const good = places.flatMap(({ zones }) => zones.filter(({ is }) => is === "good"));
  const one = new Set(good.map(({ name }) => name)).size === 1;
  const distance = (value: number) =>
    percent
      ? t("points", { value: points(Math.abs(value) * 100) })
      : written(Math.abs(tidy(value)));
  return {
    t,
    what: columnLabel(column, shared("value")),
    amount,
    bare: (value) => plain(came.get(value) ?? value),
    distance,
    gap: (value) =>
      percent ? t("points", { value: signedPoints(value * 100) }) : signed(tidy(value)),
    back: ({ off, out, over }) => {
      if (!off) return null;
      if (tidy(out) === 0) return t("edge");
      return t(over ? "goDown" : "goUp", { amount: distance(out) });
    },
    date: (key, step) => {
      if (typeof key !== "string" || step === null) return moment(key);
      if (step === "day" || step === "week") {
        return calendar.range(key, lastDayOf(key, step), false);
      }
      if (step === "year") return calendar.year(key);
      return `${calendar.months(key, lastDayOf(key, step))} ${calendar.year(key)}`;
    },
    count: (count) => write.inShape(COUNT)(count),
    home: spoken(one ? (good[0] ?? null) : null),
    spoken,
    range: (zones) => {
      const good = zones.findIndex(({ is }) => is === "good");
      const [from, to] = [zones[good]?.from, zones[good + 1]?.from];
      const [low, high] = [from, to].map((one) =>
        one !== undefined && Number.isFinite(one) ? plain(came.get(one) ?? one) : null,
      );
      if (good < 0) return "";
      if (low && high) return t("between", { from: low, to: high });
      return low ? t("from", { value: low }) : high ? t("upTo", { value: high }) : "";
    },
    percent,
    tidy,
  };
}
