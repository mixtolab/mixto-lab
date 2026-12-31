/**
 * The rules of a specification that no option says alone (ADR 0210 and 0346): one layer per column,
 * annotations that name a layer that exists and stacks of a single kind. Saving a page and drawing
 * it ask the same function, so what one refuses the other does too.
 */
import type { WidgetRuleProblem } from "@mixto/widgets";
import { option as optionAt } from "@mixto/widgets-kit/choices";
import type { DeclarativeOptions, Layer } from "./options";

/** The slot of the columns the layers draw. */
export const VALUES_SLOT = "values";

/**
 * All that fails: the count of layers, the annotations and the stacks, with their paths from the
 * options. `columns` is how many the values slot has.
 */
export function ruleProblems(
  chosen: DeclarativeOptions,
  raw: unknown,
  columns: number,
): WidgetRuleProblem[] {
  const out: WidgetRuleProblem[] = [];
  const layers = chosen.layers.length;
  if (layers !== columns) {
    out.push({ reason: "layers_mismatch", path: ["layers"], params: { layers, columns } });
  }
  // It is read from what the specification brings, not from `readMarks`: that reading skips what it
  // does not understand and would shift the places.
  const notes = optionAt(raw, "annotations");
  if (Array.isArray(notes)) {
    for (const [index, note] of notes.entries()) {
      const series = optionAt(note, "series") ?? 0;
      if (typeof series === "number" && series >= layers) {
        out.push({
          reason: "unknown_series",
          path: ["annotations", index, "series"],
          params: { series, layers },
        });
      }
    }
  }
  const piles = new Map<string, Layer["kind"]>();
  for (const [index, layer] of chosen.layers.entries()) {
    if (layer.stack === null) continue;
    const first = piles.get(layer.stack);
    if (first === undefined) piles.set(layer.stack, layer.kind);
    else if (first !== layer.kind) {
      out.push({
        reason: "mixed_stack",
        path: ["layers", index, "stack"],
        params: { stack: layer.stack },
      });
    }
  }
  return out;
}
