/**
 * What is written over a piece whose color changes under it, the outline of what is pointed at and what
 * went away.
 */
import { type ChartTheme, contrastRatio } from "@mixto/core";
import { coordinate } from "../outline";
import type { FigureTone } from "../plot-columns";
import { inkOver } from "./paint";
import { letterClass } from "./room";

/** A word or a figure and where it goes, in pixels; `y` is the middle of its line. */
export interface Words {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly letter: "name" | "figure" | "small";
  readonly tone: FigureTone;
}

const LETTERS = {
  name: letterClass("row"),
  figure: letterClass("small"),
  small: letterClass("caption"),
} as const satisfies Record<Words["letter"], string>;

export interface Inks {
  /** Over a surface or a soft color, by what the figure says. */
  readonly soft: (tone: FigureTone) => string;
  /** Over the strong one. */
  readonly strong: string;
}

/** What a figure needs to be read over what is under it. */
const READS = 4.5;

/** The inks over a soft color and over the strong one: a tone only where it is read. */
export function inksOver(theme: ChartTheme, soft: string, full: string): Inks {
  const over = inkOver(theme);
  const plain = over(soft);
  const toned = (color: string) => ((contrastRatio(color, soft) ?? 0) >= READS ? color : plain);
  const tones: Readonly<Record<FigureTone, string>> = {
    up: toned(theme.trend.up),
    down: toned(theme.trend.down),
    quiet: plain,
    plain,
  };
  return { soft: (tone) => tones[tone], strong: over(full) };
}

function Line({ words, x, fill }: { words: Words; x: number; fill: string }) {
  return (
    <text
      x={coordinate(x + words.x)}
      y={coordinate(words.y)}
      dominantBaseline="central"
      fill={fill}
      className={LETTERS[words.letter]}
    >
      {words.text}
    </text>
  );
}

/**
 * The same words twice, each one only over what it is read on: where the strong color starts in the
 * middle of a figure, the figure changes its ink and not its place.
 */
export function Ink({
  id,
  words,
  x,
  strong,
  rest,
  inks,
}: {
  id: string;
  words: readonly Words[];
  x: number;
  /** What is strong of what they are written over, and what is not. */
  strong: string;
  rest: string;
  inks: Inks;
}) {
  if (words.length === 0) return null;
  const parted = strong !== "" && rest !== "";
  const lines = (fill: (one: Words) => string) =>
    words.map((one) => (
      <Line key={`${one.x} ${one.y} ${one.text}`} words={one} x={x} fill={fill(one)} />
    ));
  return (
    <>
      {parted ? (
        <>
          <clipPath id={`${id}-rest`}>
            <path d={rest} />
          </clipPath>
          <clipPath id={`${id}-strong`}>
            <path d={strong} />
          </clipPath>
        </>
      ) : null}
      {rest === "" ? null : (
        <g clipPath={parted ? `url(#${id}-rest)` : undefined}>
          {lines(({ tone }) => inks.soft(tone))}
        </g>
      )}
      {strong === "" ? null : (
        <g aria-hidden={parted || undefined} clipPath={parted ? `url(#${id}-strong)` : undefined}>
          {lines(() => inks.strong)}
        </g>
      )}
    </>
  );
}

export const Outline = ({ d, surface }: { d: string; surface: string }) => (
  <g data-outline="" fill="none" strokeLinejoin="round" className="pointer-events-none">
    <path d={d} stroke={surface} className="stroke-(length:--spacing)" />
    <path d={d} className="stroke-foreground stroke-(length:--mx-stroke-line)" />
  </g>
);

const DASHES = "3 2.5";
/** What was there before and is not now: an empty stretch. */
export const Lost = ({ d }: { d: string }) =>
  d === "" ? null : (
    <path
      data-stretch="lost"
      d={d}
      fill="none"
      strokeDasharray={DASHES}
      className="stroke-muted-foreground stroke-(length:--mx-border-thin)"
    />
  );
