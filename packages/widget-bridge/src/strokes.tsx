/** What is drawn of the way, lying or standing: its stretches, its lines and its figures. */
import { coordinate } from "@mixto/widgets-kit/outline";
import { letterClass } from "@mixto/widgets-kit/parts/room";
import type { ReactNode } from "react";

const THIN = "stroke-(length:--mx-border-thin)";
/** What is said of a stretch (`STRONGER`, how much wider than the letter that measures it). */
export const FIGURE = `${letterClass("caption")} font-emphasis`;
export const END_FIGURE = letterClass("small");

const LINES = {
  /** From one stretch to the next. */
  link: `stroke-muted-foreground ${THIN}`,
  start: `stroke-muted-foreground ${THIN}`,
  zero: `stroke-border-strong ${THIN}`,
} as const;

export const Rule = ({ d, of }: { d: string; of: keyof typeof LINES }) => (
  <path data-rule={of} d={d} fill="none" className={LINES[of]} />
);

/** In each piece of the line it comes from: its dashes go on from one row to the next. */
const DASH = 3;
export const StartRule = ({ d, long }: { d: string; long: number }) => (
  <path
    data-rule="start"
    d={d}
    pathLength={2 * Math.max(1, Math.round(long / (2 * DASH)))}
    strokeDasharray="1 1"
    fill="none"
    className={LINES.start}
  />
);
/** Where it gets to, in the color of what it all came to. */
export const EndRule = ({ d, color }: { d: string; color: string }) => (
  <path
    data-rule="end"
    d={d}
    fill="none"
    stroke={color}
    className="stroke-(length:--mx-stroke-line)"
  />
);

/** What is between both ends: as pale as what is behind everything has to be. */
const BAND = 0.09;
export const Band = ({ d, color }: { d: string; color: string }) =>
  d === "" ? null : <path data-band="" d={d} fill={color} fillOpacity={BAND} />;

/** The point of an end: empty where it starts, full where it gets to. */
export const Point = ({
  x,
  y,
  color,
  surface,
}: {
  x: number;
  y: number;
  /** `null`, it is where it starts. */
  color: string | null;
  surface: string;
}) => (
  <circle
    cx={coordinate(x)}
    cy={coordinate(y)}
    r={4}
    fill={color ?? surface}
    stroke={color ?? undefined}
    className={`stroke-(length:--mx-stroke-line) ${color === null ? "stroke-muted-foreground" : ""}`}
  />
);

/** What is behind a figure does not touch its letters: a line, or what is between both ends. */
const PAPER = "fill-foreground stroke-card stroke-(length:--mx-border-thick) [paint-order:stroke]";

/** A figure where it was placed; `fill`, that of what is read over its stretch. */
export const Said = ({
  x,
  y,
  fill,
  letter = FIGURE,
  children,
}: {
  x: number;
  y: number;
  fill?: string | undefined;
  letter?: string;
  children: ReactNode;
}) => (
  <text
    x={coordinate(x)}
    y={coordinate(y)}
    dominantBaseline="central"
    fill={fill}
    // Two figures in one keep what goes between them.
    className={`${letter} whitespace-pre ${fill === undefined ? PAPER : ""}`}
  >
    {children}
  </text>
);
