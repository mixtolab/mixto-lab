import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { PICK_TARGET, pointSelection } from "@mixto/widgets-kit/control";
import { Delta } from "@mixto/widgets-kit/delta";
import { Figure } from "@mixto/widgets-kit/figure";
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
 * La tarjeta de indicador: la cifra, su variación frente a otra medida, cuánto lleva de la meta y
 * el minigráfico. Todo pegado arriba, en el orden en que se lee; si la celda es más alta, el
 * minigráfico crece hasta su tope y el resto queda en blanco abajo. Los estados (cargando, sin
 * datos, error…) los dibuja el visor. Todo texto sale de las claves de idioma, todo número de la
 * función de formato y todo color de las clases del tema (ADR 0173). Desde la versión 2, si la
 * página le da interacciones al evento `select`, la cifra es un botón que cubre la tarjeta: emite la
 * fila 0 y el nombre del campo de su valor (ADR 0195).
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
  // Con interacciones en `select`, la tarjeta se elige con un toque (versión 2, ADR 0195).
  const selection = pointSelection(interactions);
  if (!data) return null;
  const main = data.main;
  const columnOf = (slot: string) => main.columns[slotIndex(main, slot)];
  const field = main.slots.value?.[0];

  const value = firstValue(main, "value");
  const current = toNumber(value);

  // Sin otra medida puesta, contra el período anterior si la forma se comparó.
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
  // Una meta en otra moneda o unidad no dice cuánto se lleva: se muestra, y se dice por qué.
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
          // El nombre que lee el lector de pantalla empieza por la cifra que se ve (y sigue con el
          // campo): el botón se nombra por lo que muestra.
          <button
            type="button"
            aria-pressed={selection.isChosen(field)}
            onClick={() => selection.pick(0, field)}
            className={PICK_TARGET}
          >
            <Figure text={write.value(columnOf("value"), chosen)(value)} />
            <span className="sr-only"> {t("pick", { name: field })}</span>
          </button>
        ) : (
          <Figure text={write.value(columnOf("value"), chosen)(value)} />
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
          className="mt-2 max-h-20 min-h-7 w-full max-w-80 flex-1"
        />
      ) : null}
    </div>
  );
}
