/**
 * A donut made before (ADR 0405): it keeps what it said and how it looked, and nothing is added to
 * it. Whoever has it finds the same parts with the same colors, and turns on the rest when they want.
 */
import { choice, flag } from "@mixto/widgets-kit/choices";
import type { ColumnChoice } from "@mixto/widgets-kit/parts/options";
import { type DonutOptions, LEGEND_VALUES, SHAPES_BEFORE, SLICES_BEFORE } from "./options";

type Options = Readonly<Record<string, unknown>>;

const column = (says: ColumnChoice["says"]): ColumnChoice => ({ says, name: "" });
const BESIDE = {
  both: [column("value"), column("share")],
  value: [column("value")],
  share: [column("share")],
  none: [],
} as const satisfies Record<(typeof LEGEND_VALUES)[number], readonly ColumnChoice[]>;

export function fromVersion1({
  shape,
  showTotal,
  totalLabel,
  showLegend,
  legendValues,
  maxSlices,
  ...form
}: Options): Options {
  const said = choice(LEGEND_VALUES, legendValues, "both");
  const before: Partial<DonutOptions> = {
    shape: choice(SHAPES_BEFORE, shape, "donut") === "pie" ? "pie" : "donut",
    // A pie never said its total: there was nowhere to write it.
    showTotal: shape !== "pie" && flag(showTotal, true),
    totalLabel: typeof totalLabel === "string" ? totalLabel.trim() : "",
    showList: flag(showLegend, true),
    columns: BESIDE[said],
    maxParts: typeof maxSlices === "number" ? maxSlices : SLICES_BEFORE,
    says: "none",
    strength: "full",
    paint: "many",
    mark: "dot",
    facts: [],
  };
  return { ...form, ...before };
}
