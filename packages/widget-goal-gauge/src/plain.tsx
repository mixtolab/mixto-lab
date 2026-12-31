import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_IN_DRAWING, Figure } from "@mixto/widgets-kit/figure";
import {
  firstValue,
  goalProgress,
  writers as makeWriters,
  slotIndex,
  toNumber,
} from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { arcPath, GAUGE_HEIGHT, GAUGE_WIDTH, TRACK_PATH } from "./arc";
import { readOptions } from "./options";
import { type Reading, readGoal } from "./read";

const doneOf = (reading: Reading) => (reading.kind === "none" ? reading.value : reading.of.done);

/**
 * The gauge as it was in version 1, which one made then keeps: a semicircle that fills up to the value over its goal, with the percentage
 * reached inside and, below, the value and the goal. The goal comes from the `goal` slot and, if it
 * brings no value, from the option. Without a goal greater than zero there is no progress: the
 * empty arc stays with the value inside and it is said what is missing. The drawing goes centered
 * in its cell. States are drawn by the viewer; every text comes from the language keys, every
 * number from the format function and every color from the theme (ADR 0173).
 */
export function PlainGauge({
  view: { data, format, options },
}: {
  view: WidgetViewProps<ReactNode>;
}) {
  const t = useTranslations("widgets.goalGauge");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const valueColumn = main.columns[slotIndex(main, "value")];
  const goalColumn = main.columns[slotIndex(main, "goal")];
  const writeValue = write.value(valueColumn, chosen);
  // With dates, it is of all of them: the first row would be only the first date.
  const whole =
    slotIndex(main, "axis") < 0
      ? null
      : readGoal(main, chosen, format.environment.weekStart, write.comparable);
  const value = whole === null ? firstValue(main, "value") : doneOf(whole);
  const rawGoal =
    whole === null || whole.kind === "none" ? firstValue(main, "goal") : whole.of.goal;
  const knownGoal = toNumber(rawGoal);
  // A goal in another currency or unit does not serve for progress, nor does the fallback: it is
  // another goal.
  const otherGoal = knownGoal !== null && !write.comparable(valueColumn, goalColumn);
  const slotGoal = otherGoal ? null : knownGoal;
  // The slot goal rules; the option is the fallback, written with the shape of the value. The slot
  // one is written from the data as it arrived: passed through `Number`, a figure of more than 15
  // digits would be shown with others (ADR 0173, «What is assumed»).
  const goal = otherGoal ? null : (slotGoal ?? chosen.goal);
  const shownGoal = slotGoal === null ? chosen.goal : rawGoal;
  const writeGoal = slotGoal === null ? writeValue : write.value(goalColumn, chosen);
  const progress = goalProgress(toNumber(value), goal);
  // What the figure says and whether the goal was met come out together: «100,0 %» only with the
  // goal met.
  const shown = progress === null ? null : write.progress(progress);
  const percent = shown === null ? null : shown.text;
  const reached = (shown?.reached ?? false) && chosen.highlightReached;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-1">
      {shown === null ? null : (
        // What a screen reader hears; the arc and its figure are only for the eyes. Its value is
        // the written one, with its decimal: 99.96 % is not a full gauge.
        <meter
          className="sr-only"
          min={0}
          max={100}
          value={Math.round(Math.min(Math.max(shown.shown, 0), 1) * 1000) / 10}
          aria-label={t("label")}
          aria-valuetext={shown.text}
        >
          {shown.text}
        </meter>
      )}
      <div className="relative w-full max-w-44 p-0.5">
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${GAUGE_WIDTH} ${GAUGE_HEIGHT}`}
          className="block w-full overflow-visible fill-none"
        >
          <path
            d={TRACK_PATH}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="stroke-border stroke-(length:--mx-border-thick)"
          />
        </svg>
        {progress === null ? null : (
          // Apart from its background, so that it is uncovered from its start to where it got.
          <div data-enter="line" className="absolute inset-0.5">
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${GAUGE_WIDTH} ${GAUGE_HEIGHT}`}
              className="block w-full overflow-visible fill-none"
            >
              <path
                d={arcPath(progress)}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                className={`stroke-(length:--spacing) ${reached ? "stroke-success" : ACCENT_STROKE[chosen.accent]}`}
              />
            </svg>
          </div>
        )}
        <p
          aria-hidden={percent === null ? undefined : "true"}
          className="absolute inset-x-0 bottom-0 m-0 text-center"
        >
          <Figure
            text={percent ?? writeValue(value)}
            count={
              shown === null
                ? countUp(value, writeValue)
                : countUp(shown.shown, (share) => write.progress(Number(share)).text)
            }
            size={FIGURE_IN_DRAWING}
          />
        </p>
      </div>
      {percent === null ? (
        <p className="m-0 text-center text-caption text-muted-foreground">
          {otherGoal
            ? shared("goalOtherUnit", { goal: write.value(goalColumn, chosen)(rawGoal) })
            : t("noGoal")}
        </p>
      ) : chosen.showValue ? (
        <p className="numeric m-0 text-center text-caption text-muted-foreground">
          {t.rich("reading", {
            value: writeValue(value),
            goal: writeGoal(shownGoal),
            v: (chunks) => <span className="font-emphasis text-foreground">{chunks}</span>,
          })}
        </p>
      ) : null}
    </div>
  );
}
