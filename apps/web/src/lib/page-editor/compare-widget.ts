/**
 * What the figures of a widget are compared with (ADR 0264 and 0411), and which sets of its model they
 * look at (ADR 0410): what its panel reads and writes. It is the same for a dataset and for a model; only
 * where the period comes from is different.
 */
import type { SHIFT_UNITS } from "@mixto/core";
import { isRecord, toCurrentVersion } from "./document";
import { parameterVariable, periodParameters } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorWidgetType,
} from "./model";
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

/** What it is compared with. `other`: with something that is only chosen in the code. */
export function againstOf(widget: Dict | null): Against | "other" | null {
  const { compare } = boundOf(widget);
  if (compare === undefined) return null;
  const against = record(record(compare).against);
  return BY_HAND.includes(String(against.kind)) ? (against as unknown as Against) : "other";
}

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
  return asking(document, id, (bound) => {
    const { until: _until, ...rest } = record(bound.compare);
    bound.compare = on ? { ...rest, until: "same_point" } : rest;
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

/** Looks only at that set, or at everything. */
export function setWithin(
  document: DocumentObject,
  id: string,
  within: Within | null,
): DocumentObject {
  return asking(document, id, (bound) => {
    if (within === null) delete bound.sets;
    else bound.sets = [setReference(within)];
  });
}
