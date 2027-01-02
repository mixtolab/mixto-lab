/**
 * What the figures of a widget are compared with (ADR 0264 and 0431), and which sets of its model they
 * look at (ADR 0430): what its panel reads and writes. It is the same for a dataset and for a model; only
 * where the period comes from is different.
 */
import {
  type GroupEntry,
  groupField,
  type LookBack,
  PERIOD_LEVELS,
  type SHIFT_UNITS,
} from "@mixto/core";
import { isDate } from "./column-use";
import { isRecord, toCurrentVersion } from "./document";
import { parameterVariable, periodParameters } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorWidgetType,
} from "./model";
import { comparisonVariable, settledSets, withSetsPeriod } from "./sets-period";
import { boundOf, widgetIn } from "./widget-options";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

export type ShiftUnit = (typeof SHIFT_UNITS)[number];

/** The comparisons that are chosen by hand. `variable`: what a control of the page says. */
export type Against =
  | { readonly kind: "previous_period" | "previous_year" }
  | { readonly kind: "shift"; readonly amount: number; readonly unit: ShiftUnit }
  | { readonly kind: "variable"; readonly name: string };

const BY_HAND: readonly string[] = ["previous_period", "previous_year", "shift", "variable"];

/** What a shift starts with: the same days of the week, a year before. */
export const STARTING_SHIFT = { kind: "shift", amount: 52, unit: "week" } as const;
/** The furthest a shift goes (the page contract). */
export const MAX_SHIFT = 1000;

/** The other period something says. `other`: one that is only chosen in the code. */
function byHand(said: unknown): Against | "other" | null {
  if (said === undefined) return null;
  const against = record(record(said).against);
  return BY_HAND.includes(String(against.kind)) ? (against as unknown as Against) : "other";
}

/** What it is compared with. */
export const againstOf = (widget: Dict | null): Against | "other" | null =>
  byHand(boundOf(widget).compare);

/** Whether it stops at the same point while the period has not ended (ADR 0312). */
export const stopsAtSamePoint = (widget: Dict | null): boolean =>
  record(boundOf(widget).compare).until === "same_point";

/** The date of a model, the one its periods are made with. */
const dateOf = (model: EditorModel): EditorModelField | undefined =>
  model.fields.find((field) => field.levelRequired);

/** What the comparison of a widget lacks to be offered, or to say anything. */
export type Missing =
  /** Figures, or a parameter of its dataset that says a period. */
  | "period"
  /** The model has no date. */
  | "date"
  /** Nothing of the page says yet which period is looked at: it compares as soon as something does. */
  | "filter";

/** The parameter of a dataset whose period moves, if there is a figure and a period to compare. */
export function comparedPeriod(
  type: EditorWidgetType,
  widget: Dict | null,
  dataset: EditorDataset | null,
): string | null {
  if (type.data?.compare !== true || dataset === null) return null;
  const { shape, compare } = record(widget?.data);
  if (record(shape).measures === undefined) return null;
  const periods = periodParameters(dataset);
  const chosen = periods.find((period) => period.name === record(compare).rangeParam);
  return (chosen ?? periods[0])?.name ?? null;
}

/** What a widget over a model lacks to be compared; `null`, nothing. */
export function missingInModel(widget: Dict | null, model: EditorModel): "date" | "filter" | null {
  const date = dateOf(model);
  if (date === undefined) return "date";
  const filtered = list(record(widget?.modelData).filters).some(
    (filter) => record(filter).field === date.name,
  );
  return filtered ? null : "filter";
}

/** The document with what that widget asks changed by `change`, over a copy in today's version. */
function asking(
  document: DocumentObject,
  id: string,
  change: (bound: Dict, page: Dict) => void,
): DocumentObject {
  const next: DocumentObject = structuredClone(document);
  const widget = widgetIn(next, id);
  if (widget === null) return next;
  // A model is asked for this from today's version on.
  if (isRecord(widget.modelData)) toCurrentVersion(next);
  change(boundOf(widget), next);
  return next;
}

/** An order by what changed is an order by the figure as soon as nothing changes. */
function withoutParts(bound: Dict): void {
  if (!Array.isArray(bound.sort)) return;
  bound.sort = bound.sort.map((one) => {
    const { part: _part, ...rest } = record(one);
    return rest;
  });
}

/**
 * Compares with that, or stops comparing. Of a dataset with several periods, `period` says which one; and
 * one without a value takes that of the page.
 */
export function setComparison(
  document: DocumentObject,
  id: string,
  dataset: EditorDataset | null,
  against: Against | null,
  period?: string,
): DocumentObject {
  return asking(document, id, (bound, page) => {
    if (against === null) {
      delete bound.compare;
      withoutParts(bound);
      return;
    }
    delete bound.before;
    const { rangeParam: _rangeParam, ...before } = record(bound.compare);
    const periods = dataset === null ? [] : periodParameters(dataset);
    bound.compare = {
      ...before,
      against,
      ...(periods.length > 1 && period !== undefined ? { rangeParam: period } : {}),
    };
    const parameter = periods.find((one) => one.name === period);
    const params = record(bound.params);
    if (parameter && params[parameter.name] === undefined && !parameter.hasDefault) {
      const variables = record(page.variables);
      params[parameter.name] = { kind: "variable", name: parameterVariable(variables, parameter) };
      bound.params = params;
      page.variables = variables;
    }
  });
}

/** Stops at the same point of the other period, or takes it whole. */
export function setSamePoint(document: DocumentObject, id: string, on: boolean): DocumentObject {
  return asking(document, id, (bound, page) => {
    const { until: _until, ...rest } = record(bound.compare);
    bound.compare = on ? { ...rest, until: "same_point" } : rest;
    // The first versions of a page only compared with the whole period.
    if (on) toCurrentVersion(page);
  });
}

/**
 * What a widget of the page is compared with when nobody has said it: what a control of the page says; without one, what
 * the last widget that compares does, so that the page speaks of one other period; and the first of
 * all, the year before, which has the same seasons.
 */
function pageAgainst(document: DocumentObject, id: string): Against {
  const control = comparisonVariable(document);
  if (control !== undefined) return { kind: "variable", name: control };
  const others = list(document.widgets).map(record);
  const known = others.flatMap((widget) => {
    const against = widget.id === id ? null : againstOf(widget);
    return against === null || against === "other" ? [] : [against];
  });
  return known.at(-1) ?? { kind: "previous_year" };
}

/** Starts comparing a widget as the page already does, up to the same point of the other period. */
export function turnComparisonOn(
  document: DocumentObject,
  id: string,
  dataset: EditorDataset | null,
  period?: string,
): DocumentObject {
  const against = pageAgainst(document, id);
  return setSamePoint(setComparison(document, id, dataset, against, period), id, true);
}

/**
 * A widget that has just been born, compared if its type starts that way (ADR 0424) and its data has
 * a period to do it with. Over a dataset, the date it goes by has to be that of the period: with
 * another one the rows of the two periods cannot be paired, and the chart would come out failed.
 */
export function startCompared(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  source: { readonly dataset: EditorDataset } | { readonly model: EditorModel },
): DocumentObject {
  const widget = widgetIn(document, id);
  if (type.startsCompared !== true || type.data?.compare !== true || widget === null) {
    return document;
  }
  if ("model" in source) {
    if (missingInModel(widget, source.model) === "date") return document;
    if (list(record(widget.modelData).measures).length === 0) return document;
    return turnComparisonOn(document, id, null);
  }
  const { dataset } = source;
  const period = comparedPeriod(type, widget, dataset);
  if (period === null) return document;
  const column = periodParameters(dataset).find(({ name }) => name === period)?.column;
  const grouped = list(record(record(widget.data).shape).groupBy) as readonly GroupEntry[];
  const dates = grouped
    .map(groupField)
    .filter((name) => dataset.columns.some((one) => one.name === name && isDate(one)));
  if (dates.some((name) => name !== column)) return document;
  return turnComparisonOn(document, id, dataset, period);
}

// ── What came before ───────────────────────────────────────────────────────────────────

export type { LookBack };
export const LOOK_BACK_UNITS = PERIOD_LEVELS;

/** How far back it looks before the period chosen (ADR 0457); `null`, only at that period. */
export function lookBackOf(widget: Dict | null): LookBack | null {
  const { amount, unit } = record(record(widget?.modelData).before);
  if (typeof amount !== "number") return null;
  const level = PERIOD_LEVELS.find((one) => one === unit);
  return level === undefined ? { amount } : { amount, unit: level };
}

/** Looks that far back, or only at the period chosen. It does not go together with another period. */
export function setLookBack(
  document: DocumentObject,
  id: string,
  before: LookBack | null,
): DocumentObject {
  return asking(document, id, (bound) => {
    if (before === null) {
      delete bound.before;
      return;
    }
    bound.before = before;
    if (bound.compare === undefined) return;
    delete bound.compare;
    withoutParts(bound);
  });
}

// ── The sets ───────────────────────────────────────────────────────────────────────────

/** Which set a widget looks at: one of its model, or the one a control of the page says. */
export type Within = { readonly kind: "value" | "variable"; readonly name: string };

/** The one it looks at. `other`: several at once, which is only written in the code. */
export function withinOf(widget: Dict | null): Within | "other" | null {
  const sets = list(record(widget?.modelData).sets);
  if (sets.length === 0) return null;
  const [only, ...rest] = sets.map(record);
  if (only === undefined || rest.length > 0) return "other";
  return only.kind === "variable"
    ? { kind: "variable", name: String(only.name) }
    : { kind: "value", name: String(only.value) };
}

/** What a set is written as in the question of a widget. */
export const setReference = ({ kind, name }: Within): Dict =>
  kind === "variable" ? { kind, name } : { kind, value: name };

/** What it asks with its sets settled: in the other period the rest of the page shows, if it says none. */
export function settleSets(
  document: DocumentObject,
  id: string,
  model: EditorModel | null,
): DocumentObject {
  const asked = widgetIn(document, id)?.modelData;
  if (!isRecord(asked)) return document;
  const settled = settledSets(document, id, asked, model ?? undefined);
  return settled === asked
    ? document
    : asking(document, id, (_bound, page) => {
        const widget = widgetIn(page, id);
        if (widget !== null) widget.modelData = settled;
      });
}

/** Looks only at that set, or at everything. */
export function setWithin(
  document: DocumentObject,
  id: string,
  within: Within | null,
  model: EditorModel | null,
): DocumentObject {
  const next = asking(document, id, (bound) => {
    if (within === null) delete bound.sets;
    else bound.sets = [setReference(within)];
  });
  return settleSets(next, id, model);
}

/** The control that says in which days its sets are looked at (ADR 0467); `null`, in those it shows. */
export function setsDuringOf(widget: Dict | null): string | null {
  const { during } = record(record(widget?.modelData).setsPeriod);
  return during === undefined ? null : String(record(during).name);
}

/** Looks at its sets in the days that control says, or in those it shows. */
export const setSetsDuring = (
  document: DocumentObject,
  id: string,
  control: string | null,
): DocumentObject =>
  sayingSets(document, id, ({ during: _before, ...rest }) => ({
    ...(control === null ? {} : { during: { kind: "variable", name: control } }),
    ...rest,
  }));

/** In which other period its sets are looked at (ADR 0467); `null`, in the one it is compared with. */
export function setsAgainstOf(widget: Dict | null): Against | "other" | null {
  const { setsPeriod } = record(widget?.modelData);
  return record(setsPeriod).against === undefined ? null : byHand(setsPeriod);
}

/** The document with what that widget says of its sets changed. */
const sayingSets = (
  document: DocumentObject,
  id: string,
  change: (said: Dict) => Dict,
): DocumentObject =>
  asking(document, id, (bound, page) => {
    const widget = widgetIn(page, id);
    if (widget !== null) widget.modelData = withSetsPeriod(bound, change(record(bound.setsPeriod)));
  });

/** Whether its sets stop at the same point of that other period while this one has not ended. */
export const setsStopAtSamePoint = (widget: Dict | null): boolean =>
  record(record(widget?.modelData).setsPeriod).until === "same_point";

/** Looks at its sets in that other period, or in the one it is compared with. */
export function setSetsAgainst(
  document: DocumentObject,
  id: string,
  against: Against | null,
): DocumentObject {
  return sayingSets(document, id, ({ against: before, until, ...rest }) => {
    if (against === null) return rest;
    // The first time it stops where this one goes; after that, as it was left.
    const stops = before === undefined || until === "same_point";
    return { ...rest, against, ...(stops ? { until: "same_point" } : {}) };
  });
}

/** Stops at the same point of the other period of its sets, or takes it whole. */
export function setSetsSamePoint(
  document: DocumentObject,
  id: string,
  on: boolean,
): DocumentObject {
  return sayingSets(document, id, ({ until: _until, ...rest }) =>
    on ? { ...rest, until: "same_point" } : rest,
  );
}
