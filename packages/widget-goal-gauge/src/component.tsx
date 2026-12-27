import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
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

/**
 * El medidor de cumplimiento: una media circunferencia que se llena hasta el valor sobre su meta,
 * con el porcentaje cumplido adentro y, debajo, el valor y la meta. La meta sale de la ranura
 * `goal` y, si no trae valor, de la opción. Sin una meta mayor que cero no hay avance: queda el
 * arco vacío con el valor adentro y se dice qué falta. El dibujo va centrado en su celda. Los
 * estados los dibuja el visor; todo texto sale de las claves de idioma, todo número de la función
 * de formato y todo color del tema (ADR 0173).
 */
export default function GoalGauge({ data, format, options }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.goalGauge");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const valueColumn = main.columns[slotIndex(main, "value")];
  const goalColumn = main.columns[slotIndex(main, "goal")];
  const writeValue = write.value(valueColumn, chosen);
  const value = firstValue(main, "value");
  const rawGoal = firstValue(main, "goal");
  const readGoal = toNumber(rawGoal);
  // Una meta en otra moneda o unidad no sirve para el avance, ni la de reserva: es otra meta.
  const otherGoal = readGoal !== null && !write.comparable(valueColumn, goalColumn);
  const slotGoal = otherGoal ? null : readGoal;
  // La meta de la ranura manda; la opción es la de reserva, escrita con la forma del valor. La de
  // la ranura se escribe desde el dato como llegó: pasada por `Number`, una cifra de más de 15
  // dígitos se mostraría con otros (ADR 0173, «Qué se supone»).
  const goal = otherGoal ? null : (slotGoal ?? chosen.goal);
  const shownGoal = slotGoal === null ? chosen.goal : rawGoal;
  const writeGoal = slotGoal === null ? writeValue : write.value(goalColumn, chosen);
  const progress = goalProgress(toNumber(value), goal);
  // Lo que dice la cifra y si la meta se cumplió salen juntos: «100,0 %» solo con la meta cumplida.
  const shown = progress === null ? null : write.progress(progress);
  const percent = shown === null ? null : shown.text;
  const reached = (shown?.reached ?? false) && chosen.highlightReached;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-1">
      {shown === null ? null : (
        // Lo que oye un lector de pantalla; el arco y su cifra son solo para los ojos. Su valor es
        // el escrito, con su decimal: 99,96 % no es un medidor lleno.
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
          {progress === null ? null : (
            <path
              d={arcPath(progress)}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              className={`stroke-(length:--spacing) ${reached ? "stroke-success" : ACCENT_STROKE[chosen.accent]}`}
            />
          )}
        </svg>
        <p
          aria-hidden={percent === null ? undefined : "true"}
          className="absolute inset-x-0 bottom-0 m-0 text-center"
        >
          <Figure text={percent ?? writeValue(value)} size={FIGURE_IN_DRAWING} />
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
