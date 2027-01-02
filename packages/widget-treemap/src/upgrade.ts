/**
 * A treemap made before (ADR 0442): it keeps what it said and how it looked, and nothing is added to
 * it. Whoever has it finds the same rectangles with the same colors, and turns on the rest when they
 * want.
 */
import { choice } from "@mixto/widgets-kit/choices";
import { ITEMS_BEFORE, LABELS_BEFORE, type TreemapOptions } from "./options";

type Options = Readonly<Record<string, unknown>>;

export function fromVersion1({ labels, maxItems, ...form }: Options): Options {
  const said = choice(LABELS_BEFORE, labels, "value");
  const before: Partial<TreemapOptions> = {
    figures: said === "name" ? [] : [{ says: said }],
    titles: [],
    maxParts: typeof maxItems === "number" ? maxItems : ITEMS_BEFORE,
    gather: false,
    says: "none",
    strength: "full",
    paint: "many",
    showTotal: false,
    facts: [],
  };
  return { ...form, ...before };
}
