/** The colors of a figure and of its zones, and how each zone is said beside a figure. */
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { ACCENT_STROKE, type Accent } from "@mixto/widgets-kit/choices";
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";
import type { BulletOptions } from "./options";
import type { State, Zone } from "./zones";

export interface Hue {
  readonly fill: string;
  readonly stroke: string;
}

/** The color of a figure: that of what is wrong while it is out of its range, if that was asked. */
export const hueOf = (chosen: Pick<BulletOptions, "accent" | "redOut">, off: boolean): Hue =>
  off && chosen.redOut
    ? { fill: "fill-danger", stroke: "stroke-danger" }
    : { fill: ACCENT_FILL[chosen.accent], stroke: ACCENT_STROKE[chosen.accent] };

type Alarm = Pick<BulletOptions, "redOut">;

/** What is out of its range is red or, if whoever builds the page does not want it, only ink. */
export const alarmOf = ({ redOut }: Alarm): string => (redOut ? "fill-danger" : "fill-foreground");
export const alarmTone = ({ redOut }: Alarm): FigureTone => (redOut ? "down" : "plain");
export const alarmText = ({ redOut }: Alarm): string =>
  redOut ? "fill-trend-down" : "fill-foreground";

/** What goes from the edge of the range to a figure out of it: stronger, the worse its zone. */
export const outFill = (state: State, chosen: Alarm): string =>
  `${alarmOf(chosen)} ${state === "bad" ? "opacity-44" : "opacity-24"}`;

/** The background of a zone, by which ones are painted; `null`, none. */
export function zoneFill(zone: Zone, chosen: BulletOptions): string | null {
  const { tint, accent } = chosen;
  if (zone.is === "good") return tint === "none" ? null : `${ACCENT_FILL[accent]} opacity-12`;
  if (tint !== "all") return null;
  return `${alarmOf(chosen)} ${zone.is === "bad" ? "opacity-14" : "opacity-6"}`;
}

/** The lines between zones: the edge of what is good is told apart from the others. */
export const EDGE_LINE = "stroke-foreground/50 stroke-(length:--mx-border-thin)";
export const EDGE_DASH = "5 4";
export const LIMIT_LINE = "stroke-border-strong stroke-(length:--mx-border-thin)";
export const LIMIT_DASH = "2 4";
export const GOAL_LINE = "stroke-foreground/70 stroke-(length:--mx-stroke-spark)";
export const RING = "stroke-card stroke-(length:--mx-border-thick)";
export const TEXT = "numeric text-caption";

const GOOD_TAG: Readonly<Record<Accent, string>> = {
  chart1: "bg-chart-1/15",
  chart2: "bg-chart-2/15",
  chart3: "bg-chart-3/15",
  chart4: "bg-chart-4/15",
  chart5: "bg-chart-5/15",
  chart6: "bg-chart-6/15",
};

export function ZoneTag({ zone, chosen }: { zone: Zone; chosen: BulletOptions }) {
  const [strong, soft] = chosen.redOut
    ? ["bg-danger text-danger-foreground", "bg-danger/10 text-danger"]
    : ["bg-foreground text-card", "bg-muted text-foreground"];
  const look =
    zone.is === "good"
      ? `${GOOD_TAG[chosen.accent]} text-foreground`
      : zone.is === "bad"
        ? strong
        : soft;
  return (
    <span
      data-zone={zone.is}
      className={`max-w-full self-center truncate rounded-pill px-2 py-0.5 text-caption font-emphasis ${look}`}
    >
      {zone.name}
    </span>
  );
}

/** A name as long as it fits, and nothing if not even its start does. */
export function cut(name: string, width: number, widthOf: (text: string) => number): string {
  if (widthOf(name) <= width) return name;
  const letters = [...name];
  while (letters.length > 2) {
    letters.pop();
    const short = `${letters.join("").trimEnd()}…`;
    if (widthOf(short) <= width) return short;
  }
  return "";
}
