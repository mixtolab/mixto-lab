/** A widget of the document and what its options are worth: what the page says or its factory value. */
import { isRecord } from "./document";
import type { DocumentObject, EditorPanel, EditorWidgetType } from "./model";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The widget with that id, as the document has it. */
export function widgetIn(document: DocumentObject | null, id: string): Dict | null {
  const found = list(document?.widgets).find((one) => isRecord(one) && one.id === id);
  return isRecord(found) ? found : null;
}

/** What the widget asks, of a model or of a dataset: the object itself, to read it or to change it. */
export const boundOf = (widget: Dict | null): Dict =>
  isRecord(widget?.modelData) ? widget.modelData : record(widget?.data);

export const optionOf = (widget: Dict | null, option: string): unknown =>
  record(widget?.options)[option];

/**
 * What an option is worth: what the page says or, if it does not say it, its factory value. With a
 * `*`, what each one of a list is worth (`goals.*.kind`).
 */
export function worthOf(
  widget: Dict | null,
  panel: EditorPanel | null | undefined,
  option: string,
): unknown {
  const [name = "", each, key = ""] = option.split(".");
  const placed = [
    ...(panel?.sections.flatMap(({ options }) => options) ?? []),
    ...(panel?.compare ?? []),
    ...(panel?.series.flatMap(({ options }) => options) ?? []),
  ];
  const control = placed.find((one) => one.option === name)?.control;
  const factory = control === undefined || !("fallback" in control) ? undefined : control.fallback;
  const worth = optionOf(widget, name) ?? factory;
  if (each === undefined) return worth;
  const own = control?.kind === "items" ? control.fields[key]?.fallback : undefined;
  return list(worth).map((one) => record(one)[key] ?? own);
}

/** Whether it is compared with another period. */
export const isCompared = (widget: Dict | null): boolean => boundOf(widget).compare !== undefined;

/**
 * Whether the widget brings that additional shape, or its panel can ask for it. The question to a
 * model has no additional shapes: one made from it only has the wholes its type declares, which are
 * asked for without anybody writing them (ADR 0463).
 */
export function canBring(
  widget: Dict | null,
  { panel, data }: Pick<EditorWidgetType, "panel" | "data">,
  shape: string,
): boolean {
  if (isRecord(widget?.modelData)) return data?.wholes?.includes(shape) === true;
  if (!isRecord(widget?.data)) return false;
  return (
    Object.hasOwn(record(widget.data.extra), shape) ||
    (panel?.asks ?? []).some(({ extra }) => extra === shape)
  );
}
