import type { WidgetViewProps } from "@mixto/widgets";
import { Bar } from "@mixto/widgets-kit/bar";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { PICK_TARGET, pointSelection } from "@mixto/widgets-kit/control";
import { Delta } from "@mixto/widgets-kit/delta";
import { FIGURE_LEADING, Figure } from "@mixto/widgets-kit/figure";
import { columnLabel, PART_NAME } from "@mixto/widgets-kit/name";
import {
  comparedValue,
  comparisonFailed,
  comparisonPending,
  goalProgress,
  writers as makeWriters,
  slotIndex,
  toNumber,
} from "@mixto/widgets-kit/numbers";
import { extremes, trendOf } from "@mixto/widgets-kit/spark";
import { Sparkline } from "@mixto/widgets-kit/sparkline";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { DEFAULT_INDICATOR, readOptions } from "./options";

/**
 * From the width of a wide cell, the leading indicator takes a bit more than the others; narrower
 * than that, it takes a whole line and the rest go two by two. Written out so Tailwind sees them.
 */
const LEADING_COLUMNS: Readonly<Record<number, string>> = {
  2: "@cell-lg:grid-cols-[1.35fr_1fr]",
  3: "@cell-lg:grid-cols-[1.35fr_repeat(2,minmax(0,1fr))]",
  4: "@cell-lg:grid-cols-[1.35fr_repeat(3,minmax(0,1fr))]",
  5: "@cell-lg:grid-cols-[1.35fr_repeat(4,minmax(0,1fr))]",
  6: "@cell-lg:grid-cols-[1.35fr_repeat(5,minmax(0,1fr))]",
};

/**
 * La fila de indicadores, como la franja de Tinta (ADR 0149): cada columna de la ranura `values`
 * es un indicador con su nombre, su cifra y su variación, y entre uno y otro va una línea. Si no
 * caben lado a lado se parten en renglones, y la línea queda solo entre los que comparten renglón.
 * La medida de comparación de cada uno es la que ocupa el mismo lugar en `against`, y sus ajustes
 * (nombre, qué es bueno, forma), los del mismo lugar en la opción `indicators`. Los estados los
 * dibuja el visor; todo texto sale de las claves de idioma, todo número de la función de formato
 * y todo color del tema (ADR 0173). Desde la versión 2, si la página le da interacciones al evento
 * `select`, cada indicador es un botón: emite la fila 0 y el nombre de su campo (ADR 0195).
 */
export default function KpiRow({
  data,
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.kpiRow");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  // Con interacciones en `select`, cada indicador se elige con un toque (versión 2, ADR 0195).
  const selection = pointSelection(interactions);
  if (!data) return null;
  const main = data.main;
  const fields = main.slots.values ?? [];
  if (fields.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }
  const row = main.rows[0];
  // Un mismo campo puede estar dos veces en la ranura: cada indicador tiene su propia llave.
  const seen = new Map<string, number>();
  const items = fields.map((name, position) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    return { name, position, id: `${name}:${times}` };
  });
  const labels = {
    up: shared("delta.up"),
    down: shared("delta.down"),
    flat: shared("delta.flat"),
    missing: shared("delta.missing"),
  };
  const tones = { good: shared("tone.good"), bad: shared("tone.bad") };

  const leads = chosen.highlightFirst && items.length > 1;
  return (
    // La caja recorta la línea de los que abren renglón: cada indicador la lleva a su izquierda
    // y la lista entera está corrida ese mismo espacio.
    <div className="@container min-w-0 overflow-hidden">
      <dl
        className={`m-0 -ml-4 grid gap-y-4 ${
          leads
            ? `grid-cols-2 ${LEADING_COLUMNS[items.length] ?? ""}`
            : "grid-cols-[repeat(auto-fit,minmax(min(100%,var(--mx-layout-column-min)),1fr))]"
        }`}
      >
        {items.map(({ name, position, id }) => {
          const own = chosen.indicators[position] ?? DEFAULT_INDICATOR;
          const form = { ...own, abbreviate: chosen.abbreviate };
          const valueAt = slotIndex(main, "values", position);
          const againstAt = chosen.showChange ? slotIndex(main, "against", position) : -1;
          // Sin otra medida puesta, contra el período anterior si la forma se comparó.
          const previous =
            chosen.showChange && againstAt < 0 ? comparedValue(main, 0, name) : undefined;
          const againstColumn = main.columns[previous === undefined ? againstAt : valueAt];
          // Sin nombre puesto en el widget, el que la persona dio a la columna o a la métrica.
          const title = own.label || columnLabel(main.columns[valueAt], name);
          const value = row?.[valueAt];
          const against = previous === undefined ? row?.[againstAt] : previous;
          const delta = write.change(main.columns[valueAt], form, value, against, againstColumn);
          const history = chosen.showTrend ? data.extra.trend : undefined;
          const trend = trendOf(history, position);
          const points = trend?.points ?? [];
          const [first, last] = [points[0], points.at(-1)];
          const { low, high } = extremes(points);
          const writePoint = write.value(
            trend ? history?.columns[trend.valueColumn] : undefined,
            form,
          );
          const lead = leads && position === 0;
          const goalAt = slotIndex(main, "goal", position);
          const goalColumn = main.columns[goalAt];
          const goal = toNumber(row?.[goalAt]);
          // A goal in another currency or unit says nothing about how far it got: it is told.
          const otherGoal =
            goalColumn !== undefined && !write.comparable(main.columns[valueAt], goalColumn);
          const progress = goalColumn && !otherGoal ? goalProgress(toNumber(value), goal) : null;
          return (
            <div
              key={id}
              data-lead={lead ? "" : undefined}
              className={`relative flex min-w-0 flex-col pl-4 ${
                lead ? "col-span-2 @cell-lg:col-span-1" : ""
              } ${
                chosen.dividers
                  ? "before:absolute before:inset-y-0 before:left-0 before:w-(--mx-border-thin) before:bg-border"
                  : ""
              }`}
            >
              <dt className={PART_NAME}>
                {selection ? (
                  <button
                    type="button"
                    aria-pressed={selection.isChosen(name)}
                    onClick={() => selection.pick(0, name)}
                    className={PICK_TARGET}
                  >
                    {title}
                  </button>
                ) : (
                  title
                )}
              </dt>
              <dd className="m-0 mt-1 flex flex-col gap-1">
                <Figure
                  text={write.value(main.columns[valueAt], form)(value)}
                  size={lead ? FIGURE_LEADING : undefined}
                  wholeUnit
                />
                {againstColumn ? (
                  <Delta
                    change={delta.change}
                    text={delta.points ? shared("points", { value: delta.text }) : delta.text}
                    goodWhen={own.goodWhen}
                    pending={
                      previous !== undefined && !chosen.judgeOpenPeriod && comparisonPending(main)
                    }
                    labels={labels}
                    tones={tones}
                    note={
                      chosen.showComparedValue
                        ? shared("versus", { value: write.value(againstColumn, form)(against) })
                        : null
                    }
                  />
                ) : null}
                {goalColumn && progress !== null ? (
                  <div className="flex flex-col gap-1">
                    <p className="m-0 flex flex-wrap justify-between gap-x-2 text-caption">
                      <span className="text-muted-foreground">{shared("goal")}</span>
                      <span className="numeric">
                        {shared("goalOf", {
                          percent: write.progress(progress).text,
                          goal: write.value(goalColumn, form)(goal),
                        })}
                      </span>
                    </p>
                    <Bar
                      share={Math.min(100, Math.round(progress * 1000) / 10)}
                      accent={own.accent}
                      className="h-1.5 w-full"
                    />
                  </div>
                ) : null}
                {otherGoal && goal !== null ? (
                  <p className="numeric m-0 text-caption text-muted-foreground">
                    {shared("goalOtherUnit", { goal: write.value(goalColumn, form)(goal) })}
                  </p>
                ) : null}
                {history && trend && first && last && !(lead && progress !== null) ? (
                  <Sparkline
                    trend={trend}
                    columns={history.columns}
                    summary={shared("trendSummary", {
                      from: writePoint(first.raw),
                      to: writePoint(last.raw),
                      min: writePoint(low?.raw),
                      max: writePoint(high?.raw),
                    })}
                    caption={shared("trendCaption")}
                    writeAxis={write.of(history.columns[trend.axisColumn])}
                    writeValue={writePoint}
                    accent={ACCENT_STROKE[own.accent]}
                    className="h-7 w-full max-w-40"
                  />
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
      {chosen.showChange &&
      (comparisonFailed(main) ||
        fields.some(
          (name, position) =>
            slotIndex(main, "against", position) < 0 && comparedValue(main, 0, name) !== undefined,
        )) ? (
        <ComparisonNote
          result={main}
          write={write}
          t={shared}
          showPeriods={chosen.showPeriods}
          className="mt-2"
        />
      ) : null}
    </div>
  );
}
