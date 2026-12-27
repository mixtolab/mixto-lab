import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { BaseFigure } from "@mixto/widgets-kit/figure";
import {
  firstValue,
  goalProgress,
  writers as makeWriters,
  slotIndex,
  toNumber,
} from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { readOptions } from "./options";
import {
  bandPath,
  bandsOf,
  barPath,
  boundsOf,
  MAX_RANGES,
  markPath,
  SCALE_HEIGHT,
  SCALE_WIDTH,
  scaleOf,
  TRACK_FILL,
} from "./scale";

/**
 * El indicador con viñeta, con la base del ADR 0198: la cifra arriba; debajo, cuánto lleva de la
 * meta (como el avance de la base) y una barra del cero al valor sobre los rangos de fondo, con la
 * meta como una raya; al pie, dónde empieza y termina la escala. La meta y los rangos salen de sus ranuras y, si no traen valor, de las
 * opciones. Todo pegado arriba, en orden de lectura. Los estados los dibuja el visor; todo texto
 * sale de las claves de idioma, todo número de la función de formato y todo color del tema (ADR
 * 0173 y 0209).
 */
export default function BulletChart({ data, format, options }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.bulletChart");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const columnOf = (slot: string, position = 0) => main.columns[slotIndex(main, slot, position)];
  const writeValue = write.value(columnOf("value"), chosen);

  const value = firstValue(main, "value");
  const current = toNumber(value);

  // La meta de la ranura manda; la opción es la de reserva, escrita con la forma del valor. La de
  // la ranura se escribe desde el dato como llegó (ADR 0173, «Qué se supone»).
  const rawGoal = firstValue(main, "goal");
  const readGoal = toNumber(rawGoal);
  // En otra moneda o unidad no se dibuja en la misma escala ni se calcula cuánto se lleva.
  const otherGoal = readGoal !== null && !write.comparable(columnOf("value"), columnOf("goal"));
  const slotGoal = otherGoal ? null : readGoal;
  const goal = otherGoal ? null : (slotGoal ?? chosen.goal);
  const shownGoal = slotGoal === null ? chosen.goal : rawGoal;
  const writeGoal = slotGoal === null ? writeValue : write.value(columnOf("goal"), chosen);

  // Los rangos de la ranura mandan si traen al menos un número; si no, los de la opción.
  const fromSlot = Array.from({ length: MAX_RANGES }, (_, i) => ({
    raw: firstValue(main, "ranges", i),
    column: columnOf("ranges", i),
  })).filter(
    (bound) => toNumber(bound.raw) !== null && write.comparable(columnOf("value"), bound.column),
  );
  const bounds = boundsOf(
    fromSlot.length > 0 ? fromSlot.map((bound) => toNumber(bound.raw)) : chosen.ranges,
  );
  // Cada límite escrito con su columna si salió de la ranura, o con la forma del valor si no.
  const writtenBounds = bounds.map((bound) => {
    const found = fromSlot.find((candidate) => toNumber(candidate.raw) === bound);
    return found ? write.value(found.column, chosen)(found.raw) : writeValue(bound);
  });

  const scale = scaleOf([current, goal, ...bounds]);
  // El comienzo y el final de la escala son siempre uno de los valores (o el cero): se escriben
  // desde ese dato como llegó, no desde la cuenta.
  const known = [
    { at: current, text: writeValue(value) },
    { at: goal, text: goal === null ? "" : writeGoal(shownGoal) },
    ...bounds.map((bound, i) => ({ at: bound, text: writtenBounds[i] ?? "" })),
  ];
  const textAt = (point: number) =>
    known.find((candidate) => candidate.at === point)?.text ?? writeValue(point);
  const bands = scale ? bandsOf(scale, bounds, chosen.goodWhen) : [];
  const progress = goalProgress(current, goal);
  const shown = progress === null ? null : write.progress(progress);
  // Cumplir la meta es llegar a ella si lo bueno es subir, y no pasarla si lo bueno es bajar.
  const reached =
    chosen.highlightReached &&
    shown !== null &&
    (chosen.goodWhen === "up"
      ? shown.reached
      : chosen.goodWhen === "down" && progress !== null && progress <= 1);

  const [first = "", second = "", third = ""] = writtenBounds;
  const summary = [
    scale
      ? t("summary", {
          value: writeValue(value),
          start: textAt(scale.start),
          end: textAt(scale.end),
        })
      : writeValue(value),
    goal === null ? null : t("summaryGoal", { goal: writeGoal(shownGoal) }),
    // La conjunción es del idioma de la pantalla, no del espacio: va en la clave, no en una lista.
    writtenBounds.length === 2
      ? t("summaryTwoRanges", { first, second })
      : writtenBounds.length === 3
        ? t("summaryThreeRanges", { first, second, third })
        : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <p className="m-0">
        <BaseFigure text={writeValue(value)} />
      </p>
      {chosen.showGoal && shown !== null ? (
        // Como el avance de la base (ADR 0198): el nombre a la izquierda, el porcentaje a la derecha.
        <p className="numeric m-0 mt-3 flex flex-wrap justify-between gap-x-2 text-body">
          <span className="text-muted-foreground">{t("goal")}</span>
          <span className="text-muted-foreground">
            {t.rich("progress", {
              percent: shown.text,
              goal: writeGoal(shownGoal),
              v: (chunks) => <span className="font-strong text-foreground">{chunks}</span>,
            })}
          </span>
        </p>
      ) : null}
      {chosen.showGoal && otherGoal ? (
        <p className="numeric m-0 mt-3 text-caption text-muted-foreground">
          {shared("goalOtherUnit", { goal: write.value(columnOf("goal"), chosen)(rawGoal) })}
        </p>
      ) : null}
      <figure
        role="img"
        aria-label={summary}
        className="relative m-0 mt-2 h-4 w-full overflow-hidden rounded-pill"
      >
        {/* El dibujo llena la caja sin darle alto: si no, el SVG pediría su propia proporción. */}
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${SCALE_WIDTH} ${SCALE_HEIGHT}`}
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
        >
          {bands.length === 0 ? (
            <path d={`M0 0H${SCALE_WIDTH}V${SCALE_HEIGHT}H0Z`} className={TRACK_FILL} />
          ) : (
            bands.map((band) => (
              <path key={`${band.from}-${band.to}`} d={bandPath(band)} className={band.fill} />
            ))
          )}
          {scale && current !== null ? (
            <path
              d={barPath(scale, current)}
              data-reached={reached ? "true" : undefined}
              className={reached ? "fill-success" : ACCENT_FILL[chosen.accent]}
            />
          ) : null}
          {scale && goal !== null ? (
            <path
              d={markPath(scale, goal)}
              vectorEffect="non-scaling-stroke"
              className="fill-none stroke-foreground stroke-(length:--mx-border-thick)"
            />
          ) : null}
        </svg>
      </figure>
      {chosen.showScale && scale ? (
        <p
          aria-hidden="true"
          className="numeric m-0 mt-1 flex justify-between gap-2 text-caption text-muted-foreground"
        >
          <span>{textAt(scale.start)}</span>
          <span>{textAt(scale.end)}</span>
        </p>
      ) : null}
    </div>
  );
}
