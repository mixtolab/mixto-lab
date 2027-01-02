/** The hoop on the page, and the mark of each part beside its name. */
import { ENTRANCE_EASING, EntranceContext } from "@mixto/widgets-kit/entrance";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { Hoop, Piece } from "./hoop";
import type { Mark } from "./parts/options";
import type { Shades } from "./parts/paint";
import type { Part } from "./parts/reading";

const DASHES = "3 2.5";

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
  const { part, round, had, added, lost } = piece;
  const soft = coverOf(piece, shades, { halves, full, chosen });
  const paint = (d: string, color: string, what: string) =>
    d === "" ? null : (
      <path
        data-stretch={what}
        d={d}
        fill={color}
        stroke={color}
        strokeWidth={round}
        strokeLinejoin="round"
      />
    );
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
  const { width, height, hole, pieces, line, sweep, form } = hoop;
  const { line: opens, opening } = useSweep(sweep.length);
  const isTold = (piece: Piece) => told.has(piece.part.key) || chosen === piece.part.key;
  return (
    <svg
      role="img"
      aria-label={label}
      data-hoop={form}
      width={width}
      height={height}
      viewBox={`${-width / 2} ${-width / 2} ${width} ${height}`}
      className="block shrink-0 touch-manipulation overflow-visible"
    >
      {opening ? (
        <mask
          id={id}
          maskUnits="userSpaceOnUse"
          x={-width}
          y={-width}
          width={2 * width}
          height={2 * width}
        >
          <path
            ref={opens}
            d={sweep.d}
            fill="none"
            stroke="white"
            strokeWidth={sweep.width}
            strokeDasharray={`${sweep.length} ${2 * sweep.length}`}
            strokeDashoffset={sweep.length}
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
                  x={at.x.toFixed(1)}
                  y={at.y.toFixed(1)}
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
            <path d={piece.outline} stroke={surface} strokeWidth={5} />
            <path d={piece.outline} strokeWidth={2} className="stroke-foreground" />
          </g>
        ))}
      </g>
    </svg>
  );
}

const SPOT = { radius: 5, thick: 4 } as const;
const AROUND = 2 * Math.PI * SPOT.radius;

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
        <rect width={8} height={8} rx={2} fill={piece ? shades.full : "none"} />
      </svg>
    );
  }
  const turn = half ? 0.5 : 1;
  const long = piece ? Math.max((piece.to - piece.from) * turn * AROUND, 1.6) : 0;
  const start = piece ? piece.from * turn * 360 - (half ? 180 : 90) : 0;
  const hoop = { r: SPOT.radius, fill: "none", strokeWidth: SPOT.thick } as const;
  return (
    <svg viewBox="-7 -7 14 14" aria-hidden="true" className="size-3.5 shrink-0">
      {piece ? (
        <>
          <circle {...hoop} className="stroke-border" />
          <circle
            {...hoop}
            stroke={shades.full}
            strokeDasharray={`${long.toFixed(2)} ${(AROUND - long).toFixed(2)}`}
            transform={`rotate(${start.toFixed(1)})`}
          />
        </>
      ) : null}
    </svg>
  );
}
