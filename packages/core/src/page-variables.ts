/**
 * The values of a page's variables (ADR 0178). A value has the shape of the `default` of its
 * variable in the v1 document (ADR 0151): a date range is `{ kind: "fixed", from, to }` or
 * `{ kind: "relative", preset, days, previous }`, and «nothing chosen» is `null`.
 *
 * The value arrives from outside (the web address, the saved preference, the data request) and does
 * not go through `validatePage`. Here it is checked with the same schema and the same rules as the
 * default value: there is no second list of what is valid.
 */
import { pageComparisonRuleNames } from "./comparison-rule";
import {
  checkVariable,
  isStorableText,
  type Page,
  type PageProblem,
  type PageVariable,
  type PageWidget,
  pageVariableSchema,
} from "./page-document";

export type PageVariableValue = PageVariable["default"];
export type PageVariableValues = Readonly<Record<string, PageVariableValue>>;

export type ParsedVariableValue =
  | { readonly ok: true; readonly value: PageVariableValue }
  | { readonly ok: false };

const INVALID: ParsedVariableValue = { ok: false };

/** No text of the value can be one the database does not store (U+0000, a lone surrogate). */
function storable(value: PageVariableValue): boolean {
  if (typeof value === "string") return isStorableText(value);
  if (Array.isArray(value)) return value.every((v) => typeof v !== "string" || isStorableText(v));
  if (value !== null && typeof value === "object") {
    return Object.values(value).every((v) => typeof v !== "string" || isStorableText(v));
  }
  return true;
}

/**
 * `raw` as the value of the `declared` variable, or `{ ok: false }` if it does not fit: another
 * type, out of range, a date that does not exist, a reversed range, a field that is not a
 * candidate, or a comparison by a rule that the page does not name (`pageRules`, from
 * `pageComparisonRuleNames`: what arrives from outside does not add rules or their calendars, ADR
 * 0162). The value that comes out has its keys always in the same order (that of the schema), so
 * two equal values are written the same wherever they come from.
 */
export function parseVariableValue(
  declared: PageVariable,
  raw: unknown,
  pageRules: ReadonlySet<string>,
): ParsedVariableValue {
  const parsed = parseShape(declared, raw);
  if (!parsed.ok || declared.type !== "comparison") return parsed;
  const value = parsed.value;
  const isRule = value !== null && typeof value === "object" && "kind" in value;
  return isRule && value.kind === "rule" && !pageRules.has(value.name) ? INVALID : parsed;
}

/** `raw` against the variable's type, without looking at the rest of the page. */
function parseShape(declared: PageVariable, raw: unknown): ParsedVariableValue {
  const parsed = pageVariableSchema.safeParse({ ...declared, default: raw });
  if (!parsed.success) return INVALID;
  const problems: PageProblem[] = [];
  checkVariable("value", parsed.data, problems);
  const value = parsed.data.default;
  return problems.length === 0 && storable(value) ? { ok: true, value } : INVALID;
}

/** The default value of a variable, written like any other value. */
export function defaultVariableValue(declared: PageVariable): PageVariableValue {
  // Without looking at the rules: the one a default value names is the page's by definition.
  const parsed = parseShape(declared, declared.default);
  return parsed.ok ? parsed.value : declared.default;
}

/**
 * The values of all the page's variables: from `given`, those that fit their type; for what is
 * missing or does not fit, its default value. Names that the page does not declare are ignored, and
 * if `given` is not an object, all stay at their default value.
 */
export function variableValuesFrom(
  page: Pick<Page, "variables" | "widgets">,
  given: unknown,
): PageVariableValues {
  const rules = new Set(pageComparisonRuleNames(page));
  const record: Record<string, unknown> =
    given !== null && typeof given === "object" && !Array.isArray(given) ? { ...given } : {};
  return Object.fromEntries(
    Object.entries(page.variables).map(([name, variable]) => {
      if (Object.hasOwn(record, name)) {
        const parsed = parseVariableValue(variable, record[name], rules);
        if (parsed.ok) return [name, parsed.value];
      }
      return [name, defaultVariableValue(variable)];
    }),
  );
}

/**
 * The variables a widget's data depends on: those its binding names (`data` or `modelData`), in a
 * parameter, a filter, a slot, the order or the comparison, also in its additional shapes. Changing
 * another variable does not change what the server delivers to it. In `data`, an object with
 * `kind: "variable"` is always a reference: a fixed value is a text, a number, a boolean, `null` or
 * a list of them. So a new place that accepts a variable is included without touching this
 * function. `visibleWhen` is not here: it decides whether the widget is seen, not its data.
 */
export function widgetDataVariables(widget: PageWidget): readonly string[] {
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if ("kind" in node && node.kind === "variable" && "name" in node) {
      if (typeof node.name === "string") names.add(node.name);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(widget.data);
  visit(widget.modelData);
  return [...names].sort();
}
