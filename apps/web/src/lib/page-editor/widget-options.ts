/** A widget of the document and what its options are worth: what the page says or its factory value. */
import { isRecord } from "./document";
import type { DocumentObject, EditorPanel } from "./model";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The widget with that id, as the document has it. */
export function widgetIn(document: DocumentObject | null, id: string): Dict | null {
  const found = list(document?.widgets).find((one) => isRecord(one) && one.id === id);
  return isRecord(found) ? found : null;
}

export const optionOf = (widget: Dict | null, option: string): unknown =>
  record(widget?.options)[option];

/** What an option is worth: what the page says or, if it does not say it, its factory value. */
export function worthOf(
  widget: Dict | null,
  panel: EditorPanel | null | undefined,
  option: string,
): unknown {
  const given = optionOf(widget, option);
  if (given !== undefined) return given;
  const placed = [
    ...(panel?.sections.flatMap(({ options }) => options) ?? []),
    ...(panel?.compare ?? []),
  ];
  const control = placed.find((one) => one.option === option)?.control;
  return control === undefined || !("fallback" in control) ? undefined : control.fallback;
}
