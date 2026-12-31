/**
 * What the gallery proposes for a widget type over some data before anything is touched (ADR 0374):
 * it is what its form starts with, so what is seen among the others is what the form draws.
 */
import {
  type CompareChoice,
  GALLERY_COMPARISONS,
  initialPicks,
  missingSlots,
  periodParameters,
  trendColumns,
  type WidgetChoice,
} from "./insert-widget";
import type { EditorDataset, EditorModel, EditorWidgetType } from "./model";
import { hasMeasure, initialModelChoice, missingModelSlots } from "./model-widget";

/** What a period is compared with until the person says otherwise. */
export const PROPOSED_COMPARISON: CompareChoice["against"] = GALLERY_COMPARISONS[0];

/** Where the data comes from: a dataset or a model. */
export type ProposedSource = { readonly dataset: EditorDataset } | { readonly model: EditorModel };

/**
 * `null` when the type cannot be drawn over that source without asking the person for a column: it
 * reads no data, it is a control or content, or the source does not say which column serves (ADR 0326).
 */
export function proposedChoice(
  type: EditorWidgetType,
  source: ProposedSource,
  typeName: string,
): WidgetChoice | null {
  const { data } = type;
  // A control is chosen for what it filters, not for how it looks, and content such as a text for
  // its words: drawn here it would show none of their data.
  if (data === null || type.category === "controls" || type.category === "content") return null;
  const base = { title: "", typeName };
  if ("model" in source) {
    if (!data.model) return null;
    const model = initialModelChoice(type, source.model);
    if (!hasMeasure(model) || missingModelSlots(type, model).length > 0) return null;
    return { ...base, dataset: null, fields: {}, model };
  }
  const { dataset } = source;
  const fields = initialPicks(type, dataset);
  const rangeParam = data.compare ? periodParameters(dataset)[0]?.name : undefined;
  const choice: WidgetChoice = {
    ...base,
    dataset,
    fields,
    compare: rangeParam === undefined ? undefined : { against: PROPOSED_COMPARISON, rangeParam },
    trend: data.trend ? trendColumns(dataset)[0]?.name : undefined,
  };
  // Without a single field it would read nothing: there would be nothing of theirs to see.
  const reads = Object.values(fields).some((list) => list.length > 0);
  return reads && missingSlots(type, choice).length === 0 ? choice : null;
}
