/** What is said of the point somebody looks at, and where (ADR 0413). */
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Box } from "./frame";
import type { ScatterOptions } from "./options";
import { cardPlace, type Kept } from "./place";
import type { Axis, Point, Reading } from "./read";
import type { Sayer } from "./say";

/** How many of those at the same place are named. */
const NAMED = 4;

/** What makes it one that goes out, or not, in a few words. */
export function stateOf(
  reading: Reading,
  point: Point,
  say: Sayer,
  chosen: ScatterOptions,
): readonly string[] {
  const { t } = say;
  const { kind } = reading;
  if (kind === "corners") {
    const name = point.corner && chosen[point.corner];
    return name ? [name] : [];
  }
  if (kind === "follow") {
    if (point.gap === null || point.expected === null) return [];
    return [
      t("gapOf", {
        gap: say.gap(point.gap),
        out: point.off === 0 ? "no" : "yes",
      }),
      ...(chosen.showExpected ? [t("wasExpected", { value: say.expected(point.expected) })] : []),
    ];
  }
  if (kind !== "center") return [];
  const over = (axis: Axis) => {
    const side = point.out[axis];
    return side === 0 ? [] : [t(side > 0 ? "overUsual" : "underUsual", { name: say[axis].title })];
  };
  return point.off === 0 ? [t("insideBoth")] : [...over("x"), ...over("y")];
}

/** The same said aloud, for whoever goes over the points with the keyboard. */
export const aloudOf = (
  reading: Reading,
  point: Point,
  say: Sayer,
  chosen: ScatterOptions,
): string =>
  [
    point.name,
    ...(["x", "y"] as const).map((axis) =>
      say.t("named", { name: say[axis].title, value: say[axis].of(point) }),
    ),
    ...[stateOf(reading, point, say, chosen).join(", ")].filter(Boolean),
  ].join(". ");

const HEAD = "p-0 pl-3 text-right font-regular text-muted-foreground whitespace-nowrap";
const QUIET = "numeric p-0 pl-3 text-right text-muted-foreground whitespace-nowrap";

export function PointCard({
  point,
  same,
  reading,
  say,
  chosen,
}: {
  point: Point;
  /** Those drawn at the same place. */
  same: readonly Point[];
  reading: Reading;
  say: Sayer;
  chosen: ScatterOptions;
}) {
  const { t } = say;
  const many = reading.points.length > 2;
  const [usual, place] = [chosen.showUsual && many, chosen.showPlace && many];
  const group = reading.groups[point.group]?.name;
  const names = [point, ...same];
  const states = stateOf(reading, point, say, chosen);
  return (
    <>
      <p className="m-0 break-words font-strong">
        {same.length > 0
          ? t("atSame", { number: names.length, count: say.count(names.length) })
          : point.name}
      </p>
      {same.length > 0 ? (
        <p className="m-0 line-clamp-3 break-words text-muted-foreground">
          {names
            .slice(0, NAMED)
            .map(({ name }) => name)
            .join(", ")}
          {names.length > NAMED
            ? ` ${t("andMore", { count: say.count(names.length - NAMED) })}`
            : null}
        </p>
      ) : group === undefined ? null : (
        <p className="m-0 truncate text-muted-foreground">{group}</p>
      )}
      <table className="mt-1 w-full border-collapse">
        {usual || place ? (
          <thead>
            <tr>
              <td className="p-0" colSpan={2} />
              {usual ? <th className={HEAD}>{t("median")}</th> : null}
              {place ? (
                <th className={HEAD}>{t("of", { count: say.count(reading.points.length) })}</th>
              ) : null}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {(["x", "y"] as const).map((axis) => (
            <tr key={axis}>
              <th className="p-0 text-left font-regular text-muted-foreground">
                {say[axis].title}
              </th>
              <td className="numeric whitespace-nowrap p-0 pl-3 text-right font-emphasis">
                {say[axis].of(point)}
              </td>
              {usual ? <td className={QUIET}>{say[axis].value(reading.typical[axis])}</td> : null}
              {place ? (
                <td className={QUIET}>{t("ordinal", { place: point.rank[axis] })}</td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {states.length === 0 ? null : (
        <div className="mt-1.5 border-t-(length:--mx-border-thin) pt-1.5">
          {states.map((state, at) => (
            <p
              key={state}
              className={`numeric m-0 ${at === 0 && point.off !== 0 ? "font-emphasis" : "text-muted-foreground"}`}
            >
              {state}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The card, where it covers neither the point nor what is written around it. It is measured once it
 * is in the page: until then nobody sees it. The policy of the page lets nothing be placed with a
 * style, so it goes in a drawing, which is moved with an attribute.
 */
export function CardAt({
  at,
  within,
  kept,
  narrow,
  children,
}: {
  at: readonly [x: number, y: number];
  within: Box;
  kept: readonly Kept[];
  narrow: boolean;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<readonly [number, number] | null>(null);
  // What it says changes how tall it is: it is measured each time.
  useLayoutEffect(() => {
    const { offsetWidth = 0, offsetHeight = 0 } = card.current ?? {};
    setSize((before) =>
      before?.[0] === offsetWidth && before[1] === offsetHeight
        ? before
        : [offsetWidth, offsetHeight],
    );
  });
  const [x, y] = size ? cardPlace({ at, card: size, within, kept }) : [0, 0];
  return (
    <svg
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 z-10 block size-full overflow-visible ${size ? "" : "invisible"}`}
    >
      <g transform={`translate(${x} ${y})`}>
        <foreignObject className="h-0.5 w-80 overflow-visible">
          <div
            ref={card}
            data-scatter-card=""
            className={`w-max rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2 text-caption text-card-foreground shadow-floating ${narrow ? "max-w-72" : "max-w-80"}`}
          >
            {children}
          </div>
        </foreignObject>
      </g>
    </svg>
  );
}
