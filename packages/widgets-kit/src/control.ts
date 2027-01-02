/**
 * What controls share (task 17 of F2, ADR 0195): which variable a control shows, when two values
 * are the same, the options that come from its data and the value it writes on choosing one. It is
 * only logic, without React: `control.test.ts` and each control test it.
 *
 * A control does not receive the page: it reads the variable named by the interaction of its
 * `change` event (`set_variable` without `from`) and emits that event with the chosen value. Which
 * variable is written, and which others are cleared on the same click (the cascade), is said by the
 * document (ADR 0195, point 3).
 */
import type { ChartPick } from "@mixto/charts";
import type { PageVariableType, PageVariableValue } from "@mixto/core";
import type {
  EventDeclaration,
  WidgetColumn,
  WidgetInteractions,
  WidgetResult,
  WidgetVariable,
} from "@mixto/widgets";
import { slotIndex } from "./numbers";

/** The event every control emits on changing its value. */
export const CHANGE_EVENT = "change";

/**
 * How many options a control reads from its data. Those past this are not offered and the control
 * says so (`truncated`): the shape of its data already brings its own row cap, and this is that of
 * what a person can go through in a list, with search.
 */
export const CONTROL_OPTIONS_MAX = 500;

/** The variable a control shows: the first one its event writes that the page has. */
export function boundVariable(
  interactions: WidgetInteractions | undefined,
  event: string = CHANGE_EVENT,
): WidgetVariable | null {
  for (const name of interactions?.events[event]?.writes ?? []) {
    const variable = interactions?.variables[name];
    if (variable) return variable;
  }
  return null;
}

/** Whether a variable type is one of those the control knows how to write. */
export const writesType = (variable: WidgetVariable | null, types: readonly PageVariableType[]) =>
  variable !== null && types.includes(variable.type);

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether two variable values are the same. It compares by content and without looking at key
 * order: a value arriving through the address and one written in the document are distinct objects.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    );
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

/** The value of an option: what is written into the variable on choosing it. */
export type OptionValue = string | number;

export interface ControlOption {
  readonly value: OptionValue;
  readonly label: string;
}

const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/** A cell as a number: decimals travel as text (ADR 0164). */
function numberOf(cell: unknown): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell === "string" && NUMBER_TEXT.test(cell)) return Number(cell);
  return null;
}

/** A cell as the text of an option: that of a `choice` variable measures from 1 to 200. */
function textOf(cell: unknown, max: number): string | null {
  const text =
    typeof cell === "string"
      ? cell
      : typeof cell === "number" || typeof cell === "boolean"
        ? String(cell)
        : null;
  return text !== null && text.length > 0 && text.length <= max ? text : null;
}

/**
 * The value a data cell gives the control's variable; `null` if it does not serve for its type
 * (that row is not offered).
 */
export function optionValue(variable: WidgetVariable, cell: unknown): OptionValue | null {
  switch (variable.type) {
    case "choice":
      return textOf(cell, 200);
    case "text":
      return textOf(cell, 1000);
    case "number":
      return numberOf(cell);
    case "list":
      return variable.itemType === "number" ? numberOf(cell) : textOf(cell, 200);
    default:
      return null;
  }
}

export interface ControlChoices {
  readonly options: readonly ControlOption[];
  /** There were more options than `CONTROL_OPTIONS_MAX`, or the data came cut. */
  readonly truncated: boolean;
}

type WriteOf = (column: WidgetColumn | undefined) => (value: unknown) => string;

/**
 * The options of a control. A field variable brings its own in the document, and a choice one may too; the
 * others come from the control's data: the value, from the `value` slot, and what is read, from the `label` slot if
 * it has one (if not, the same value written with the format function). A repeated option is
 * offered once, and the «rest» row is not offered: it is not a value.
 */
export function controlChoices(
  variable: WidgetVariable,
  result: WidgetResult | null | undefined,
  write: WriteOf,
): ControlChoices {
  if (variable.type === "field" || (variable.type === "choice" && variable.choices.length > 0)) {
    return {
      options: variable.choices.map((c) => ({ value: c.field, label: c.label })),
      truncated: false,
    };
  }
  if (!result) return { options: [], truncated: false };
  const valueAt = slotIndex(result, "value");
  if (valueAt < 0) return { options: [], truncated: false };
  const labelAt = slotIndex(result, "label");
  const writeLabel = write(result.columns[labelAt < 0 ? valueAt : labelAt]);
  const options: ControlOption[] = [];
  const seen = new Set<OptionValue>();
  let truncated = result.truncated;
  for (const [i, row] of result.rows.entries()) {
    if (i === result.restRow) continue;
    const value = optionValue(variable, row[valueAt]);
    if (value === null || seen.has(value)) continue;
    if (options.length === CONTROL_OPTIONS_MAX) {
      truncated = true;
      break;
    }
    seen.add(value);
    options.push({ value, label: writeLabel(row[labelAt < 0 ? valueAt : labelAt]) });
  }
  return { options, truncated };
}

/** What is chosen today, as a list: the elements of a list, or the loose value. */
export function chosenValues(variable: WidgetVariable): readonly unknown[] {
  const value = variable.value;
  if (value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The value left on choosing an option. In a list, choosing what is already chosen removes it, and
 * an empty list is left with nothing chosen (`null`: the filter is not applied). In the others, the
 * chosen option; `null` is «all».
 */
export function pickValue(variable: WidgetVariable, picked: OptionValue | null): PageVariableValue {
  if (variable.type !== "list") return picked;
  if (picked === null) return null;
  const chosen = chosenValues(variable).filter(
    (item): item is OptionValue => typeof item === "string" || typeof item === "number",
  );
  const next = chosen.includes(picked)
    ? chosen.filter((item) => item !== picked)
    : [...chosen, picked];
  return next.length === 0 ? null : next;
}

/** A text without case or accents, to search as a person would. */
const folded = (text: string, locale: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase(locale);

/** The options whose text contains what is searched, without looking at case or accents. */
export function searchOptions(
  options: readonly ControlOption[],
  query: string,
  locale: string,
): readonly ControlOption[] {
  const wanted = folded(query.trim(), locale);
  if (wanted === "") return options;
  return options.filter((option) => folded(option.label, locale).includes(wanted));
}

// ── Selection from an indicator ───────────────────────────────────────────────────

/** The event of a widget chosen with a tap: it brings the point and the name of what was chosen. */
export const SELECT_EVENT = "select";

/** What a widget needs so that a part of it can be chosen. */
export interface PointSelection {
  /**
   * Emits the event with the point's row and, as value, the name of what was chosen. Without
   * `value` only the row goes: it is what a chart emits when a whole category was chosen, without
   * series (ADR 0205).
   */
  readonly pick: (row: number, value?: string) => void;
  /**
   * Whether what was chosen is what the page shows today: some field variable the event writes is
   * worth that name. That way the person sees which of the indicators the rest of the page is
   * looking at.
   */
  readonly isChosen: (value: string) => boolean;
}

/**
 * How a part of a widget is chosen, or `null` if the document gives no interactions to that event:
 * then there is nothing to tap and the widget is drawn as always, without a button.
 */
export function pointSelection(
  interactions: WidgetInteractions | undefined,
  event: string = SELECT_EVENT,
): PointSelection | null {
  const use = interactions?.events[event];
  if (!interactions || !use) return null;
  const fields = use.writes
    .map((name) => interactions.variables[name])
    .filter((variable): variable is WidgetVariable => variable?.type === "field");
  return {
    pick: (row, value) => interactions.emit(event, value === undefined ? { row } : { row, value }),
    isChosen: (value) => fields.some((variable) => variable.value === value),
  };
}

/**
 * The click on a point of a chart, emitted as `select` (ADR 0205): a point goes with its row and,
 * as value, the name of the field its series draws (`fieldOf`); a whole category (`series: null`)
 * goes only with its row. Without selection there is nobody to listen: `undefined`, and the chart
 * listens to no clicks.
 */
export function chartPicks(
  selection: PointSelection | null,
  fieldOf: (series: number) => string | undefined,
): ((pick: ChartPick) => void) | undefined {
  if (!selection) return undefined;
  return ({ row, series }) => selection.pick(row, series === null ? undefined : fieldOf(series));
}

/** What a widget needs so that one of its rows can be touched. */
export interface RowSelection {
  readonly pick: (row: number) => void;
  /** Whether that row is the one the page shows today. */
  readonly isChosen: (row: readonly unknown[]) => boolean;
}

/**
 * How a row of a result is chosen, or `null` if the document gives no interactions to that event. A
 * row is the chosen one when some variable the event writes from a field of the point is worth what
 * the row says in that field (ADR 0311).
 */
export function rowSelection(
  interactions: WidgetInteractions | undefined,
  result: WidgetResult,
  event: string = SELECT_EVENT,
): RowSelection | null {
  const use = interactions?.events[event];
  if (!interactions || !use) return null;
  const read = Object.entries(use.fields ?? {}).flatMap(([name, field]) => {
    const variable = interactions.variables[name];
    const at = result.columns.findIndex((column) => column.name === field);
    return variable && at >= 0 ? [{ variable, at }] : [];
  });
  return {
    pick: (row) => interactions.emit(event, { row }),
    isChosen: (row) =>
      read.some(
        ({ variable, at }) =>
          row[at] !== null && row[at] !== undefined && chosenValues(variable).includes(row[at]),
      ),
  };
}

/**
 * The button of a part that is chosen. It is its name, and its touch area covers the whole part
 * (the box that contains it carries `relative`): that way the figure is touched, but the screen
 * reader reads a single button with the name, and `aria-pressed` says whether it is the chosen one.
 * The chosen one is marked with the underline in the theme's primary color, not only with the text
 * color.
 */
export const PICK_TARGET =
  "m-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-[''] aria-pressed:text-foreground aria-pressed:underline aria-pressed:decoration-primary aria-pressed:underline-offset-(--spacing)";
/** The same where the whole place of the chosen one is filled (`PICKED_PLACE`): no underline besides. */
export const PICK_PLACE =
  "m-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-[''] aria-pressed:text-foreground";
export const PICKED_PLACE =
  "has-[[aria-pressed=false]]:hover:bg-accent has-[[aria-pressed=true]]:bg-primary/10";

/**
 * The declaration of the `select` event in a type (`versions[n].events`): it brings the point and,
 * as value, the name of what was chosen, which a field variable writes (the metric picker of another
 * widget). The indicators share it since their version 2.
 */
export const SELECT_EVENT_DECLARATION: EventDeclaration = {
  label: { es: "Al tocar", en: "On tap" },
  point: true,
  value: ["field"],
};
