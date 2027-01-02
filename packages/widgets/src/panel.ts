/**
 * How a type lays out what is configured on screen (ADR 0329). The type says which options go
 * together and in which order; which control each one gets comes from its schema, so a type never
 * draws a control and the editor never names a type.
 */
import { type AGGREGATIONS, PAGE_NAME_PATTERN } from "@mixto/core";
import type { LocalizedText } from "./manifest";

/** A slot whose fields are configured one by one: each with its field and what is only its own. */
export interface PanelSeries {
  readonly slot: string;
  /** What one is called: «Line». */
  readonly name: LocalizedText;
  readonly add: LocalizedText;
  readonly remove: LocalizedText;
  /**
   * The options that are a list with one value per field, in the order of the slot; or with several
   * values of each one: everything that is set of a column of a table (ADR 0399).
   */
  readonly options: readonly string[];
  /** The slots whose fields go by place with those of this one: they leave with it. */
  readonly paired?: readonly string[] | undefined;
  /**
   * The options that name one by its place, from 0 (`annotations.*.series`). With several lists the
   * places go on from one to the next, in their order (ADR 0361).
   */
  readonly places?: readonly string[] | undefined;
}

export interface WidgetPanel {
  /** The lines of a chart, or its bars and its lines: one list, or several. */
  readonly series?: PanelSeries | readonly PanelSeries[] | undefined;
  /** The rest of the options, by what they are about. */
  readonly sections: readonly {
    readonly label: LocalizedText;
    readonly options: readonly string[];
  }[];
  /**
   * The options there is no control for yet: the panel says their names and takes the person to the
   * code. One the panel can draw does not go here.
   */
  readonly code?: readonly string[] | undefined;
  /**
   * The options that are a list with the settings of each field of a slot, in its order, and the
   * slot. A loose list of them would not say which field each one is of, so it may go in `code`.
   */
  readonly byField?: Readonly<Record<string, string>> | undefined;
  /** Options about what it is compared with: they go beside it, and only while it compares. */
  readonly compared?: readonly string[] | undefined;
  /** A shorter name than that of `optionLabels`, which also has to be understood in the code. */
  readonly labels?: Readonly<Record<string, LocalizedText>> | undefined;
  /** What the button that adds one to a list says. */
  readonly add?: Readonly<Record<string, LocalizedText>> | undefined;
  /**
   * An option that only does something with the slots filled in a way, by its path: what compares
   * several bars is not offered while there is a single one (ADR 0441).
   */
  readonly filled?: Readonly<Record<string, PanelFilled>> | undefined;
  /** An option that only does something while another one, beside it, has a value; or several do. */
  readonly when?: Readonly<Record<string, PanelCondition | readonly PanelCondition[]>> | undefined;
  /**
   * The colors that, left on their own, are the gray of what is compared against and not that of
   * their place: always (`null`), or while another option has a value.
   */
  readonly gray?: Readonly<Record<string, PanelCondition | null>> | undefined;
  /** What a text left empty says it is worth, if it is not something the type decides: «No title». */
  readonly empty?: Readonly<Record<string, LocalizedText>> | undefined;
  /**
   * The lists that say which ones there are of a few values, whatever their order: one yes or no for
   * each (ADR 0466). Any other list of loose values goes by place, beside the field each one is of.
   */
  readonly picks?: readonly string[] | undefined;
  /** The lists whose order is seen in the widget: each one can be moved up or down (ADR 0396). */
  readonly ordered?: readonly string[] | undefined;
  /** The texts that may have several lines: they are written in a box that keeps them (ADR 0380). */
  readonly multiline?: readonly string[] | undefined;
  /**
   * What only says something of a number, the whole option (`true`) or some of its values: it is not
   * offered for a column of names or of dates.
   */
  readonly ofNumbers?: Readonly<Record<string, true | readonly string[]>> | undefined;
  /**
   * The values of an option that draw an additional shape, by its name: they are offered only while
   * the widget brings it or the panel can ask for it. A line of each row without its dates would be
   * an empty cell. Of a yes or no, `true`: without the shape it is not offered.
   */
  readonly needs?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;
  /** The options whose value is one of the column of a slot: a point of the axis. */
  readonly slotValues?: Readonly<Record<string, string>> | undefined;
  /**
   * The additional shapes the panel asks for by itself, by their name: whoever turns on the average
   * of each row does not have to write where it comes from (ADR 0396).
   */
  readonly asks?: Readonly<Record<string, PanelAsk>> | undefined;
}

/**
 * The same figures as those of the main shape, gathered by fewer of its dimensions: each slot takes
 * what the main slot of the same name has, or that of `from`, and what no slot takes is not grouped
 * by. One that only admits measures takes only the figures of a slot that has both.
 */
export interface PanelAsk {
  /** It is asked for while it holds. */
  readonly when: PanelCondition | readonly PanelCondition[];
  /** The calculations with which the type works it out from what it already has. */
  readonly unless?: readonly (typeof AGGREGATIONS)[number][] | undefined;
  /** The main slot each of its slots takes from, when it is not called the same. */
  readonly from?: Readonly<Record<string, string>> | undefined;
}

const isOne = (series: PanelSeries | readonly PanelSeries[]): series is PanelSeries =>
  "slot" in series;

/** The lists of what is configured one by one, in their order. */
export const seriesLists = ({ series }: WidgetPanel): readonly PanelSeries[] =>
  series === undefined ? [] : isOne(series) ? [series] : series;

/** How many fields a slot has: at least `from` and at most `upTo`. */
export interface PanelFill {
  readonly slot: string;
  readonly from?: number | undefined;
  readonly upTo?: number | undefined;
}
/** Ways of filling the slots: any of them is enough, and of each one everything has to hold. */
export type PanelFilled = readonly (readonly PanelFill[])[];

/** Whether the slots are filled in one of those ways. */
export const isFilled = (ways: PanelFilled, fieldsIn: (slot: string) => number): boolean =>
  ways.some((fills) =>
    fills.every(({ slot, from = 0, upTo = Number.POSITIVE_INFINITY }) => {
      const count = fieldsIn(slot);
      return count >= from && count <= upTo;
    }),
  );

export interface PanelCondition {
  /** With a `*`, a value of each one of a list: it is enough that one of them has it. */
  readonly option: string;
  /** Its value, or any of several; `null`, a number left empty or a list without any. */
  readonly is: PanelConditionValue | readonly PanelConditionValue[];
  /** It holds with any other value: while a column to sort by has been chosen. */
  readonly not?: boolean | undefined;
  /** It also holds while the widget is compared with another period, whatever the option says. */
  readonly orCompared?: boolean | undefined;
  /** It also holds for a column of numbers, or for one that is not: a name has nothing to measure. */
  readonly orOf?: "numbers" | "names" | undefined;
  /** It also holds with the slots filled in one of these ways, whatever the option says. */
  readonly orFilled?: PanelFilled | undefined;
  /** Another one that is enough when this one does not hold. */
  readonly or?: Omit<PanelCondition, "or"> | undefined;
}
export type PanelConditionValue = string | boolean | null;

/** The values with which a condition holds. */
export const conditionValues = ({ is }: PanelCondition): readonly PanelConditionValue[] =>
  typeof is === "object" && is !== null ? is : [is];

/** What a condition is asked about, besides the options. */
export interface PanelAbout {
  /** The widget is compared with another period. */
  readonly compared?: boolean | undefined;
  /** What the column it is of holds, if it is of one. */
  readonly of?: "numbers" | "names" | undefined;
  /** How many fields each slot of the widget has. */
  readonly fieldsIn?: ((slot: string) => number) | undefined;
}

/** Whether a condition holds, by what each option is worth and what it is about. */
export const conditionHolds = (
  condition: PanelCondition,
  worth: (option: string) => unknown,
  about: PanelAbout = {},
): boolean =>
  (about.compared === true && condition.orCompared === true) ||
  (about.of !== undefined && condition.orOf === about.of) ||
  (about.fieldsIn !== undefined &&
    condition.orFilled !== undefined &&
    isFilled(condition.orFilled, about.fieldsIn)) ||
  conditionValues(condition).some((value) => {
    const given = worth(condition.option);
    if (!Array.isArray(given)) return value === given;
    return given.length === 0 ? value === null : given.includes(value);
  }) !== (condition.not ?? false) ||
  (condition.or !== undefined && conditionHolds(condition.or, worth, about));

/** A condition and the ones that are enough in its place. */
const eitherOf = (condition: PanelCondition): readonly PanelCondition[] =>
  condition.or === undefined ? [condition] : [condition, condition.or];

/** Everything an option asks of the others: all of it has to hold. */
export const conditionsOf = (
  declared: PanelCondition | readonly PanelCondition[] | undefined,
): readonly PanelCondition[] =>
  declared === undefined ? [] : "option" in declared ? [declared] : declared;

/** What a value of the options can be changed with. `required`: it has no value of its own. */
export type PanelValueControl =
  | { readonly kind: "boolean"; readonly required: boolean; readonly fallback: boolean }
  | {
      readonly kind: "choice";
      readonly required: boolean;
      readonly values: readonly string[];
      /** It may be left without choosing any, and that says something: a name without an icon. */
      readonly nullable: boolean;
      readonly fallback: string | null;
    }
  | {
      readonly kind: "number";
      readonly required: boolean;
      readonly integer: boolean;
      readonly minimum: number | null;
      /** It has to be more than this one, which is not itself among those that can be written. */
      readonly above?: number;
      readonly maximum: number | null;
      /** It may be left without a number, and that says something: that of the column. */
      readonly nullable: boolean;
      readonly fallback: number | null;
    }
  | {
      readonly kind: "text";
      readonly required: boolean;
      readonly maximum: number | null;
      readonly fallback: string;
    };

/** A list where each one has several values: reference lines, bands. */
export interface PanelItemsControl {
  readonly kind: "items";
  readonly maximum: number | null;
  readonly fields: Readonly<Record<string, PanelValueControl>>;
  /**
   * What identifies each one, which whoever uses the panel does not see and the editor writes: a
   * required text that has to be a name of the page (ADR 0436).
   */
  readonly identity?: string | undefined;
  /** Those there are while nobody has touched the list. */
  readonly fallback: readonly Readonly<Record<string, unknown>>[];
  /** What of each one is in turn a list: the rules of a column. Only one level down. */
  readonly lists?: Readonly<Record<string, PanelItemsControl>> | undefined;
}

/** Which ones of some values there are, whatever their order: one yes or no for each (ADR 0466). */
export interface PanelSetControl {
  readonly kind: "set";
  /** In the order they are shown and written. */
  readonly values: readonly string[];
  /** The fewest there can be: the last ones cannot be taken out. */
  readonly minimum: number;
  readonly maximum: number | null;
  readonly fallback: readonly string[];
}

export type PanelControl =
  | PanelValueControl
  | PanelSetControl
  /** A list of values, one per field of the slot. */
  | { readonly kind: "values"; readonly maximum: number | null; readonly item: PanelValueControl }
  | PanelItemsControl;

type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const limit = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER
    ? value
    : null;

/** Follows the references of a JSON Schema to its own definitions. */
function reader(root: unknown) {
  const defs = isDict(root) && isDict(root.$defs) ? root.$defs : {};
  return (node: unknown): Dict | null => {
    if (!isDict(node)) return null;
    if (typeof node.$ref !== "string" || !node.$ref.startsWith("#/$defs/")) return node;
    const found = defs[node.$ref.slice("#/$defs/".length)];
    return isDict(found) ? { ...found, ...node } : null;
  };
}

function valueControl(node: Dict, follow: ReturnType<typeof reader>): PanelValueControl | null {
  const required = node.default === undefined;
  // A value or none: the only choice between shapes a person is offered. That of a number is written
  // in two ways, depending on whether the number has limits.
  const shapes = Array.isArray(node.anyOf)
    ? node.anyOf.map(follow)
    : Array.isArray(node.type)
      ? node.type.map((type: unknown): Dict => ({ type }))
      : null;
  if (shapes !== null) {
    const [first, second, more] = shapes;
    if (!first || second?.type !== "null" || more !== undefined) return null;
    const inner = valueControl(first, follow);
    // A text or none, only if leaving it out gives none: then an empty box is not written.
    if (inner?.kind === "text" && node.default === null)
      return { ...inner, required, fallback: "" };
    // One of a list or none, also only if none is what leaving it out gives.
    if (inner?.kind === "choice" && !inner.nullable && node.default === null)
      return { ...inner, required, nullable: true, fallback: null };
    if (inner?.kind !== "number" || inner.nullable) return null;
    return { ...inner, required, nullable: true, fallback: limit(node.default) };
  }
  if (node.type === "boolean") {
    return { kind: "boolean", required, fallback: node.default === true };
  }
  if (Array.isArray(node.enum)) {
    const values = node.enum.filter((value): value is string => typeof value === "string");
    const [first] = values;
    if (first === undefined || values.length !== node.enum.length) return null;
    const fallback = typeof node.default === "string" ? node.default : first;
    return { kind: "choice", required, values, nullable: false, fallback };
  }
  if (node.type === "number" || node.type === "integer") {
    return {
      kind: "number",
      required,
      integer: node.type === "integer",
      minimum: limit(node.minimum),
      ...(typeof node.exclusiveMinimum === "number" ? { above: node.exclusiveMinimum } : {}),
      maximum: limit(node.maximum),
      nullable: false,
      fallback: limit(node.default),
    };
  }
  if (node.type === "string" && node.pattern === undefined && node.format === undefined) {
    return {
      kind: "text",
      required,
      maximum: limit(node.maxLength),
      fallback: typeof node.default === "string" ? node.default : "",
    };
  }
  return null;
}

/**
 * The control of a first-level option, from the JSON Schema of the options. `null` if there is no
 * control for it: a type that wants it in its panel is rejected.
 */
export function panelControl(root: unknown, option: string): PanelControl | null {
  const follow = reader(root);
  const top = follow(root);
  const node = follow(isDict(top?.properties) ? top.properties[option] : undefined);
  if (!node) return null;
  if (node.type !== "array") return valueControl(node, follow);
  const item = follow(node.items);
  if (!item) return null;
  if (item.type === "object") return itemsControl(node, item, follow, true);
  const each = valueControl(item, follow);
  return each === null ? null : { kind: "values", maximum: limit(node.maxItems), item: each };
}

/** The control of an option where the panel puts it: a list may say which ones there are. */
export function placedControl(
  { picks }: WidgetPanel,
  root: unknown,
  option: string,
): PanelControl | null {
  const control = panelControl(root, option);
  if (!picks?.includes(option)) return control;
  if (control?.kind !== "values") return null;
  const { item } = control;
  if (item.kind !== "choice" || item.nullable) return null;
  const follow = reader(root);
  const top = follow(root);
  const node = follow(isDict(top?.properties) ? top.properties[option] : undefined);
  const given = Array.isArray(node?.default) ? node.default : [];
  return {
    kind: "set",
    values: item.values,
    minimum: limit(node?.minItems) ?? 0,
    maximum: control.maximum,
    fallback: item.values.filter((value) => given.includes(value)),
  };
}

const isIdentifier = (node: Dict, item: Dict, key: string): boolean =>
  node.type === "string" &&
  node.pattern === PAGE_NAME_PATTERN.source &&
  Array.isArray(item.required) &&
  item.required.includes(key);

/** The control of a list whose items have several values; `nested`, some may be lists too. */
function itemsControl(
  node: Dict,
  item: Dict,
  follow: ReturnType<typeof reader>,
  nested: boolean,
): PanelItemsControl | null {
  const fields: Record<string, PanelValueControl> = {};
  const lists: Record<string, PanelItemsControl> = {};
  let identity: string | undefined;
  for (const [key, inner] of Object.entries(isDict(item.properties) ? item.properties : {})) {
    const found = follow(inner);
    if (found === null) return null;
    const each = found.type === "array" && nested ? follow(found.items) : null;
    if (each?.type === "object") {
      const list = itemsControl(found, each, follow, false);
      if (list === null) return null;
      lists[key] = list;
      continue;
    }
    if (identity === undefined && isIdentifier(found, item, key)) {
      identity = key;
      continue;
    }
    const control = valueControl(found, follow);
    if (control === null) return null;
    fields[key] = control;
  }
  const fallback = Array.isArray(node.default) ? node.default.filter(isDict) : [];
  return {
    kind: "items",
    maximum: limit(node.maxItems),
    fields,
    ...(identity === undefined ? {} : { identity }),
    fallback,
    ...(Object.keys(lists).length > 0 ? { lists } : {}),
  };
}

/** Whether it is a list, of loose values or of several each. */
const isList = (control: PanelControl | null) =>
  control?.kind === "values" || control?.kind === "items";

/** Where a panel does not fit its type, as a path inside `panel`. */
export interface PanelMisfit {
  readonly path: readonly PropertyKey[];
  /** `missing`: an option nobody would find on screen. `misfit`: the rest. */
  readonly kind: "missing" | "misfit";
}

/** The control of an option or of what each one of a list has, at any level: `columns.*.rules`. */
function controlAt(root: unknown, path: string): PanelControl | undefined {
  const [top = "", ...steps] = path.split(".").filter((step) => step !== "*");
  let control: PanelControl | undefined = panelControl(root, top) ?? undefined;
  for (const step of steps) {
    if (control?.kind !== "items") return undefined;
    control = control.lists?.[step] ?? control.fields[step];
  }
  return control;
}

/** That of a value: of a list by place, the one each of its places has. */
function valueControlAt(root: unknown, path: string): PanelValueControl | undefined {
  const control = controlAt(root, path);
  if (control?.kind === "values") return control.item;
  return control?.kind === "items" || control?.kind === "set" ? undefined : control;
}

/**
 * What a condition may look at: what is beside the option or around it, which is one for each of a
 * list, and the loose options. A loose one may also look at what each of a list says, and it is
 * enough that one of them has it.
 */
const inReach = (path: string, other: string): boolean =>
  path.startsWith(other.slice(0, other.lastIndexOf(".") + 1)) ||
  (!path.includes(".") && /^[^.]+\.\*\.[^.]+$/.test(other));

/**
 * What does not fit between a panel and its version. Every option has to be somewhere: in a section,
 * in what is each field's own, in what is asked when comparing, or among those said to be in the
 * code. One the panel is silent about is one that whoever does not write code does not know exists.
 */
export function panelMisfits(
  panel: WidgetPanel,
  version: {
    readonly slots: Readonly<Record<string, unknown>>;
    /** The slots of each additional shape. */
    readonly extra: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    /** The JSON Schema of the options. */
    readonly options: unknown;
    /** The path of every option, at any level. */
    readonly paths: ReadonlySet<string>;
    /** It can be compared with another period. */
    readonly compares: boolean;
    /** The options asked elsewhere: those of a comparison. */
    readonly elsewhere: readonly string[];
  },
): PanelMisfit[] {
  const out: PanelMisfit[] = [];
  const misfit = (...path: PropertyKey[]) => out.push({ path, kind: "misfit" });
  const placed = new Set<string>(version.elsewhere);
  const place = (option: string, fits: boolean, ...path: PropertyKey[]) => {
    if (!fits || placed.has(option)) misfit(...path);
    placed.add(option);
  };
  /** A slot is configured in one place: twice, one list would undo what the other did. */
  const taken = new Set<string>();
  const takes = (slot: string) => {
    const fits = Object.hasOwn(version.slots, slot) && !taken.has(slot);
    taken.add(slot);
    return fits;
  };
  seriesLists(panel).forEach((series, at) => {
    const own = Array.isArray(panel.series) ? ["series", at] : ["series"];
    if (!takes(series.slot)) misfit(...own, "slot");
    series.options.forEach((option, i) => {
      place(option, isList(panelControl(version.options, option)), ...own, "options", i);
    });
    series.paired?.forEach((slot, i) => {
      if (!takes(slot)) misfit(...own, "paired", i);
    });
    series.places?.forEach((path, i) => {
      if (!version.paths.has(path)) misfit(...own, "places", i);
    });
  });
  panel.compared?.forEach((option, i) => {
    const control = panelControl(version.options, option);
    place(option, control !== null && control.kind !== "values", "compared", i);
  });
  panel.sections.forEach((section, i) => {
    section.options.forEach((option, j) => {
      const control = placedControl(panel, version.options, option);
      // A list by place only makes sense beside the field each one is of.
      const fits = control !== null && control.kind !== "values";
      place(option, fits, "sections", i, "options", j);
    });
  });
  panel.code?.forEach((option, i) => {
    const control = panelControl(version.options, option);
    const known = version.paths.has(option) && !option.includes(".");
    // What goes by field has no place without the fields it is of.
    const byField = control?.kind === "values" || Object.hasOwn(panel.byField ?? {}, option);
    place(option, known && (control === null || byField), "code", i);
  });
  for (const [option, slot] of Object.entries(panel.byField ?? {})) {
    const fits = panelControl(version.options, option)?.kind === "items";
    if (!fits || !Object.hasOwn(version.slots, slot)) misfit("byField", option);
  }
  for (const key of ["labels", "add", "slotValues", "empty"] as const) {
    for (const path of Object.keys(panel[key] ?? {})) {
      if (!version.paths.has(path)) misfit(key, path);
    }
  }
  for (const [path, slot] of Object.entries(panel.slotValues ?? {})) {
    if (!Object.hasOwn(version.slots, slot)) misfit("slotValues", path);
  }
  /** It is about the field of a list: a loose option is not of any. */
  const isByField = (path: string) =>
    seriesLists(panel).some(({ options }) => options.includes(path.split(".")[0] ?? ""));
  for (const [path, values] of Object.entries(panel.ofNumbers ?? {})) {
    const byField = isByField(path);
    const control = valueControlAt(version.options, path);
    const known =
      values === true ||
      (control?.kind === "choice" && values.every((value) => control.values.includes(value)));
    if (!version.paths.has(path) || !byField || !known) misfit("ofNumbers", path);
  }
  for (const [path, values] of Object.entries(panel.needs ?? {})) {
    const control = valueControlAt(version.options, path);
    const known =
      control?.kind === "choice" ? control.values : control?.kind === "boolean" ? ["true"] : [];
    const fits = Object.entries(values).every(
      ([value, extra]) => known.includes(value) && Object.hasOwn(version.extra, extra),
    );
    if (!fits) misfit("needs", path);
  }
  panel.multiline?.forEach((path, i) => {
    // Only a text of the first level: nothing else is drawn with a box of several lines.
    if (!version.paths.has(path) || panelControl(version.options, path)?.kind !== "text") {
      misfit("multiline", i);
    }
  });
  panel.picks?.forEach((option, i) => {
    if (!panel.sections.some(({ options }) => options.includes(option))) misfit("picks", i);
  });
  panel.ordered?.forEach((option, i) => {
    if (controlAt(version.options, option)?.kind !== "items") misfit("ordered", i);
  });
  const conditions = [
    ...Object.entries(panel.when ?? {}).flatMap(([path, declared]) =>
      conditionsOf(declared)
        .flatMap(eitherOf)
        .map((condition) => ["when", path, condition] as const),
    ),
    ...Object.entries(panel.gray ?? {}).flatMap(([path, condition]) =>
      (condition === null ? [null] : eitherOf(condition)).map(
        (one) => ["gray", path, one] as const,
      ),
    ),
  ];
  /** Ways of filling slots there are, each one with something to ask of them. */
  const fillable = (ways: PanelFilled): boolean =>
    ways.every((fills) =>
      fills.every(
        ({ slot, from, upTo }) =>
          Object.hasOwn(version.slots, slot) &&
          (from !== undefined || upTo !== undefined) &&
          (from ?? 0) <= (upTo ?? Number.POSITIVE_INFINITY),
      ),
    );
  for (const [path, ways] of Object.entries(panel.filled ?? {})) {
    if (!version.paths.has(path) || !fillable(ways)) misfit("filled", path);
  }
  /** An option there is, with values it may have. */
  const holdable = (condition: PanelCondition): boolean => {
    const isItems = controlAt(version.options, condition.option)?.kind === "items";
    const other = valueControlAt(version.options, condition.option);
    const known = (is: PanelConditionValue) =>
      isItems
        ? is === null
        : other?.kind === "choice"
          ? other.values.some((value) => value === is)
          : other?.kind === "number"
            ? other.nullable && is === null
            : other?.kind === "boolean" && typeof is === "boolean";
    const values = conditionValues(condition);
    const compared = condition.orCompared !== true || version.compares;
    const filled = condition.orFilled === undefined || fillable(condition.orFilled);
    return compared && filled && values.length > 0 && values.every(known);
  };
  for (const [key, path, condition] of conditions) {
    if (!version.paths.has(path)) misfit(key, path);
    else if (condition === null) continue;
    else if (condition.orOf !== undefined && !isByField(path)) misfit(key, path);
    else if (path === condition.option || !inReach(path, condition.option) || !holdable(condition))
      misfit(key, path);
  }
  for (const [name, ask] of Object.entries(panel.asks ?? {})) {
    const slots = Object.hasOwn(version.extra, name) ? Object.keys(version.extra[name] ?? {}) : [];
    const from = Object.entries(ask.from ?? {});
    const fits =
      slots.length > 0 &&
      from.every(([slot]) => slots.includes(slot)) &&
      slots.every((slot) => Object.hasOwn(version.slots, ask.from?.[slot] ?? slot)) &&
      conditionsOf(ask.when).flatMap(eitherOf).every(holdable);
    if (!fits) misfit("asks", name);
  }
  const top = [...version.paths].filter((path) => !path.includes("."));
  for (const option of top.sort()) {
    if (!placed.has(option)) out.push({ path: ["sections", option], kind: "missing" });
  }
  return out;
}
