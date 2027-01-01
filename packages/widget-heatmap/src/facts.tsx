/** What is known of the map before looking at it cell by cell, and its color scale (ADR 0396). */
import { type Finding, Told } from "@mixto/widgets-kit/told";
import { type PointerEvent, type ReactNode, useId } from "react";
import type { Scale } from "./color";
import type { FactKey, HeatmapOptions } from "./options";
import type { Reading } from "./read";
import type { Sayer } from "./say";

export interface Fact extends Finding {
  readonly key: FactKey;
}

/** What was chosen to be said, in its order. One there is no figure for is not said. */
export function factsOf(
  reading: Reading,
  say: Sayer,
  scale: Scale,
  { facts }: Pick<HeatmapOptions, "facts">,
): readonly Fact[] {
  const { t } = say;
  const { low, high, cells, whole, rows, hiddenRows, kind } = reading;
  const { limit } = scale;
  const counted = (isOne: (value: number) => boolean) => ({
    figure: say.count(cells.filter(({ value }) => isOne(value)).length),
    unit: t("of", { count: say.count(cells.length) }),
  });
  const found = (key: FactKey): Omit<Finding, "tone"> | null => {
    if (key === "past" || key === "rest") {
      if (limit === null) return null;
      const value = say.limit(limit);
      return key === "past"
        ? { label: t(scale.past, { value }), ...counted(scale.isOut) }
        : {
            label: t(scale.past === "under" ? "orMore" : "orLess", { value }),
            ...counted((one) => !scale.isOut(one)),
          };
    }
    if (key === "whole") {
      if (whole === null) return null;
      const count = rows.length + hiddenRows;
      const each = () =>
        kind === "total" ? t("each", { value: say.usual(whole / count) }) : t("ofAll");
      return { label: say.figure, figure: say.sum(whole), unit: count < 2 ? "" : each() };
    }
    const end = key === "high" ? high : low;
    return end && { label: t(key), figure: say.amount(end.value), unit: say.where(end) };
  };
  return facts.flatMap(({ says, name, detail }) => {
    const fact = found(says);
    if (!fact) return [];
    return [
      {
        ...fact,
        key: says,
        label: name.trim() || fact.label,
        unit: detail ? fact.unit : "",
      },
    ];
  });
}

/** Each one tells its cells apart while it is pointed at, or until it is chosen again. */
export function Facts({
  facts,
  marked,
  onMark,
  onPoint,
  hint,
}: {
  facts: readonly Fact[];
  marked: FactKey | null;
  onMark: (key: FactKey | null) => void;
  onPoint: (key: FactKey | null) => void;
  hint: string;
}) {
  const each = facts.map((fact, at) => {
    const tells = fact.key !== "whole";
    return (
      <div
        // Its place is its identity: the same one may be said twice, with another name.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        key={at}
        className="min-w-0 max-w-full"
        onPointerEnter={tells ? () => onPoint(fact.key) : undefined}
        onPointerLeave={tells ? () => onPoint(null) : undefined}
      >
        <Told
          said={fact}
          under
          marked={marked === fact.key}
          onMark={tells ? () => onMark(marked === fact.key ? null : fact.key) : null}
          hint={hint}
        />
      </div>
    );
  });
  return <div className="flex min-w-0 flex-wrap items-start gap-x-7 gap-y-2">{each}</div>;
}

const ACROSS = 144;
const DOWN = 12;
const STRIP = `M3 0H${ACROSS - 3}Q${ACROSS} 0 ${ACROSS} 3V${DOWN - 3}Q${ACROSS} ${DOWN} ${ACROSS - 3} ${DOWN}H3Q0 ${DOWN} 0 ${DOWN - 3}V3Q0 0 3 0Z`;

/** How much a color is worth: going over it tells apart the cells that have it. */
export function ScaleStrip({
  scale,
  say,
  at,
  onBand,
}: {
  scale: Scale;
  say: Sayer;
  /** The value pointed at in the map, told apart in the scale. */
  at: number | null;
  onBand: (value: number | null) => void;
}): ReactNode {
  const id = useId();
  const { t } = say;
  const { own, limit, from, to } = scale;
  const ends = own ? [t("ownLow"), t("ownHigh")] : [say.amount(from), say.amount(to)];
  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onBand(from + ((event.clientX - box.left) / (box.width || 1)) * (to - from));
  };
  const pin = at === null || own ? null : scale.place(at) * ACROSS;
  const edge = limit === null ? null : scale.place(limit) * ACROSS;
  return (
    <div
      data-heat-scale=""
      // What is written over the limit has a line of its own.
      className={`numeric ml-auto flex items-center gap-2 whitespace-nowrap pb-0.5 text-caption text-muted-foreground ${limit === null ? "" : "pt-4"}`}
    >
      <span>{ends[0]}</span>
      <div
        className="relative h-3 w-36"
        onPointerMove={own ? undefined : point}
        onPointerLeave={own ? undefined : () => onBand(null)}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${ACROSS} ${DOWN}`}
          className="block size-full overflow-visible fill-none"
        >
          <linearGradient id={id}>
            {scale.strip.map((color, step) => (
              <stop
                // The place in the scale is the identity of a color: two may be the same.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={step}
                offset={step / (scale.strip.length - 1)}
                stopColor={color}
              />
            ))}
          </linearGradient>
          <path d={STRIP} fill={`url(#${id})`} />
          {edge === null || limit === null ? null : (
            <>
              <path
                data-heat-limit=""
                d={`M${edge} -3V${DOWN + 3}`}
                strokeDasharray="3 2"
                className="stroke-foreground stroke-(length:--mx-stroke-spark)"
              />
              <text x={edge} y={-7} textAnchor="middle" className="fill-foreground text-caption">
                {say.limit(limit)}
              </text>
            </>
          )}
          {pin === null ? null : (
            <path
              data-heat-pin=""
              d={`M${pin - 1} -3H${pin + 1}V${DOWN + 3}H${pin - 1}Z`}
              className="fill-foreground stroke-card stroke-(length:--mx-border-thin) [paint-order:stroke]"
            />
          )}
        </svg>
      </div>
      <span>{ends[1]}</span>
    </div>
  );
}
