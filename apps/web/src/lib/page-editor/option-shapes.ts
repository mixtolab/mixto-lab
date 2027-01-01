/**
 * The additional shapes an option of the panel brings (ADR 0396). Whoever turns on the average of
 * each row asks for a figure the widget cannot work out from its cells: here it is asked for, with
 * the same rows and the same calculation, gathered by fewer dimensions. Which option asks for what
 * comes from the type (`panel.asks`), and the document says it as if it had been written by hand.
 */
import { conditionHolds } from "@mixto/widgets/panel";
import { isRecord } from "./document";
import type { DocumentObject, EditorAsk, EditorWidgetType } from "./model";
import { widgetIn, worthOf } from "./widget-options";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether some text inside is that name: what is calculated from a field says it that way. */
const mentions = (value: unknown, name: string): boolean =>
  Array.isArray(value)
    ? value.some((one) => mentions(one, name))
    : isRecord(value)
      ? Object.values(value).some((one) => mentions(one, name))
      : value === name;

/** The column of a group, which may come with the level its dates are cut by. */
const grouped = (entry: unknown): unknown => (isRecord(entry) ? entry.field : entry);

/** The calculations that are about the other rows of the result: with fewer rows they are another. */
const OF_THE_ROWS: ReadonlySet<unknown> = new Set(["share", "cumulative"]);

/** What a shape needs to give those fields; `null`, if with other groups it would be something else. */
function figuresFor(shape: Dict, fields: readonly unknown[], dropped: readonly string[]) {
  const measures = list(shape.measures).map(record);
  const calculated = list(shape.calculated).map(record);
  const last = Math.max(...fields.map((name) => calculated.findIndex((one) => one.name === name)));
  // A calculated field may use those that go before it.
  const used = calculated.slice(0, last + 1);
  if (used.some((one) => OF_THE_ROWS.has(one.op) || dropped.some((name) => mentions(one, name)))) {
    return null;
  }
  const needed = measures.filter(
    ({ name }) =>
      fields.includes(name) || used.some((one) => typeof name === "string" && mentions(one, name)),
  );
  return {
    ...(needed.length > 0 ? { measures: needed } : {}),
    ...(used.length > 0 ? { calculated: used } : {}),
  };
}

/** The shape an option asks for, or `null` if it does not ask for it or there is nothing to ask. */
function shapeFor(widget: Dict, type: EditorWidgetType, ask: EditorAsk): Dict | null {
  const data = record(widget.data);
  const [shape, main] = [record(data.shape), record(data.slots)];
  const worth = (option: string) => worthOf(widget, type.panel, option);
  if (!ask.when.every((condition) => conditionHolds(condition, worth))) return null;
  const groups = list(shape.groupBy);
  const slots = Object.fromEntries(ask.slots.map((slot) => [slot, list(main[slot])]));
  const shown = Object.values(slots).flat();
  if (Object.values(slots).some((fields) => fields.length === 0)) return null;
  const groupBy = groups.filter((entry) => shown.includes(grouped(entry)));
  // Without groups the rows come as they are, and nobody has said how to gather them.
  if (groupBy.length === groups.length) return null;
  const figures = shown.filter((field) => !groupBy.some((entry) => grouped(entry) === field));
  const aggs = figures.map(
    (name) =>
      list(shape.measures)
        .map(record)
        .find((one) => one.name === name)?.agg,
  );
  if (figures.length === 0 || aggs.every((agg) => ask.unless.some((one) => one === agg))) {
    return null;
  }
  const dropped = groups
    .map(grouped)
    .filter((name): name is string => typeof name === "string" && !shown.includes(name));
  const needs = figuresFor(shape, figures, dropped);
  if (needs === null) return null;
  return {
    shape: {
      ...(shape.filters === undefined ? {} : { filters: shape.filters }),
      ...(groupBy.length > 0 ? { groupBy } : {}),
      ...needs,
    },
    slots,
  };
}

/** Every shape the panel of that type asks for with the widget as it is, by its name. */
function asked(widget: Dict | null, type: EditorWidgetType): ReadonlyMap<string, Dict | null> {
  const asks = isRecord(widget?.data) ? (type.panel?.asks ?? []) : [];
  return new Map(asks.map((ask) => [ask.extra, widget && shapeFor(widget, type, ask)]));
}

/** A widget with what its options need. One that somebody wrote by hand, as it is. */
function asking(widget: Dict, type: EditorWidgetType, before: Dict | null): Dict {
  const [was, is] = [asked(before, type), asked(widget, type)];
  if (is.size === 0) return widget;
  const { extra: now, ...data } = record(widget.data);
  const given = record(record(before?.data).extra);
  const extra = { ...record(now) };
  for (const [name, shape] of is) {
    // A shape that is not the one that was asked for then was written by somebody, and stays.
    if (given[name] !== undefined && !same(given[name], was.get(name))) continue;
    if (shape === null) delete extra[name];
    else extra[name] = shape;
  }
  if (same(extra, record(now))) return widget;
  return { ...widget, data: Object.keys(extra).length > 0 ? { ...data, extra } : data };
}

/**
 * The document `next` with what the options of its widgets need. It goes over every change of the
 * editor, wherever it is made from: a field that is changed over the page, and not in the panel of
 * the widget, also changes what its averages are about. Only what changed since `before` is looked at.
 * One of an earlier version stays as it is until the panel converts it: its options are not the ones
 * that ask, and its version does not take what they bring.
 */
export function withAsked(
  before: DocumentObject | null,
  next: DocumentObject,
  types: readonly EditorWidgetType[],
): DocumentObject {
  const widgets = list(next.widgets);
  const settled = widgets.map((widget) => {
    if (!isRecord(widget)) return widget;
    const type = types.find((one) => one.type === widget.type);
    if (!type?.panel?.asks?.length || widget.typeVersion !== type.version) return widget;
    const was = widgetIn(before, String(widget.id));
    return was !== null && same(was, widget) ? widget : asking(widget, type, was);
  });
  return settled.every((widget, at) => widget === widgets[at])
    ? next
    : { ...next, widgets: settled };
}
