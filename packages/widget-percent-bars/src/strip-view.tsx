/** The single bar on the page, and the mark of each part beside its name. */
import type { ChartTheme } from "@mixto/core";
import { coordinate, stretch } from "@mixto/widgets-kit/outline";
import { Ink, inksOver, Lost, Outline, useFocused } from "@mixto/widgets-kit/parts/ink";
import type { Mark } from "@mixto/widgets-kit/parts/options";
import { coverOf, type Shades } from "@mixto/widgets-kit/parts/paint";
import type { Part } from "@mixto/widgets-kit/parts/reading";
import { type KeyboardEvent, useId } from "react";
import type { Sized } from "./heights";
import type { Inside } from "./inside";
import type { Stretch } from "./strip";

export function StripView({
  strip,
  inside,
  size,
  across,
  unit,
  theme,
  shadesOf,
  label,
  halves,
  full,
  told,
  chosen,
  nameOf,
  onPick,
}: {
  strip: readonly Stretch[];
  inside: ReadonlyMap<string, Inside>;
  size: Sized;
  /** In pixels: as wide as what it is in. */
  across: number;
  unit: number;
  theme: ChartTheme;
  shadesOf: (part: Part) => Shades;
  label: string;
  /** The strength says which make half of the whole. */
  halves: boolean;
  /** Each part in the whole of its color. */
  full: boolean;
  told: ReadonlySet<string>;
  chosen: string | null;
  /** What a part says when it is not in the list: then it is a button itself. */
  nameOf: (part: Part) => string | null;
  onPick: (part: Part) => void;
}) {
  const id = useId();
  const names = new Map(strip.map(({ part }) => [part.key, nameOf(part)]));
  const focused = useFocused();
  const held = strip.find(({ part }) => part.key === focused.key);
  const isAlone = [...names.values()].some((name) => name !== null);
  return (
    <svg
      role={isAlone ? "group" : "img"}
      aria-label={label}
      data-strip=""
      data-enter="line"
      viewBox={`0 0 ${coordinate(across)} ${coordinate(size.units * unit)}`}
      preserveAspectRatio="xMinYMid meet"
      className={`block w-full shrink-0 touch-manipulation overflow-visible ${size.box}`}
    >
      {strip.map((one, at) => {
        const { part, had, added, lost, from, strong } = one;
        const shades = shadesOf(part);
        const cover = coverOf(shades, { full, halves, strong, chosen: chosen === part.key });
        const name = names.get(part.key) ?? null;
        // What is not there any more has nothing to choose, but it is heard with the rest.
        const isButton = name !== null && part.kind !== "gone";
        const press = (event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onPick(part);
        };
        return (
          // With the keyboard it is chosen in the list, where each part is a button.
          // biome-ignore lint/a11y/noStaticElementInteractions: see above
          <g
            key={part.key}
            data-part={part.key}
            role={name === null ? undefined : isButton ? "button" : "img"}
            tabIndex={isButton ? 0 : undefined}
            aria-label={name ?? undefined}
            aria-current={isButton && chosen === part.key ? true : undefined}
            onKeyDown={isButton ? press : undefined}
            onFocus={focused.onFocus(part.key)}
            onBlur={focused.onBlur}
            onClick={() => onPick(part)}
            className={part.kind === "gone" ? undefined : "cursor-pointer outline-none"}
          >
            {had === "" ? null : <path data-stretch="had" d={had} fill={cover} />}
            {added === "" ? null : <path data-stretch="added" d={added} fill={shades.full} />}
            <Lost d={lost} />
            <Ink
              id={`${id}-${at}`}
              words={inside.get(part.key)?.words ?? []}
              x={from}
              strong={added}
              rest={had + lost}
              inks={inksOver(theme, had === "" ? theme.background : cover, shades.full)}
            />
            <path d={one.touch} fill="transparent" />
          </g>
        );
      })}
      {strip
        .filter(({ part }) => told.has(part.key) || chosen === part.key)
        .map(({ part, outline }) => (
          <Outline key={part.key} d={outline} surface={theme.background} />
        ))}
      {held ? <Outline d={held.outline} surface={theme.background} says="focus" /> : null}
    </svg>
  );
}

/** In the units of the mark: how long and how tall it is, and the least that is seen of a part. */
const SPOT = { long: 26, tall: 8, least: 1.5 } as const;
const TRACK = stretch(0, SPOT.long, 0, SPOT.tall, { left: 2, right: 2 });
const DOT = stretch(0, 8, 0, 8, { left: 2, right: 2 });

/** Before its name, each part as it is in the bar: where it starts and how much it takes. */
export function StripMark({
  piece,
  across,
  shades,
  mark,
}: {
  piece: Stretch | undefined;
  across: number;
  shades: Shades;
  mark: Mark;
}) {
  if (mark === "none") return null;
  if (mark === "dot") {
    return (
      <svg viewBox="0 0 8 8" aria-hidden="true" className="size-2 shrink-0">
        <path d={DOT} fill={piece ? shades.full : "none"} />
      </svg>
    );
  }
  const scale = SPOT.long / Math.max(across, 1);
  const from = Math.min((piece?.from ?? 0) * scale, SPOT.long - SPOT.least);
  const to = Math.max((piece?.to ?? 0) * scale, from + SPOT.least);
  const ends = { left: from < 0.5 ? 2 : 0, right: to > SPOT.long - 0.5 ? 2 : 0 };
  return (
    <svg viewBox="0 0 26 8" aria-hidden="true" className="h-2 w-6.5 shrink-0">
      {piece ? (
        <>
          <path d={TRACK} className="fill-border" />
          <path d={stretch(from, to, 0, SPOT.tall, ends)} fill={shades.full} />
        </>
      ) : null}
    </svg>
  );
}
