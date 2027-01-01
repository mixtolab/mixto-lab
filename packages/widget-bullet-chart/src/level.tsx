/**
 * A figure on one scale with its zones (ADR 0376): where it is, which way is the good one and how
 * much is missing. With dates, under it, in which zone each of them was.
 */
import { stretch } from "@mixto/widgets-kit/outline";
import { Layer } from "@mixto/widgets-kit/plot-canvas";
import type { ReactNode } from "react";
import { type PointerEvent, useState } from "react";
import type { Dated } from "./columns";
import type { BulletOptions } from "./options";
import { alarmOf, alarmText, GOAL_LINE, hueOf, TEXT } from "./paint";
import type { Placed } from "./read";
import type { Sayer } from "./say";
import { edgesOf, type Judged, spanOf, type Zone } from "./zones";

const BAR = 40;
const CORNER = 6;
/** What the mark of the figure goes past the bar, and the room of what is written over it. */
const PIN = 6;
const ARROW = 16;
const WRITTEN = 34;
const LIMITS = 24;

/** The background of each zone of the bar: the one the figure is in is told apart. */
function boxFill(zone: Zone, inside: boolean, chosen: BulletOptions): string | null {
  const { fill } = hueOf({ ...chosen, redOut: false }, false);
  if (zone.is === "good") {
    if (inside) return `${fill} opacity-34`;
    return chosen.tint === "none" ? null : `${fill} opacity-14`;
  }
  const [bad, watch] = inside ? ["opacity-42", "opacity-20"] : ["opacity-17", "opacity-7"];
  return inside || chosen.tint === "all"
    ? `${alarmOf(chosen)} ${zone.is === "bad" ? bad : watch}`
    : null;
}

/** Where the name of a zone goes: in its middle or, if the figure is there, at the side left free. */
function nameAt(
  { from, to, pin }: { readonly from: number; readonly to: number; readonly pin: number | null },
  wide: number,
): number | null {
  const [middle, needed] = [(from + to) / 2, wide + 14];
  if (to - from < needed) return null;
  if (pin === null || Math.abs(pin - middle) > needed / 2) return middle;
  const left = pin - from >= to - pin;
  const free = left ? pin - from : to - pin;
  if (free < needed + 6) return null;
  return left ? from + free / 2 : to - free / 2;
}

export function ScaleDrawing({
  place,
  judged,
  across: width,
  chosen,
  say,
  widthOf,
}: {
  place: Placed;
  judged: Judged;
  across: number;
  chosen: BulletOptions;
  say: Sayer;
  widthOf: (text: string) => number;
}) {
  const { zones } = place;
  const value = place.value ?? 0;
  const goal = chosen.showGoal ? place.goal : null;
  const edges = edgesOf(zones);
  const [low, high] = spanOf(edges, goal === null ? [value] : [value, goal], {
    atLeast: chosen.scaleTo,
    tip: 0.75,
    share: say.percent,
  });
  const x = (at: number) => Math.min(width, Math.max(0, ((at - low) / (high - low)) * width));
  const pin = Math.min(width - 2, Math.max(2, x(value)));
  const away = chosen.showBack && judged.edge !== null && say.tidy(judged.out) !== 0;
  const word = away && !chosen.showSummary ? say.distance(judged.out) : null;
  const goalText = goal === null ? null : `${say.t("goal")} ${say.amount(goal)}`;
  const top = word !== null || goalText !== null ? WRITTEN : away ? ARROW : PIN + 2;
  const bottom = top + BAR;
  const size = { across: width, down: bottom + (chosen.showScale ? LIMITS : PIN) };
  const inside = (at: number, half: number) => Math.min(width - half, Math.max(half, at));
  const edge = x(judged.edge ?? value);
  const heading = edge < pin ? 1 : -1;
  const said = edges
    .map((one) => ({ one, text: say.bare(one) }))
    .filter(({ one, text }, at, all) => {
      const before = all[at - 1];
      return !before || x(one) - x(before.one) > (widthOf(text) + widthOf(before.text)) / 2 + 6;
    });
  return (
    <div className="relative">
      {/* It holds the room of the layers over it. */}
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${size.down}`} className="block w-full" />
      <Layer size={size}>
        {zones.map((zone, at) => {
          const from = at === 0 ? 0 : x(zone.from);
          const to = at + 1 < zones.length ? x(zones[at + 1]?.from ?? high) : width;
          if (to - from < 0.5) return null;
          const ends = { left: from === 0 ? CORNER : 0, right: to === width ? CORNER : 0 };
          const own = at === judged.at;
          const fill = boxFill(zone, own, chosen);
          const middle = nameAt({ from, to, pin: own ? pin : null }, widthOf(zone.name));
          return (
            <g key={zone.key} data-lane={zone.is}>
              {fill === null ? null : (
                <path d={stretch(from, to, top, bottom, ends)} className={fill} />
              )}
              <path
                d={stretch(
                  from + 0.5,
                  to - (to === width ? 0.5 : -0.5),
                  top + 0.5,
                  bottom - 0.5,
                  ends,
                )}
                className="stroke-border stroke-(length:--mx-border-thin)"
              />
              {middle === null ? null : (
                <text
                  x={middle}
                  y={top + BAR / 2 + 4}
                  textAnchor="middle"
                  className={`${TEXT} ${own ? "fill-foreground font-emphasis" : "fill-muted-foreground"}`}
                >
                  {zone.name}
                </text>
              )}
            </g>
          );
        })}
        {chosen.showScale
          ? said.map(({ one, text }) => (
              <text
                key={one}
                x={inside(x(one), widthOf(text) / 2)}
                y={bottom + 20}
                textAnchor="middle"
                className={`${TEXT} fill-muted-foreground`}
              >
                {text}
              </text>
            ))
          : null}
      </Layer>
      <Layer size={size} arrives="column">
        {away ? (
          <path
            data-back=""
            d={`M${pin} ${top - 9}H${edge}M${edge + heading * 5} ${top - 13}L${edge} ${top - 9}L${edge + heading * 5} ${top - 5}`}
            strokeLinejoin="round"
            className={`${chosen.redOut ? "stroke-danger" : "stroke-foreground"} stroke-(length:--mx-stroke-spark)`}
          />
        ) : null}
        {word === null ? null : (
          <text
            x={inside((pin + edge) / 2, widthOf(word) / 2)}
            y={top - 19}
            textAnchor="middle"
            className={`${TEXT} ${alarmText(chosen)} font-emphasis`}
          >
            {word}
          </text>
        )}
        {goal === null || goalText === null ? null : (
          <>
            <path d={`M${x(goal)} ${top - 4}V${bottom + 4}`} className={GOAL_LINE} />
            {word === null ? (
              <text
                x={inside(x(goal), widthOf(goalText) / 2)}
                y={top - 19}
                textAnchor="middle"
                className={`${TEXT} fill-foreground font-emphasis`}
              >
                {goalText}
              </text>
            ) : null}
          </>
        )}
      </Layer>
      <Layer size={size} arrives="line">
        <path
          d={stretch(pin - 3.5, pin + 3.5, top - PIN, bottom + PIN, { left: 3, right: 3 })}
          className="fill-card"
        />
        <path
          data-pin=""
          d={stretch(pin - 1.5, pin + 1.5, top - PIN, bottom + PIN, { left: 1.5, right: 1.5 })}
          className="fill-foreground"
        />
      </Layer>
    </div>
  );
}

const STRIP = 20;
const GAP = 2;
const CARD =
  "pointer-events-none absolute top-full z-10 mt-1 w-max min-w-44 max-w-full rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-left text-caption text-card-foreground shadow-floating";

function stateFill(judged: Judged | null, chosen: BulletOptions): string {
  if (!judged) return "stroke-border stroke-(length:--mx-border-thin)";
  if (judged.zone.is === "good")
    return `${hueOf({ ...chosen, redOut: false }, false).fill} opacity-24`;
  return judged.zone.is === "bad" ? alarmOf(chosen) : `${alarmOf(chosen)} opacity-36`;
}

/** In which zone each date was, one beside another. */
export function StatesStrip({
  reading,
  across: width,
  chosen,
  say,
  names,
  ends: [first, last],
  card,
}: {
  reading: Dated;
  across: number;
  chosen: BulletOptions;
  say: Sayer;
  names: readonly string[];
  /** The first date and the last one, in few letters. */
  ends: readonly [string, string];
  card: ((row: number) => ReactNode) | null;
}) {
  const { places, lasts } = reading;
  const [lit, setLit] = useState<number | null>(null);
  const each = width / places.length;
  const gap = each >= GAP * 3 ? GAP : 0;
  const known = places.filter(({ judged }) => judged?.known);
  const out = known.filter(({ judged }) => judged?.off);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width: wide } = event.currentTarget.getBoundingClientRect();
    const at = Math.floor(((event.clientX - left) / wide) * places.length);
    setLit(Math.min(places.length - 1, Math.max(0, at)));
  };
  return (
    <div className="relative flex min-w-0 flex-col gap-1.5">
      <div onPointerMove={point} onPointerDown={point} onPointerLeave={() => setLit(null)}>
        <svg
          role="img"
          aria-label={say.t("days", { step: lasts })}
          viewBox={`0 0 ${width} ${STRIP}`}
          className="block w-full overflow-visible fill-none"
        >
          {places.map(({ judged }, at) => (
            <path
              key={names[at]}
              data-state={judged?.zone.is ?? "none"}
              d={stretch(
                at * each,
                (at + 1) * each - gap,
                judged ? 0 : 0.5,
                judged ? STRIP : STRIP - 0.5,
                {
                  left: gap,
                  right: gap,
                },
              )}
              className={stateFill(judged, chosen)}
            />
          ))}
          {lit === null ? null : (
            <path
              d={stretch(lit * each - 1, (lit + 1) * each - gap + 1, -1, STRIP + 1, {
                left: 3,
                right: 3,
              })}
              className="stroke-foreground stroke-(length:--mx-stroke-spark)"
            />
          )}
        </svg>
      </div>
      <p className="numeric m-0 flex flex-wrap justify-between gap-x-3 text-caption text-muted-foreground">
        <span>{first}</span>
        {known.length > 0 ? (
          <span className="font-emphasis text-foreground">
            {say.t("someOut", { some: say.count(out.length), all: say.count(known.length) })}
          </span>
        ) : null}
        <span>{last}</span>
      </p>
      {lit !== null && card ? (
        <div
          aria-hidden="true"
          className={`${CARD} ${lit * 2 < places.length ? "left-0" : "right-0"}`}
        >
          {card(lit)}
        </div>
      ) : null}
    </div>
  );
}
