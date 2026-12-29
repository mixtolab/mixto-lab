/**
 * `visibleWhen` with what is known today (ADR 0166). It is resolved on the server: what is not seen
 * does not travel to the browser or get data asked for.
 *
 * - Group: there are no groups of people to ask about yet (F3), so nobody is in any and the
 *   condition is not met. It is closed on purpose: showing it would open an access.
 * - Variables: against the value the page is being seen with, which comes from the web address, the
 *   preference or the default value (ADR 0178). It decides what is drawn; it is not a permission:
 *   whoever sees the page can choose the value of any variable.
 */
import {
  defaultVariableValue,
  type Page,
  type PageVariableValues,
  type PageWidget,
} from "@mixto/core";

type Condition = NonNullable<PageWidget["visibleWhen"]>[number];

/** The default value of each page variable. */
export function defaultValues(variables: Page["variables"]): PageVariableValues {
  return Object.fromEntries(
    Object.entries(variables).map(([name, v]) => [name, defaultVariableValue(v)]),
  );
}

const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

function holds(condition: Condition, values: Readonly<Record<string, unknown>>): boolean {
  if (condition.kind === "group") return false;
  const value = Object.hasOwn(values, condition.name) ? values[condition.name] : null;
  if (!("values" in condition)) {
    return condition.kind === "variable_set" ? !isEmpty(value) : isEmpty(value);
  }
  const chosen: readonly unknown[] = Array.isArray(value) ? value : [value];
  const matches = chosen.some((item) => condition.values.some((v) => v === item));
  return condition.kind === "variable_in" ? matches : !matches;
}

/**
 * The widgets that are seen: those that meet all their conditions and whose containers, all the way
 * up, are also seen. A cycle of containers (which the document rejects) is not seen.
 */
export function visibleWidgets(
  widgets: readonly PageWidget[],
  values: Readonly<Record<string, unknown>>,
): Set<string> {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  const own = (w: PageWidget) => (w.visibleWhen ?? []).every((c) => holds(c, values));
  const out = new Set<string>();
  for (const widget of widgets) {
    const seen = new Set<string>();
    let current: PageWidget | undefined = widget;
    while (current && own(current) && !seen.has(current.id)) {
      seen.add(current.id);
      const parent: string | undefined = current.layout.parent?.widget;
      if (parent === undefined) {
        out.add(widget.id);
        break;
      }
      current = byId.get(parent);
    }
  }
  return out;
}
