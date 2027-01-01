/**
 * A heat map made before (ADR 0396): it keeps what it said and nothing is added to it. Whoever has
 * it finds the same cells with the same color, and turns on the rest when they want it.
 */
import { DEFAULT_OPTIONS, type HeatmapOptions } from "./options";

type Options = Readonly<Record<string, unknown>>;

export function fromVersion1({ showValues, ...options }: Options): Options {
  const quiet: Partial<HeatmapOptions> = {
    paint: "more",
    mark: "none",
    showSummary: false,
    sums: "none",
    figures: showValues === true ? DEFAULT_OPTIONS.figures : "none",
  };
  return { ...quiet, ...options };
}
