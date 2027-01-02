/**
 * A scatter made before (ADR 0413): it keeps what it said and nothing is added to it. Whoever has it
 * finds the same points, the same lines and the same names, and turns on the rest when they want it.
 */
import type { ScatterOptions } from "./options";

type Options = Readonly<Record<string, unknown>>;

/** What it had when nobody chose: version 2 starts from more of each. */
const MAX_POINTS_BEFORE = 500;
const MAX_GROUPS_BEFORE = 6;

export function fromVersion1({ showLegend, ...options }: Options): Options {
  const isWhole = options.xLine === "none" && options.yLine === "none";
  const quiet: Partial<ScatterOptions> = {
    normal: isWhole ? "none" : "corners",
    star: "none",
    labels: "none",
    facts: [],
    list: "none",
    showSearch: false,
    tint: "always",
    groups: showLegend === false ? "none" : "row",
    groupOrder: "given",
    far: "stretch",
    showUsual: false,
    showPlace: false,
    maxPoints: MAX_POINTS_BEFORE,
    maxGroups: MAX_GROUPS_BEFORE,
  };
  return { ...quiet, ...options };
}
