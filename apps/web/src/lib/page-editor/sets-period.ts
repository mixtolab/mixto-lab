/**
 * In which other period the sets of a widget are looked at (ADR 0467). One that is compared looks at them
 * in the period it is compared with. One that is not, or that is with another period than the rest of the
 * page, would show other stores than the widget next to it with the same choice: it says it apart.
 */
import { isRecord } from "./document";
import type { DocumentObject, EditorModel } from "./model";
import { boundOf } from "./widget-options";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The period something is compared with, or the control that says it; `null` if with none. */
export function periodAgainst(compare: unknown): Dict | null {
  const against = record(record(compare).against);
  return against.kind === undefined || against.kind === "measure" ? null : against;
}

/** Whether some of its figures are only of who is in a set: by what it says, or by its measures. */
export function looksAtSets(modelData: unknown, model: EditorModel | undefined): boolean {
  const { sets, measures } = record(modelData);
  if (list(sets).length > 0) return true;
  const asked = list(measures);
  return (model?.fields ?? []).some((one) => one.within === true && asked.includes(one.name));
}

/** The variable of the control of the page that says what it is compared with, if it has one. */
export const comparisonVariable = (document: DocumentObject): string | undefined =>
  Object.entries(record(document.variables)).find(
    ([, variable]) => record(variable).type === "comparison",
  )?.[0];

/** How each of the other widgets that are compared with a period does it, in their order. */
export const comparisonsOf = (document: DocumentObject, id: unknown): readonly Dict[] =>
  list(document.widgets).flatMap((one) => {
    const widget = record(one);
    const compare = record(boundOf(widget).compare);
    return widget.id === id || periodAgainst(compare) === null ? [] : [compare];
  });

const same = (a: Dict, b: Dict) =>
  ["kind", "name", "amount", "unit"].every((key) => a[key] === b[key]);

/**
 * What a widget asks after what it says of sets changed. One that has just begun to look at them does it
 * in the other period the page speaks of: what its control says or, without one, what the last one
 * compared does. One that already says it keeps it, unless it is what it is compared with; and nothing is
 * left said in one that no longer looks at any.
 */
export function settledSets(
  document: DocumentObject,
  id: unknown,
  modelData: Dict,
  model: EditorModel | undefined,
): Dict {
  const { setsPeriod, ...rest } = modelData;
  const own = periodAgainst(modelData.compare);
  if (!looksAtSets(modelData, model)) return setsPeriod === undefined ? modelData : rest;
  if (setsPeriod !== undefined) {
    const said = periodAgainst(setsPeriod);
    const repeats = own !== null && said !== null && same(own, said);
    return repeats && record(setsPeriod).until === record(modelData.compare).until
      ? rest
      : modelData;
  }
  const others = comparisonsOf(document, id);
  const variable = comparisonVariable(document);
  const ofPage =
    variable === undefined
      ? periodAgainst(others.at(-1))
      : ({ kind: "variable", name: variable } satisfies Dict);
  // Without a control, what it is compared with by itself is as much of the page as the rest.
  if (ofPage === null || (own !== null && (variable === undefined || same(own, ofPage)))) {
    return modelData;
  }
  // It ends where the others end: one day more or less, and it would be of other stores.
  const like = others.filter((one) => same(record(one.against), ofPage)).at(-1);
  const stops = like === undefined || like.until === "same_point";
  return {
    ...modelData,
    setsPeriod: { against: ofPage, ...(stops ? { until: "same_point" } : {}) },
  };
}
