/** The hoop on the page, and the mark of each part beside its name. */
import { ENTRANCE_EASING, EntranceContext } from "@mixto/widgets-kit/entrance";
import { coordinate, stretch } from "@mixto/widgets-kit/outline";
import type { Mark } from "@mixto/widgets-kit/parts/options";
import type { Shades } from "@mixto/widgets-kit/parts/paint";
import type { Part } from "@mixto/widgets-kit/parts/reading";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { type Hoop, type Piece, slice } from "./hoop";

const DASHES = "3 2.5";
const DOT = stretch(0, 8, 0, 8, { left: 2, right: 2 });

/**
 * It opens the way the turn goes, and each line of the table arrives when it gets to its part (ADR
 * 0302). Outside a cell of the viewer it waits for nothing: it is simply there.
 */
function useSweep(length: number) {
  const entrance = useContext(EntranceContext);
  const line = useRef<SVGPathElement>(null);
  const [opening, setOpening] = useState(entrance !== null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it arrives once, however it grows later
  useLayoutEffect(() => {
    const path = line.current;
    if (!path || !entrance) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still || typeof path.animate !== "function") {
      setOpening(false);
      return;
    }
    let sweep: Animation | null = null;
    const forget = entrance.whenSeen((duration) => {
      sweep = path.animate([{ strokeDashoffset: length }, { strokeDashoffset: 0 }], {
        duration,
        easing: ENTRANCE_EASING,
        fill: "both",
      });
      sweep.onfinish = () => setOpening(false);
    });
    return () => {
      forget();
      sweep?.cancel();
    };
  }, [entrance]);
  return { line, opening };
}

function Painted({
  piece,
  shades,
  halves,
  full,
  chosen,
}: {
  piece: Piece;
  shades: Shades;
  /** The strength says which make half of the whole. */
  halves: boolean;
  /** Each part in the whole of its color. */
  full: boolean;
  chosen: boolean;
}) {
  const { part, had, added, lost } = piece;
  const soft = coverOf(piece, shades, { halves, full, chosen });
  const paint = (d: string, color: string, what: string) =>
    d === "" ? null : <path data-stretch={what} d={d} fill={color} />;
  return (
    <>
      {paint(added, shades.full, "added")}
      {paint(had, part.kind === "gone" ? "none" : soft, "had")}
      {lost === "" ? null : (
        <path
          data-stretch="lost"
          d={lost}
          fill="none"
          strokeDasharray={DASHES}
          className="stroke-muted-foreground stroke-(length:--mx-border-thin)"
        />
      )}
    </>
  );
}

/** The color of what was already there, which is what is seen the most of a part. */
function coverOf(
  { strong }: Piece,
  shades: Shades,
  { halves, full, chosen }: { halves: boolean; full: boolean; chosen: boolean },
): string {
  if (chosen) return shades.strong;
  if (halves) return strong ? shades.strong : shades.pale;
  return full ? shades.full : shades.soft;
}

/** The middle, which is the whole: half of it when there is half a hoop. */
const middleOf = (r: number, half: boolean) =>
  `M${-r} 0A${r} ${r} 0 0 1 ${r} 0${half ? "" : `A${r} ${r} 0 0 1 ${-r} 0`}Z`;

export function HoopView({
  hoop,
  shadesOf,
  surface,
  inkOver,
  label,
  writes,
  halves,
  full,
  told,
  chosen,
  onPick,
}: {
  hoop: Hoop;
  shadesOf: (part: Part) => Shades;
  /** What it is drawn over: it parts the outline of a piece from the piece. */
  surface: string;
  /** What is read best over a color. */
  inkOver: (color: string) => string;
  label: string;
  /** What is written in each part, if it is. */
  writes: ((part: Part) => string) | null;
  halves: boolean;
  full: boolean;
  told: ReadonlySet<string>;
  chosen: string | null;
  onPick: (part: Part) => void;
}) {
  const id = useId();
  const { width, height, box, hole, pieces, line, sweep, form } = hoop;
  const { line: opens, opening } = useSweep(sweep.length);
  const isTold = (piece: Piece) => told.has(piece.part.key) || chosen === piece.part.key;
  return (
    <svg
      role="img"
      aria-label={label}
      data-hoop={form}
      viewBox={`${-width / 2} ${-width / 2} ${width} ${height}`}
      className={`block h-auto shrink-0 touch-manipulation overflow-visible ${box}`}
    >
      {opening ? (
        <mask id={id}>
          {/* Its stroke is that of a class: what makes it as wide as the hoop is its scale. */}
          <path
            ref={opens}
            d={sweep.d}
            transform={`scale(${sweep.scale})`}
            fill="none"
            stroke="white"
            strokeDasharray={`${sweep.length} ${2 * sweep.length}`}
            strokeDashoffset={sweep.length}
            className="stroke-(length:--spacing)"
          />
        </mask>
      ) : null}
      <g mask={opening ? `url(#${id})` : undefined}>
        {hole > 0 ? (
          <path
            data-whole=""
            d={middleOf(Math.max(hole - 6, 1), form === "half")}
            fill="transparent"
          />
        ) : null}
        {pieces.map((piece) => (
          // With the keyboard it is chosen in the table, where each part is a button.
          // biome-ignore lint/a11y/noStaticElementInteractions: see above
          <g
            key={piece.part.key}
            data-part={piece.part.key}
            onClick={() => onPick(piece.part)}
            className="cursor-pointer"
          >
            <Painted
              piece={piece}
              shades={shadesOf(piece.part)}
              halves={halves}
              full={full}
              chosen={chosen === piece.part.key}
            />
            <path d={piece.touch} fill="transparent" />
          </g>
        ))}
        {line === null ? null : (
          <path
            data-line=""
            d={line}
            fill="none"
            strokeDasharray="4 3"
            className="pointer-events-none stroke-foreground stroke-(length:--mx-stroke-spark)"
          />
        )}
      </g>
      <g className="pointer-events-none">
        {writes
          ? pieces.map((piece) => {
              const { part, label: at, had } = piece;
              if (at === null) return null;
              const shades = shadesOf(part);
              const isChosen = chosen === part.key;
              const under =
                had === ""
                  ? shades.full
                  : coverOf(piece, shades, { halves, full, chosen: isChosen });
              return (
                <text
                  key={part.key}
                  x={coordinate(at.x)}
                  y={coordinate(at.y)}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={inkOver(under)}
                  className="numeric text-caption font-strong"
                >
                  {writes(part)}
                </text>
              );
            })
          : null}
        {pieces.filter(isTold).map((piece) => (
          <g key={piece.part.key} data-outline="" fill="none" strokeLinejoin="round">
            <path d={piece.outline} stroke={surface} className="stroke-(length:--spacing)" />
            <path
              d={piece.outline}
              className="stroke-foreground stroke-(length:--mx-stroke-line)"
            />
          </g>
        ))}
      </g>
    </svg>
  );
}

/** In the units of the mark: where its hoop starts and ends, and the least that is seen of a part. */
const SPOT = { inner: 3, outer: 7, least: 0.05 } as const;
const TURN = 2 * Math.PI;
const ALL = slice(SPOT.inner, SPOT.outer, 0, TURN, 0);

/** Before its name, each part as it is in the hoop: where it starts and how much it takes. */
export function PartMark({
  piece,
  shades,
  mark,
  half,
}: {
  piece: Piece | undefined;
  shades: Shades;
  mark: Mark;
  half: boolean;
}) {
  if (mark === "none") return null;
  if (mark === "dot") {
    return (
      <svg viewBox="0 0 8 8" aria-hidden="true" className="size-2 shrink-0">
        <path d={DOT} fill={piece ? shades.full : "none"} />
      </svg>
    );
  }
  const turn = half ? TURN / 2 : TURN;
  const start = piece ? piece.from * turn - (half ? TURN / 4 : 0) : 0;
  const long = piece ? Math.max((piece.to - piece.from) * turn, SPOT.least * TURN) : 0;
  return (
    <svg viewBox="-7 -7 14 14" aria-hidden="true" className="size-3.5 shrink-0">
      {piece ? (
        <>
          <path d={ALL} className="fill-border" />
          <path d={slice(SPOT.inner, SPOT.outer, start, start + long, 0)} fill={shades.full} />
        </>
      ) : null}
    </svg>
  );
}
