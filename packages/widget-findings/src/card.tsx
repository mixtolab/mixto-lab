/** What is said of a time somebody points at (ADR 0411). */
import { type CardLine, PlotCard } from "@mixto/widgets-kit/plot-columns";
import type { Series } from "./news";
import type { FindingsOptions } from "./options";
import type { Sayer } from "./say";
import type { Moment } from "./steps";

export function middleOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length / 2;
  const [low, high] = [sorted[Math.ceil(half) - 1] ?? 0, sorted[Math.floor(half)] ?? 0];
  return (low + high) / 2;
}

/** Each thing that is known of it, in the order it is asked. */
export function linesOf(
  one: Series,
  at: number,
  say: Sayer,
  chosen: FindingsOptions,
): readonly CardLine[] {
  const { t } = say;
  const value = one.values[at] ?? null;
  if (value === null) return [{ key: "none", name: say.measure, text: t("noData") }];
  const [change, goal] = [one.changes[at] ?? null, one.goals[at] ?? null];
  const seen = one.values.filter((other) => other !== null);
  const place = 1 + seen.filter((other) => other > value).length;
  const lines: (CardLine | null)[] = [
    { key: "value", name: say.measure, text: say.valueOf(one, at), strong: true },
    change === null || chosen.change === "none"
      ? null
      : {
          key: "change",
          name: t("change"),
          text: say.fullChange(one, at) ?? "",
          tone: say.tone(change),
        },
    goal === null
      ? null
      : {
          key: "goal",
          name: t("goalOf", { value: say.goalOf(one, at) }),
          text: say.gap(value - goal),
        },
    chosen.showPlace && seen.length > 1
      ? {
          key: "place",
          name: t("place"),
          text: t("ofMany", { place: t("ordinal", { place }), count: seen.length }),
        }
      : null,
    chosen.showUsual && seen.length > 2
      ? { key: "median", name: t("median"), text: say.value(middleOf(seen)) }
      : null,
  ];
  return lines.filter((line) => line !== null);
}

export function TimeCard({
  one,
  at,
  moment,
  say,
  chosen,
}: {
  one: Series;
  at: number;
  moment: Moment;
  say: Sayer;
  chosen: FindingsOptions;
}) {
  return (
    <PlotCard
      title={say.date(moment)}
      lines={linesOf(one, at, say, chosen)}
      outcome={null}
      note={null}
    />
  );
}

/** The same aloud, for whoever goes over the dates with the keyboard. */
export const aloudOf = (
  one: Series,
  at: number,
  moment: Moment,
  say: Sayer,
  chosen: FindingsOptions,
): string =>
  [
    say.date(moment),
    ...linesOf(one, at, say, chosen).map(({ name, text }) => `${name} ${text}`),
  ].join(". ");
