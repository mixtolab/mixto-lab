/**
 * In which periods the sets of a widget are looked at (ADR 0467). Without saying it, in its days and in
 * the period it is compared with. One that is not compared, that is with another period than the rest of
 * the page, or that shows other days, would be of other stores than the widget next to it with the same
 * choice: it says it apart.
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

/** The control whose days a widget over a model shows: the one that filters its common date. */
export function daysFollowed(modelData: unknown, model: EditorModel | undefined): string | null {
  const date = model?.fields.find((field) => field.levelRequired)?.name;
  for (const filter of list(record(modelData).filters)) {
    const { kind, name } = record(record(filter).value);
    if (record(filter).field === date && kind === "variable") return String(name);
  }
  return null;
}

/** The control that says which days the page speaks of: what its other figures of that model follow. */
function daysOfPage(
  document: DocumentObject,
  id: unknown,
  modelData: Dict,
  model: EditorModel | undefined,
): string | null {
  const others = list(document.widgets).flatMap((one) => {
    const widget = record(one);
    const asked = record(widget.modelData);
    return widget.id === id || asked.model !== modelData.model
      ? []
      : (daysFollowed(asked, model) ?? []);
  });
  const ranges = Object.entries(record(document.variables)).flatMap(([name, variable]) =>
    record(variable).type === "date_range" ? [name] : [],
  );
  return others.at(-1) ?? ranges[0] ?? null;
}

/** What a widget asks with those periods said for its sets; with none, nothing is said. */
export function withSetsPeriod(modelData: Dict, said: Dict): Dict {
  const { setsPeriod: _before, ...rest } = modelData;
  return Object.keys(said).length === 0 ? rest : { ...rest, setsPeriod: said };
}

/** The same once a control says its days, or stops: its sets are still of the days above (ADR 0467). */
export function settledDays(before: Dict, next: Dict, model: EditorModel | undefined): Dict {
  const was = daysFollowed(before, model);
  const now = daysFollowed(next, model);
  const { during, ...rest } = record(next.setsPeriod);
  if (now !== null && record(during).name === now) return withSetsPeriod(next, rest);
  if (now !== null || was === null || during !== undefined) return next;
  return looksAtSets(next, model)
    ? withSetsPeriod(next, { during: { kind: "variable", name: was }, ...rest })
    : next;
}

/**
 * What a widget asks after what it says of sets changed. One that has just begun to look at them does it
 * in the periods the page speaks of: the days its control says, if it shows others, and the other period
 * of its comparison or, without a control, of the last one compared. One that already says them keeps
 * them, unless they are its own; and nothing is left said in one that no longer looks at any.
 */
export function settledSets(
  document: DocumentObject,
  id: unknown,
  modelData: Dict,
  model: EditorModel | undefined,
): Dict {
  const { setsPeriod } = modelData;
  const own = periodAgainst(modelData.compare);
  if (!looksAtSets(modelData, model)) {
    return setsPeriod === undefined ? modelData : withSetsPeriod(modelData, {});
  }
  const followed = daysFollowed(modelData, model);
  if (setsPeriod !== undefined) {
    const { during, against, until, ...rest } = record(setsPeriod);
    const said = periodAgainst(setsPeriod);
    const repeats =
      own !== null && said !== null && same(own, said) && until === record(modelData.compare).until;
    const itsDays = during !== undefined && record(during).name === followed;
    if (!repeats && !itsDays) return modelData;
    return withSetsPeriod(modelData, {
      ...rest,
      ...(during === undefined || itsDays ? {} : { during }),
      ...(against === undefined || repeats ? {} : { against }),
      ...(until === undefined || repeats ? {} : { until }),
    });
  }
  const days = followed === null ? daysOfPage(document, id, modelData, model) : null;
  const said = {
    ...(days === null ? {} : { during: { kind: "variable", name: days } }),
    ...otherOfPage(document, id, own),
  };
  return Object.keys(said).length === 0 ? modelData : withSetsPeriod(modelData, said);
}

/** The other period the page speaks of, if it is not the one a widget is compared with. */
function otherOfPage(document: DocumentObject, id: unknown, own: Dict | null): Dict {
  const others = comparisonsOf(document, id);
  const variable = comparisonVariable(document);
  const ofPage =
    variable === undefined
      ? periodAgainst(others.at(-1))
      : ({ kind: "variable", name: variable } satisfies Dict);
  // Without a control, what it is compared with by itself is as much of the page as the rest.
  if (ofPage === null || (own !== null && (variable === undefined || same(own, ofPage)))) return {};
  // It ends where the others end: one day more or less, and it would be of other stores.
  const like = others.filter((one) => same(record(one.against), ofPage)).at(-1);
  const stops = like === undefined || like.until === "same_point";
  return { against: ofPage, ...(stops ? { until: "same_point" } : {}) };
}
