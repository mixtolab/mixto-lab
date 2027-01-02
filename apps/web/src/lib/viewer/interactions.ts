/**
 * What a widget event does on the page (ADR 0195). The widget only emits the event name and what
 * accompanies it; which variable is written, which is cleared and which page is opened is said by
 * the document, and resolved here. It does not navigate or save: it returns what has to be done.
 *
 * The browser uses it: it imports nothing at runtime (the `@mixto/core` barrel brings Zod). The
 * complete check of each value is done by the server on reading the address (ADR 0178); here only
 * what at a glance is not of the type is discarded, so as not to navigate to an address it is going
 * to reject.
 */
import type { PageVariableValue } from "@mixto/core";
import type {
  WidgetEventDetail,
  WidgetEventUse,
  WidgetResult,
  WidgetVariable,
} from "@mixto/widgets";
import type { ViewInteraction, ViewVariable } from "./model";
import { type PassValue, sameValue } from "./variables-url";

const DATE = /^\d{4}-\d{2}-\d{2}/;
const TEXT_MAX = 1000;
const CHOICE_MAX = 200;

const isChoice = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= CHOICE_MAX;
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isKinded = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value) && "kind" in value;

/** Whether a `choice` variable can take it: any, unless the page says what it offers. */
const isOffered = ({ choices }: ViewVariable, value: unknown): value is string =>
  isChoice(value) && (choices.length === 0 || choices.some((c) => c.field === value));

/** Whether a value a control chose has, at a glance, the shape of the variable's type. */
export function fitsVariable(variable: ViewVariable, value: PageVariableValue): boolean {
  if (value === null) return variable.type !== "field";
  switch (variable.type) {
    case "text":
      return typeof value === "string" && value.length <= TEXT_MAX;
    case "choice":
      return isOffered(variable, value);
    case "number":
      return isNumber(value);
    case "boolean":
      return typeof value === "boolean";
    case "granularity":
      return typeof value === "string";
    case "field":
      return variable.choices.some((c) => c.field === value);
    case "list":
      return (
        Array.isArray(value) &&
        value.every((item) => (variable.itemType === "number" ? isNumber(item) : isChoice(item)))
      );
    case "date":
    case "date_range":
    case "comparison":
      return isKinded(value);
  }
}

type Written = { readonly value: PageVariableValue } | null;

/**
 * The value a cell of the chosen point gives a variable; `null` if that cell does not serve for its
 * type (nothing is written). Choosing again what is already chosen removes it: in a list that item
 * comes out, and in the others the variable is left with nothing chosen. A field variable cannot be
 * left without a value, so there repeating changes nothing.
 */
export function valueFromCell(variable: ViewVariable, cell: unknown): Written {
  const current = variable.value;
  const toggled = (value: PageVariableValue): Written =>
    sameValue(current, value) ? { value: null } : { value };
  switch (variable.type) {
    case "choice":
      return isOffered(variable, cell) ? toggled(cell) : null;
    case "text":
      if (typeof cell === "string") return cell.length <= TEXT_MAX ? toggled(cell) : null;
      return isNumber(cell) || typeof cell === "boolean" ? toggled(String(cell)) : null;
    case "number":
      return isNumber(cell) ? toggled(cell) : null;
    case "boolean":
      return typeof cell === "boolean" ? toggled(cell) : null;
    case "date":
      return typeof cell === "string" && DATE.test(cell)
        ? toggled({ kind: "fixed", value: cell.slice(0, 10) })
        : null;
    case "field":
      return variable.choices.some((c) => c.field === cell) && typeof cell === "string"
        ? { value: cell }
        : null;
    case "list": {
      const item = variable.itemType === "number" ? isNumber(cell) : isChoice(cell);
      if (!item) return null;
      const list: readonly (string | number)[] = Array.isArray(current) ? current : [];
      const rest = list.filter((entry) => entry !== cell);
      if (rest.length < list.length) return { value: rest.length === 0 ? null : rest };
      return { value: [...list, cell as string | number] };
    }
    default:
      // A range, a comparison or a granularity do not come from a cell.
      return null;
  }
}

export interface EventOutcome {
  /** The values the person chose, by variable. */
  readonly changes: ReadonlyMap<string, PageVariableValue>;
  /** The variables that go back to the page's value: they also stop being remembered. */
  readonly reset: readonly string[];
  /** The page that is opened and with what; `null` if the event does not navigate. */
  readonly open: { readonly slug: string; readonly pass: ReadonlyMap<string, PassValue> } | null;
  /** The event wanted to open a page that is not in the workspace or is not published. */
  readonly missingTarget: boolean;
}

export interface EventInput {
  readonly interactions: readonly ViewInteraction[];
  readonly event: string;
  readonly detail: WidgetEventDetail;
  /** The main shape of the widget, to read the chosen point. */
  readonly result: WidgetResult | null;
  readonly variables: readonly ViewVariable[];
}

/** The cell of `field` in the chosen row; `undefined` if there is no row or no such column. */
function cellOf(result: WidgetResult | null, row: number | undefined, field: string): unknown {
  if (!result || row === undefined) return undefined;
  const column = result.columns.findIndex((c) => c.name === field);
  const cells = result.rows[row];
  return column < 0 || !cells ? undefined : (cells[column] ?? null);
}

/**
 * Resolves an event against the document's interactions, in their order: the one that comes after
 * rules over the same variable. A navigation passes the values as they are after the event.
 */
export function resolveEvent(input: EventInput): EventOutcome {
  const { detail, result } = input;
  const byName = new Map(input.variables.map((v) => [v.name, v]));
  const changes = new Map<string, PageVariableValue>();
  const reset = new Set<string>();
  const set = (name: string, value: PageVariableValue) => {
    reset.delete(name);
    changes.set(name, value);
  };
  let open: EventOutcome["open"] = null;
  let missingTarget = false;
  // What the event writes, also what stays as it was: it says whether something was really chosen.
  const written = new Map<string, PageVariableValue>();
  const write = (name: string, value: PageVariableValue) => {
    written.set(name, value);
    set(name, value);
  };
  const valueAfter = (name: string): PageVariableValue | undefined => {
    const variable = byName.get(name);
    if (!variable) return undefined;
    if (reset.has(name)) return variable.default;
    return changes.has(name) ? (changes.get(name) ?? null) : variable.value;
  };

  for (const action of input.interactions) {
    if (action.on !== input.event) continue;
    if (action.action === "set_variable") {
      const variable = byName.get(action.variable);
      if (!variable) continue;
      if (action.from === null) {
        if (detail.value !== undefined && fitsVariable(variable, detail.value)) {
          write(variable.name, detail.value);
        }
        continue;
      }
      const cell = cellOf(result, detail.row, action.from);
      const fromPoint = cell === undefined ? null : valueFromCell(variable, cell);
      if (fromPoint) write(variable.name, fromPoint.value);
    } else if (action.action === "clear_variables") {
      for (const name of action.variables) {
        if (!byName.has(name) || (detail.only && !detail.only.includes(name))) continue;
        changes.delete(name);
        reset.add(name);
      }
    } else if (action.slug === null) {
      missingTarget = true;
    } else {
      const pass = new Map<string, PassValue>();
      for (const [name, value] of Object.entries(action.pass)) {
        if (value.kind === "value") pass.set(name, value.value);
        else if (value.kind === "variable") {
          const current = valueAfter(value.name);
          if (current !== undefined) pass.set(name, current);
        } else {
          const cell = cellOf(result, detail.row, value.field);
          if (cell === null || ["string", "number", "boolean"].includes(typeof cell)) {
            pass.set(name, cell as string | number | boolean | null);
          }
        }
      }
      open = { slug: action.slug, pass };
    }
  }
  // Choosing again what is already chosen moves nothing, so what depends on it keeps its value
  // (ADR 0374). An event that opens a page passes the values as before.
  const unmoved =
    written.size > 0 &&
    [...written].every(([name, value]) => sameValue(byName.get(name)?.value ?? null, value));
  if (unmoved && !open) {
    for (const name of reset) if (!written.has(name)) reset.delete(name);
  }
  // What stays the same as it was is not a change: it does not navigate or get remembered.
  for (const [name, value] of changes) {
    const variable = byName.get(name);
    if (variable && sameValue(variable.value, value)) changes.delete(name);
  }
  return { changes, reset: [...reset].sort(), open, missingTarget };
}

/** What a widget sees of its events and of the variables they name (`WidgetInteractions`). */
export function widgetInteractionView(
  interactions: readonly ViewInteraction[],
  variables: readonly ViewVariable[],
): {
  events: Record<string, WidgetEventUse>;
  variables: Record<string, WidgetVariable>;
} {
  const events = new Map<string, { -readonly [K in keyof WidgetEventUse]: WidgetEventUse[K] }>();
  const named = new Set<string>();
  for (const action of interactions) {
    const use = events.get(action.on) ?? { writes: [], selects: [], clears: [], opens: false };
    events.set(action.on, use);
    if (action.action === "set_variable") {
      named.add(action.variable);
      if (action.from === null) use.writes = [...use.writes, action.variable];
      else {
        use.selects = [...use.selects, action.variable];
        use.fields = { ...use.fields, [action.variable]: action.from };
      }
    } else if (action.action === "clear_variables") {
      for (const name of action.variables) named.add(name);
      use.clears = [...use.clears, ...action.variables];
    } else {
      use.opens = true;
    }
  }
  const seen = variables
    .filter((v) => named.has(v.name))
    .map((v): [string, WidgetVariable] => [
      v.name,
      {
        name: v.name,
        label: v.label,
        type: v.type,
        itemType: v.itemType,
        value: v.value,
        isDefault: sameValue(v.value, v.default),
        choices: v.choices,
      },
    ]);
  return { events: Object.fromEntries(events), variables: Object.fromEntries(seen) };
}
