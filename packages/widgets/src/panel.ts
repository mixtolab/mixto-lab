/**
 * How a type lays out what is configured on screen (ADR 0329). The type says which options go
 * together and in which order; which control each one gets comes from its schema, so a type never
 * draws a control and the editor never names a type.
 */
import type { AGGREGATIONS } from "@mixto/core";
import type { LocalizedText } from "./manifest";

/** A slot whose fields are configured one by one: each with its field and what is only its own. */
export interface PanelSeries {
  readonly slot: string;
  /** What one is called: «Line». */
  readonly name: LocalizedText;
  readonly add: LocalizedText;
  readonly remove: LocalizedText;
  /** The options that are a list with one value per field, in the order of the slot. */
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
  /** An option that only does something while another one, beside it, has a value; or several do. */
  readonly when?: Readonly<Record<string, PanelCondition | readonly PanelCondition[]>> | undefined;
  /**
   * The colors that, left on their own, are the gray of what is compared against and not that of
   * their place: always (`null`), or while another option has a value.
   */
  readonly gray?: Readonly<Record<string, PanelCondition | null>> | undefined;
  /** What a text left empty says it is worth, if it is not something the type decides: «No title». */
  readonly empty?: Readonly<Record<string, LocalizedText>> | undefined;
  /** The lists whose order is seen in the widget: each one can be moved up or down (ADR 0396). */
  readonly ordered?: readonly string[] | undefined;
  /** The texts that may have several lines: they are written in a box that keeps them (ADR NNNN). */
  readonly multiline?: readonly string[] | undefined;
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
 * what the main slot of the same name has, and what no slot takes is not grouped by.
 */
export interface PanelAsk {
  /** It is asked for while it holds. */
  readonly when: PanelCondition | readonly PanelCondition[];
  /** The calculations with which the type works it out from what it already has. */
  readonly unless?: readonly (typeof AGGREGATIONS)[number][] | undefined;
}

const isOne = (series: PanelSeries | readonly PanelSeries[]): series is PanelSeries =>
  "slot" in series;

/** The lists of what is configured one by one, in their order. */
export const seriesLists = ({ series }: WidgetPanel): readonly PanelSeries[] =>
  series === undefined ? [] : isOne(series) ? [series] : series;

export interface PanelCondition {
  /** With a `*`, a value of each one of a list: it is enough that one of them has it. */
  readonly option: string;
  /** Its value, or any of several; `null`, a number left empty. */
  readonly is: PanelConditionValue | readonly PanelConditionValue[];
  /** Another one that is enough when this one does not hold. */
  readonly or?: Omit<PanelCondition, "or"> | undefined;
}
export type PanelConditionValue = string | boolean | null;

/** The values with which a condition holds. */
export const conditionValues = ({ is }: PanelCondition): readonly PanelConditionValue[] =>
  typeof is === "object" && is !== null ? is : [is];

/** Whether a condition holds, by what each option is worth. */
export const conditionHolds = (
  condition: PanelCondition,
  worth: (option: string) => unknown,
): boolean =>
  conditionValues(condition).some((value) => {
    const given = worth(condition.option);
    return Array.isArray(given) ? given.includes(value) : value === given;
  }) ||
  (condition.or !== undefined && conditionHolds(condition.or, worth));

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

export type PanelControl =
  | PanelValueControl
  /** A list of values, one per field of the slot. */
  | { readonly kind: "values"; readonly maximum: number | null; readonly item: PanelValueControl }
  /** A list where each one has several values: reference lines, bands. */
  | {
      readonly kind: "items";
      readonly maximum: number | null;
      readonly fields: Readonly<Record<string, PanelValueControl>>;
      /** Those there are while nobody has touched the list. */
      readonly fallback: readonly Readonly<Record<string, unknown>>[];
    };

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
  const maximum = limit(node.maxItems);
  const item = follow(node.items);
  if (!item) return null;
  if (item.type !== "object") {
    const each = valueControl(item, follow);
    return each === null ? null : { kind: "values", maximum, item: each };
  }
  const fields: Record<string, PanelValueControl> = {};
  for (const [key, inner] of Object.entries(isDict(item.properties) ? item.properties : {})) {
    const found = follow(inner);
    const control = found && valueControl(found, follow);
    if (!control) return null;
    fields[key] = control;
  }
  const fallback = Array.isArray(node.default) ? node.default.filter(isDict) : [];
  return { kind: "items", maximum, fields, fallback };
}

/** Where a panel does not fit its type, as a path inside `panel`. */
export interface PanelMisfit {
  readonly path: readonly PropertyKey[];
  /** `missing`: an option nobody would find on screen. `misfit`: the rest. */
  readonly kind: "missing" | "misfit";
}

const siblings = (path: string, other: string): boolean =>
  path.slice(0, path.lastIndexOf(".") + 1) === other.slice(0, other.lastIndexOf(".") + 1);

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
      const fits = panelControl(version.options, option)?.kind === "values";
      place(option, fits, ...own, "options", i);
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
      const control = panelControl(version.options, option);
      // A list of loose values only makes sense beside the field each one is of.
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
  panel.multiline?.forEach((path, i) => {
    // Only a text of the first level: nothing else is drawn with a box of several lines.
    if (!version.paths.has(path) || panelControl(version.options, path)?.kind !== "text") {
      misfit("multiline", i);
    }
  });
  panel.ordered?.forEach((option, i) => {
    if (panelControl(version.options, option)?.kind !== "items") misfit("ordered", i);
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
  /** An option there is, with values it may have. */
  const holdable = (condition: PanelCondition): boolean => {
    const [top = "", star, inner = ""] = condition.option.split(".");
    const control = panelControl(version.options, top);
    const other =
      star === undefined
        ? control?.kind === "values"
          ? control.item
          : control
        : control?.kind === "items"
          ? control.fields[inner]
          : undefined;
    const known = (is: PanelConditionValue) =>
      other?.kind === "choice"
        ? other.values.some((value) => value === is)
        : other?.kind === "number"
          ? other.nullable && is === null
          : other?.kind === "boolean" && typeof is === "boolean";
    const values = conditionValues(condition);
    return values.length > 0 && values.every(known);
  };
  for (const [key, path, condition] of conditions) {
    if (!version.paths.has(path)) misfit(key, path);
    else if (condition === null) continue;
    else if (path === condition.option || !siblings(path, condition.option) || !holdable(condition))
      misfit(key, path);
  }
  for (const [name, ask] of Object.entries(panel.asks ?? {})) {
    const slots = Object.hasOwn(version.extra, name) ? Object.keys(version.extra[name] ?? {}) : [];
    const fits =
      slots.length > 0 &&
      slots.every((slot) => Object.hasOwn(version.slots, slot)) &&
      conditionsOf(ask.when).flatMap(eitherOf).every(holdable);
    if (!fits) misfit("asks", name);
  }
  const top = [...version.paths].filter((path) => !path.includes("."));
  for (const option of top.sort()) {
    if (!placed.has(option)) out.push({ path: ["sections", option], kind: "missing" });
  }
  return out;
}
