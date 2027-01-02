/**
 * Bars made before (ADR 0441): they keep what they said and how they looked, and nothing is added to
 * them. Whoever has them finds the same bars with the same colors, in their order, and turns on the
 * rest when they want.
 */
import { choice, flag } from "@mixto/widgets-kit/choices";
import { BEFORE, ORIENTATIONS_BEFORE, type PercentBarsOptions } from "./options";

type Options = Readonly<Record<string, unknown>>;

export function fromVersion1({
  orientation,
  showLegend,
  showLabels,
  maxCategories,
  maxSeries,
}: Options): Options {
  const named = flag(showLegend, true);
  const labelled = flag(showLabels, false);
  const before: Partial<PercentBarsOptions> = {
    orientation: choice(ORIENTATIONS_BEFORE, orientation, "horizontal"),
    showNames: named,
    shares: labelled ? "all" : "none",
    maxBars: typeof maxCategories === "number" ? maxCategories : BEFORE.categories,
    maxParts: typeof maxSeries === "number" ? maxSeries : BEFORE.series,
    barsOrder: "given",
    order: "given",
    paint: "many",
    strength: "full",
    others: "full",
    against: "none",
    says: "none",
    showWhole: false,
    showLine: false,
    showTotal: false,
    figures: [],
    facts: [],
    // Without series each bar was of a single part: now they are the parts of one bar, and its list
    // says what each of those bars was called.
    writes: named ? "name" : "none",
    columns: [{ says: "share", name: "" }],
  };
  return before;
}
