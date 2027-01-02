import type { WidgetViewProps } from "@mixto/widgets";
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { countUp } from "@mixto/widgets-kit/entrance";
import { BASE_MAIN_FIGURE, BaseFigure } from "@mixto/widgets-kit/figure";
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
import { zoneNames } from "./say";
import {
  bandPath,
  bandsOf,
  bandsOfZones,
  barPath,
  boundsOf,
  endsOf,
  MAX_RANGES,
  markPath,
  SCALE_HEIGHT,
  SCALE_WIDTH,
  scaleOf,
  TRACK_FILL,
} from "./scale";
import { edgesOf, judge, zonesByHand } from "./zones";

/**
 * The bullet of version 1 (ADR 0209), with the base of ADR 0198: the figure on top; below, how much of the goal it has
 * (like the base progress) and a bar from zero to the value over the background ranges, with the goal as a
 * stripe; at the foot, where the scale starts and ends. The goal and the ranges come from their slots and, if
 * they bring no value, from the options. Everything stuck to the top, in reading order. States are drawn by
 * the viewer; every text comes from the language keys, every number from the format function and every color
 * from the theme (ADR 0173 and 0209).
 */
export function PlainBullet({
  view: { data, format, options },
}: {
  view: WidgetViewProps<ReactNode>;
}) {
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

  // The slot goal rules; the option is the fallback, written with the shape of the value. The slot
  // one is written from the data as it arrived (ADR 0173, «What is assumed»).
  const rawGoal = firstValue(main, "goal");
  const readGoal = toNumber(rawGoal);
  // In another currency or unit it is not drawn on the same scale, and how far it got is not
  // calculated.
  const otherGoal = readGoal !== null && !write.comparable(columnOf("value"), columnOf("goal"));
  const slotGoal = otherGoal ? null : readGoal;
  const goal = otherGoal ? null : (slotGoal ?? chosen.goal);
  const shownGoal = slotGoal === null ? chosen.goal : rawGoal;
  const writeGoal = slotGoal === null ? writeValue : write.value(columnOf("goal"), chosen);

  // The slot ranges rule if they bring at least one number; if not, the zones written by hand.
  const fromSlot = Array.from({ length: MAX_RANGES }, (_, i) => ({
    raw: firstValue(main, "ranges", i),
    column: columnOf("ranges", i),
  })).filter(
    (bound) => toNumber(bound.raw) !== null && write.comparable(columnOf("value"), bound.column),
  );
  const byHand = fromSlot.length === 0;
  const zones = byHand ? zonesByHand(chosen.zones, zoneNames(t)) : [];
  const bounds = byHand
    ? [...new Set([...edgesOf(zones), ...(chosen.scaleTo === null ? [] : [chosen.scaleTo])])]
    : boundsOf(fromSlot.map((bound) => toNumber(bound.raw)));
  // Each limit written with its column if it came from the slot, or with the shape of the value if
  // not.
  const writtenBounds = bounds.map((bound) => {
    const found = fromSlot.find((candidate) => toNumber(candidate.raw) === bound);
    return found ? write.value(found.column, chosen)(found.raw) : writeValue(bound);
  });

  const scale = scaleOf([
    current,
    goal,
    ...bounds,
    ...(chosen.scaleTo === null ? endsOf(zones) : []),
  ]);
  // The start and end of the scale are always one of the values (or zero): they are written from
  // that data as it arrived, not from the calculation.
  const known = [
    { at: current, text: writeValue(value) },
    { at: goal, text: goal === null ? "" : writeGoal(shownGoal) },
    ...bounds.map((bound, i) => ({ at: bound, text: writtenBounds[i] ?? "" })),
  ];
  const textAt = (point: number) =>
    known.find((candidate) => candidate.at === point)?.text ?? writeValue(point);
  const bands = !scale
    ? []
    : zones.length > 0
      ? bandsOfZones(scale, zones)
      : bandsOf(scale, bounds, chosen.goodWhen);
  const zone = current === null ? undefined : judge(zones, current)?.zone;
  const progress = goalProgress(current, goal);
  const shown = progress === null ? null : write.progress(progress);
  // Meeting the goal is reaching it if good means rising, and not going past it if good means
  // falling.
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
    // The conjunction belongs to the screen language, not to the workspace: it goes in the key, not
    // in a list.
    writtenBounds.length === 2
      ? t("summaryTwoRanges", { first, second })
      : writtenBounds.length === 3
        ? t("summaryThreeRanges", { first, second, third })
        : null,
    zone?.called === "name" ? t("reading", { value: t("zone"), zone: zone.name }) : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <p className="m-0">
        <BaseFigure
          text={writeValue(value)}
          size={BASE_MAIN_FIGURE}
          count={countUp(value, writeValue)}
        />
      </p>
      {chosen.showGoal && shown !== null ? (
        // Like the base progress (ADR 0198): the name on the left, the percentage on the right.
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
        {/* The drawing fills the box without setting height, or the SVG would impose its ratio. */}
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
              // From the edge of the drawing: a bar that starts further in has no base there.
              data-enter={scale.start === 0 ? "bar" : undefined}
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
