import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { PICK_TARGET, pointSelection } from "@mixto/widgets-kit/control";
import { Delta } from "@mixto/widgets-kit/delta";
import { countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_OF_PIECE, Figure } from "@mixto/widgets-kit/figure";
import {
  comparedValue,
  comparisonFailed,
  comparisonPending,
  firstValue,
  goalProgress,
  writers as makeWriters,
  slotIndex,
  toNumber,
} from "@mixto/widgets-kit/numbers";
import { extremes, trendOf } from "@mixto/widgets-kit/spark";
import { Sparkline } from "@mixto/widgets-kit/sparkline";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { readOptions } from "./options";

/**
 * The indicator card: the figure, its change against another measure, how much of the goal it has
 * and the sparkline. Everything stuck to the top, in the order it is read; if the cell is taller,
 * the sparkline grows up to its cap and the rest is left blank below. States (loading, no data,
 * error…) are drawn by the viewer. Every text comes from the language keys, every number from the
 * format function and every color from the theme classes (ADR 0173). Since version 2, if the page
 * gives interactions to the `select` event, the figure is a button that covers the card: it emits
 * row 0 and the name of its value's field (ADR 0195).
 */
export default function KpiCard({
  data,
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.kpiCard");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  // With interactions in `select`, the card is chosen with a tap (version 2, ADR 0195).
  const selection = pointSelection(interactions);
  if (!data) return null;
  const main = data.main;
  const columnOf = (slot: string) => main.columns[slotIndex(main, slot)];
  const field = main.slots.value?.[0];

  const value = firstValue(main, "value");
  const current = toNumber(value);
  const writeValue = write.value(columnOf("value"), chosen);

  // Without another measure set, against the previous period if the shape was compared.
  const previous =
    chosen.showChange && field !== undefined && columnOf("against") === undefined
      ? comparedValue(main, 0, field)
      : undefined;
  const againstColumn = !chosen.showChange
    ? undefined
    : previous === undefined
      ? columnOf("against")
      : columnOf("value");
  const against = previous === undefined ? firstValue(main, "against") : previous;
  const delta = write.change(columnOf("value"), chosen, value, against, againstColumn);

  const goalColumn = chosen.showGoal ? columnOf("goal") : undefined;
  const goal = firstValue(main, "goal");
  // A goal in another currency or unit says nothing about how far it got: it is shown, and why is
  // said.
  const otherGoal = goalColumn !== undefined && !write.comparable(columnOf("value"), goalColumn);
  const progress = goalColumn && !otherGoal ? goalProgress(current, toNumber(goal)) : null;

  const trendResult = chosen.showTrend ? data.extra.trend : undefined;
  const trend = trendOf(trendResult);
  const trendColumns = trendResult?.columns ?? [];
  const writePoint = write.value(trend ? trendColumns[trend.valueColumn] : undefined, chosen);
  const writeAxis = write.of(trend ? trendColumns[trend.axisColumn] : undefined);
  const first = trend?.points[0];
  const last = trend?.points.at(-1);
  const { low, high } = extremes(trend?.points ?? []);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <p className="m-0">
        {selection && field !== undefined ? (
          // The name the screen reader reads starts with the figure that is seen (and goes on with
          // the field): the button is named by what it shows.
          <button
            type="button"
            aria-pressed={selection.isChosen(field)}
            onClick={() => selection.pick(0, field)}
            className={PICK_TARGET}
          >
            <Figure
              text={writeValue(value)}
              size={FIGURE_OF_PIECE}
              count={countUp(value, writeValue)}
            />
            <span className="sr-only"> {t("pick", { name: field })}</span>
          </button>
        ) : (
          <Figure
            text={writeValue(value)}
            size={FIGURE_OF_PIECE}
            count={countUp(value, writeValue)}
          />
        )}
      </p>
      {againstColumn ? (
        <p className="m-0 mt-1">
          <Delta
            change={delta.change}
            text={delta.points ? shared("points", { value: delta.text }) : delta.text}
            goodWhen={chosen.goodWhen}
            pending={previous !== undefined && !chosen.judgeOpenPeriod && comparisonPending(main)}
            labels={{
              up: shared("delta.up"),
              down: shared("delta.down"),
              flat: shared("delta.flat"),
              missing: shared("delta.missing"),
            }}
            tones={{ good: shared("tone.good"), bad: shared("tone.bad") }}
            note={
              chosen.showComparedValue
                ? shared("versus", { value: write.value(againstColumn, chosen)(against) })
                : null
            }
          />
        </p>
      ) : null}
      {chosen.showChange && (previous !== undefined || comparisonFailed(main)) ? (
        <ComparisonNote
          result={main}
          write={write}
          t={shared}
          showPeriods={chosen.showPeriods}
          className="mt-1"
        />
      ) : null}
      {goalColumn && progress !== null ? (
        <p className="numeric m-0 mt-1 text-caption text-muted-foreground">
          {shared("goalProgress", {
            percent: write.progress(progress).text,
            goal: write.value(goalColumn, chosen)(goal),
          })}
        </p>
      ) : null}
      {otherGoal && toNumber(goal) !== null ? (
        <p className="numeric m-0 mt-1 text-caption text-muted-foreground">
          {shared("goalOtherUnit", { goal: write.value(goalColumn, chosen)(goal) })}
        </p>
      ) : null}
      {trend && first && last ? (
        <Sparkline
          trend={trend}
          columns={trendColumns}
          summary={shared("trendSummary", {
            from: writePoint(first.raw),
            to: writePoint(last.raw),
            min: writePoint(low?.raw),
            max: writePoint(high?.raw),
          })}
          caption={shared("trendCaption")}
          writeAxis={writeAxis}
          writeValue={writePoint}
          accent={ACCENT_STROKE[chosen.accent]}
          smooth={chosen.smooth}
          className="mt-2 max-h-20 min-h-7 w-full max-w-80 flex-1"
        />
      ) : null}
    </div>
  );
}
