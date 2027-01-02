/**
 * The widget contract (ADR 0157). A widget type is declared like an F1 connector: with a manifest
 * and a declaration for each version of the type. Nothing in the viewer or in the builder knows a
 * widget by its name: everything comes from here.
 *
 * A definition has four parts:
 * - `manifest`: the identity, in plain data (type, current version, name, icon, category and what
 *   it exports). It goes out through the API as is.
 * - `versions`: what the page document may name in each version of the type, from 1 and without
 *   gaps: size, slots, additional shapes (`extra`), events, areas of a container and the options
 *   schema (Zod, plain, with default values).
 * - `upgrades`: the conversion from version N to N+1 of what the type controls in a widget
 *   (`options`, `data` and `interactions`).
 * - `load`: loads the component. It is only called when a page draws it: neither registering nor
 *   validating call it.
 *
 * A type cannot declare code, expressions or formulas in its options. That cannot be checked by
 * itself (a heuristic does not decide what is code): the widget review takes care of it.
 */
import {
  AGGREGATIONS,
  DATASET_COLUMN_TYPES,
  type DatasetColumnType,
  type DocumentProblem,
  jsonPointer,
  lookBackSchema,
  PAGE_BREAKPOINTS,
  PAGE_FIELD_ROLES,
  PAGE_GRID_COLUMNS,
  PAGE_MAX_EXTRA_RESULTS,
  PAGE_MAX_SLOTS,
  PAGE_NAME_PATTERN,
  PAGE_SLOT_MAX_FIELDS,
  PAGE_VARIABLE_TYPES,
  type PageBreakpoint,
  type PageFieldRole,
  type PageVariableType,
  type PageWidget,
  problemsFromZod,
  WIDGET_OPTION_PATTERNS,
  WIDGET_TYPE_PATTERN,
} from "@mixto/core";
import { z } from "zod";
import { panelMisfits, type WidgetPanel } from "./panel";

/** Version of this contract. A type says which one it was written for. */
export const WIDGET_CONTRACT_VERSION = 1;

export const WIDGET_CATEGORIES = [
  "indicators",
  "tables",
  "series",
  "composition",
  "relation",
  "analysis",
  "free",
  "content",
  "controls",
  "structure",
] as const;
export type WidgetCategory = (typeof WIDGET_CATEGORIES)[number];

/** What a widget knows how to export (task 20). */
export const WIDGET_EXPORTS = ["csv", "xlsx", "image"] as const;
export type WidgetExport = (typeof WIDGET_EXPORTS)[number];

/** Cap of events, of fixed areas and of option labels per version. */
export const WIDGET_MAX_EVENTS = 20;
export const WIDGET_MAX_AREAS = 50;
export const WIDGET_MAX_OPTION_LABELS = 500;
/** Cap of values with a label per closed list. */
export const WIDGET_MAX_VALUE_LABELS = 500;
/** Cap of versions of a type: the same as that of `typeVersion` in the document. */
export const WIDGET_MAX_VERSION = 1000;
/** How many image options a version may declare (ADR 0212). */
export const WIDGET_MAX_IMAGES = 20;

/** A visible text, in each language of the app. */
export interface LocalizedText {
  readonly es: string;
  readonly en: string;
}

export interface WidgetManifest {
  readonly contract: number;
  /** The `type` the document names. */
  readonly type: string;
  /** The current version of the type: the highest of `versions`. */
  readonly version: number;
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly icon: string;
  readonly category: WidgetCategory;
  readonly exports: readonly WidgetExport[];
}

/** A data slot: which fields it expects, how many and of which role and type. */
export interface SlotDeclaration {
  readonly label: LocalizedText;
  /** 0: the slot may be missing. From 1, it is required and asks for at least those fields. */
  readonly min: number;
  readonly max: number;
  /** Which role each field may have in the shape: grouping column or measure. */
  readonly roles: readonly PageFieldRole[];
  /**
   * Which column types it accepts. The document does not know them: saving checks them (task 5).
   */
  readonly types: readonly DatasetColumnType[];
  /**
   * The fields of this slot are goals of those of another, so the two have to be in the same
   * currency or unit (ADR 0324). The page check looks at it before publishing and the widget again
   * before calculating. It is not part of the frozen copy: the document it admits is the same.
   */
  readonly goalOf?: GoalOf | undefined;
  /**
   * What goes by place with the fields of this slot (ADR 0388): whoever takes a field out takes out
   * what is only its own, and the rest keeps going with the one it was of. It does not go in the
   * frozen copy: the document it admits is the same.
   */
  readonly alongside?: Alongside | undefined;
  /**
   * What goes here is told apart by its name (what is ranked, the parts of a whole): a new widget is
   * proposed with a name and, only without any, with a date. Any other column still goes here. It does
   * not go in the frozen copy: the document it admits is the same.
   */
  readonly named?: true | undefined;
  /**
   * It may be missing, but a new widget starts with it: without it there is little to draw (ADR 0411).
   * It does not go in the frozen copy: the document it admits is the same.
   */
  readonly proposed?: true | undefined;
}

export interface Alongside {
  /** The slots that bring one field for each of these, in the same order. */
  readonly slots?: readonly string[] | undefined;
  /** The options that are a list with one value for each. */
  readonly options?: readonly string[] | undefined;
  /**
   * The options that name one of these fields by its place, from 0 (`views.*.column`). One that
   * several slots say counts their fields one after the other, in the order of the slots.
   */
  readonly places?: readonly string[] | undefined;
}

/**
 * Which values a goal slot is compared with. Without `chosen`, those of `slot` in the same
 * position. With it, the pair is chosen in an option: the item `i` of the list `chosen.option`
 * says, in `chosen.key`, which field of this slot is the goal of the field `i` of `slot`, if the
 * item has every value of `chosen.where`.
 */
export interface GoalOf {
  readonly slot: string;
  readonly chosen?:
    | {
        readonly option: string;
        readonly key: string;
        readonly where: Readonly<Record<string, string>>;
      }
    | undefined;
}

/** An additional shape of the same dataset (`data.extra`) the type knows how to draw. */
export interface ExtraDeclaration {
  readonly label: LocalizedText;
  readonly required: boolean;
  /** Whether it admits `compare`. */
  readonly compare: boolean;
  readonly slots: Readonly<Record<string, SlotDeclaration>>;
}

export interface DataDeclaration {
  /** Whether the widget cannot be drawn without data. */
  readonly required: boolean;
  /** Whether it admits period comparison (`data.compare`). */
  readonly compare: boolean;
  readonly slots: Readonly<Record<string, SlotDeclaration>>;
  readonly extra: Readonly<Record<string, ExtraDeclaration>>;
  /**
   * The wholes the rows of the widget are parts of (ADR 0403), by their name: how many fields of each
   * slot still cut them. `{}` is the whole of everything. The server asks for them when adding up the
   * rows may not give them, and they arrive in `WidgetData.wholes`. It does not go in the frozen
   * copy: the document it admits is the same.
   */
  readonly wholes?: WholesDeclaration | undefined;
  /**
   * How many periods before the one chosen it starts looking at, over a model (ADR 0457): only a type
   * that tells them apart from the chosen one (`WidgetResult.before`) says it. Like `wholes`, it does not
   * go in the frozen copy.
   */
  readonly before?: number | undefined;
}

export type WholesDeclaration = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** A whole a widget needs as its options are. */
export interface NeededWhole {
  /** How many fields of each slot still cut it; `{}`, the whole of everything. */
  readonly cuts: Readonly<Record<string, number>>;
  /** It is a figure of the title, and not the whole of some parts (`WidgetVersion.says`). */
  readonly said?: true | undefined;
}
export type NeededWholes = Readonly<Record<string, NeededWhole>>;

/** An event the widget emits: `interactions[].on` names it. */
export interface EventDeclaration {
  readonly label: LocalizedText;
  /**
   * Whether it brings the chosen point: only then do `{ kind: "point" }` in `from` and in `pass`
   * hold.
   */
  readonly point: boolean;
  /**
   * The variable types it can write with its own value (`set_variable` without `from`): the value
   * of a control. Empty: the event brings no value.
   */
  readonly value: readonly PageVariableType[];
}

/** The areas of a container, where its children go (`layout.parent.area`). */
export type AreasDeclaration =
  | { readonly kind: "fixed"; readonly names: Readonly<Record<string, LocalizedText>> }
  /** They come from an option: a list of objects, and `key` is the text that gives the name. */
  | { readonly kind: "option"; readonly option: string; readonly key: string };

export interface BoxSize {
  readonly w: number;
  readonly h: number;
}
export type SizeDeclaration = Readonly<
  Record<PageBreakpoint, { readonly min: BoxSize; readonly recommended: BoxSize }>
>;

/** What the document may name in a version of the type. */
export interface WidgetVersion<S extends z.ZodType = z.ZodType> {
  /**
   * Minimum and recommended size in the grid. The editor and the agent use it; it does not reject.
   */
  readonly size: SizeDeclaration;
  /** null: the widget carries no data. */
  readonly data: DataDeclaration | null;
  readonly events: Readonly<Record<string, EventDeclaration>>;
  /** null: it is not a container. */
  readonly areas: AreasDeclaration | null;
  /** A strict and plain Zod object. Each first-level option is required or has a default value. */
  readonly options: S;
  /** Label of each option, by its path: `tabs`, `tabs.*.label`. One for each. */
  readonly optionLabels: Readonly<Record<string, LocalizedText>>;
  /**
   * Label of each value of a closed list (`z.enum`, `z.literal`), by the path of its option and the
   * value: `{ format: { currency: { es: "Moneda", en: "Currency" } } }`. One for each value. The F3
   * properties panel reads them. Like `optionLabels`, it does not go in the frozen copy.
   */
  readonly valueLabels: Readonly<Record<string, Readonly<Record<string, LocalizedText>>>>;
  /**
   * The options that are images, by their path as in `optionLabels` (`image`, `columns.*.image`).
   * Their value is a reference to a field (the address comes in that data column) or a text (the
   * author writes the address). Only these are brought by the app through its server, and the
   * component asks for them with `images.src` (ADR 0212). Without this, the type shows no images.
   */
  readonly images?: readonly string[] | undefined;
  /**
   * The options the gallery asks about on adding a widget, by their path as in `optionLabels` (ADR
   * 0264): those of `compare` if it is added comparing and those of `trend` if it is added with its
   * shape over time. Each one is a yes or no, or a closed list, with a default value; in a list of
   * objects (`columns.*.goodWhen`) what is chosen holds for all. It does not go in the frozen copy:
   * it does not change what the document may say.
   */
  readonly askOnAdd?: AskOnAdd | undefined;
  /**
   * Which question it answers for whoever has chosen nothing yet (ADR 0369): the app proposes it, with
   * the data at hand, on a page that is still empty. Without it, it is only drawn when it is asked
   * for. It does not go in the frozen copy: it does not change what the document may say.
   */
  readonly starts?: StartDeclaration | undefined;
  /**
   * A figure alone does not say if it is a lot (ADR 0424): a new widget of this type is compared
   * from the start, if its data has a period to do it with. It is turned off in its panel. It does
   * not go in the frozen copy: it does not change what the document may say.
   */
  readonly startsCompared?: true | undefined;
  /**
   * With which value of a closed list the cell goes without a card (ADR 0311): a sentence over the
   * page, for example. It is about how it looks, so it does not go in the frozen copy.
   */
  readonly plainWhen?: { readonly option: string; readonly is: string } | undefined;
  /**
   * A container with a bar of its own where the controls set right over it fit (ADR 0421): the
   * viewer lends them to it instead of giving them a row. It is about how it looks, so it does not
   * go in the frozen copy.
   */
  readonly controlsBeside?: true | undefined;
  /**
   * How what is configured on screen is laid out (ADR 0329). Without it, the type is configured in
   * the code of the page. It says nothing new about the options, so it does not go in the frozen
   * copy.
   */
  readonly panel?: WidgetPanel | undefined;
  /**
   * The rules of what can be drawn that no option says alone: they need several options, or the
   * columns bound to the slots (ADR 0347). The page check runs it with the options already
   * validated, so a page that breaks one cannot be published. It may refuse only what the component
   * cannot draw: it does not go in the frozen copy, and tightening it needs no new version only
   * while that holds. The viewer does not run it: the component says in its cell what fails.
   */
  readonly check?: ((input: WidgetRuleInput) => readonly WidgetRuleProblem[]) | undefined;
  /**
   * The wholes (`data.wholes`) its title says, with those options and those fields (ADR 0426). The
   * title is one figure and not the whole of some parts: each one is asked for only while it is said,
   * and only when the rows cannot give it. Without this, its wholes are those of its parts. It does
   * not go in the frozen copy: the document it admits is the same.
   */
  readonly says?: ((input: WidgetRuleInput) => readonly string[]) | undefined;
}

export interface WidgetRuleInput {
  /** The options as the schema of the version gives them back. */
  readonly options: unknown;
  /** The fields bound to each slot, from the data or from the model of the widget. */
  readonly slots: Readonly<Record<string, readonly unknown[]>>;
}

/** The closed list of what a `check` may say. Each one has its phrase in the language keys. */
export const WIDGET_RULE_REASONS = [
  /** The layers are not one per column of their slot. `params.layers`, `columns`. */
  "layers_mismatch",
  /** A mark names a series that does not exist. `params.series`, `layers`. */
  "unknown_series",
  /** A stack joins layers of different kinds. `params.stack`. */
  "mixed_stack",
] as const;

export interface WidgetRuleProblem {
  readonly reason: (typeof WIDGET_RULE_REASONS)[number];
  /** Inside the widget: `["options", "layers"]`. */
  readonly path: readonly (string | number)[];
  readonly params: Readonly<Record<string, string | number>>;
}

/**
 * What is asked first of any data, whatever they are about: how it goes over time, which one is more,
 * what two things have to do with each other, how much each part weighs, several figures of each
 * name, and a figure on its own.
 */
export const STARTING_QUESTIONS = [
  "over_time",
  "by_name",
  "crossed",
  "share",
  "detail",
  "figure",
] as const;
export type StartingQuestion = (typeof STARTING_QUESTIONS)[number];

/** What each question puts in the slots a type cannot be without. */
export const STARTING_FIELDS = {
  over_time: { dates: 1, names: 0, measures: 1 },
  by_name: { dates: 0, names: 1, measures: 1 },
  crossed: { dates: 0, names: 2, measures: 1 },
  share: { dates: 0, names: 1, measures: 1 },
  detail: { dates: 0, names: 1, measures: 3 },
  figure: { dates: 0, names: 0, measures: 1 },
} as const satisfies Record<
  StartingQuestion,
  { readonly dates: number; readonly names: number; readonly measures: number }
>;

export interface StartDeclaration {
  readonly question: StartingQuestion;
  /**
   * The options that answer it, when they are not the ones it has by default: each one is a yes or
   * no, or a closed list. Whoever keeps the chart changes them in its panel.
   */
  readonly options?: Readonly<Record<string, string | boolean>> | undefined;
}

export interface AskOnAdd {
  readonly compare?: readonly string[] | undefined;
  readonly trend?: readonly string[] | undefined;
}

/** An option that can be asked about on adding: a yes or no, or a closed list of texts. */
export type AskedOption =
  | { readonly path: string; readonly kind: "boolean"; readonly fallback: boolean }
  | {
      readonly path: string;
      readonly kind: "choice";
      readonly values: readonly string[];
      readonly fallback: string;
    };

/** The most a type asks about for each thing that is added. */
export const WIDGET_MAX_ASKED = 20;
/** The most sections of a panel, and options in each one. */
export const WIDGET_MAX_PANEL_OPTIONS = 50;

/**
 * The option of `path` in the JSON Schema of the options, if it can be asked about: `key` or
 * `list.*.key`. `null` if it does not exist, has no default value or is neither a yes or no nor a
 * list.
 */
export function askedOption(root: unknown, path: string): AskedOption | null {
  const defs = isRecord(root) && isRecord(root.$defs) ? root.$defs : {};
  const follow = (node: unknown): unknown =>
    isRecord(node) && typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")
      ? defs[node.$ref.slice("#/$defs/".length)]
      : node;
  const parts = path.split(".");
  const inList = parts.length === 3 && parts[1] === "*";
  if (parts.length !== 1 && !inList) return null;
  let node = follow(root);
  for (const part of parts) {
    if (!isRecord(node)) return null;
    const properties: unknown = node.properties;
    node = follow(part === "*" ? node.items : isRecord(properties) ? properties[part] : undefined);
  }
  if (!isRecord(node)) return null;
  const { type, default: fallback, enum: list } = node;
  if (type === "boolean" && typeof fallback === "boolean") {
    return { path, kind: "boolean", fallback };
  }
  if (
    Array.isArray(list) &&
    list.every((v) => typeof v === "string") &&
    typeof fallback === "string"
  ) {
    return { path, kind: "choice", values: list, fallback };
  }
  return null;
}

/** What the type controls of a widget of the document, and the only thing a conversion changes. */
export interface WidgetParts {
  readonly options: Readonly<Record<string, unknown>>;
  readonly data?: PageWidget["data"];
  readonly interactions?: PageWidget["interactions"];
}

/** Converts the parts of a widget from version N to N+1. */
export type WidgetUpgrade = (previous: WidgetParts) => WidgetParts;

export interface WidgetDefinition<Component = unknown> {
  readonly manifest: WidgetManifest;
  readonly versions: Readonly<Record<number, WidgetVersion>>;
  readonly upgrades: Readonly<Record<number, WidgetUpgrade>>;
  readonly load: () => Promise<Component>;
}

// ── Schemas of the declaration (what is not the options schema) ──────────────────

const nameSchema = z.string().regex(PAGE_NAME_PATTERN);
const text = z.string().min(1).max(200);
const localizedSchema = z.strictObject({ es: text, en: text });
const ICON_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export const widgetManifestSchema = z.strictObject({
  contract: z.literal(WIDGET_CONTRACT_VERSION),
  type: z.string().regex(WIDGET_TYPE_PATTERN),
  version: z.number().int().min(1).max(WIDGET_MAX_VERSION),
  name: localizedSchema,
  description: z.strictObject({ es: z.string().min(1).max(1000), en: z.string().min(1).max(1000) }),
  icon: z.string().regex(ICON_PATTERN),
  category: z.enum(WIDGET_CATEGORIES),
  exports: z.array(z.enum(WIDGET_EXPORTS)).max(WIDGET_EXPORTS.length),
});

/** The path of an option in its labels: `tabs`, `tabs.*.label`. */
const optionPathSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}(\.(\*|[a-zA-Z][a-zA-Z0-9_]{0,63}))*$/);

/** A slot has few options that go field by field. */
const MAX_ALONGSIDE = 16;

const slotSchema = z.strictObject({
  label: localizedSchema,
  min: z.number().int().min(0).max(PAGE_SLOT_MAX_FIELDS),
  max: z.number().int().min(1).max(PAGE_SLOT_MAX_FIELDS),
  roles: z.array(z.enum(PAGE_FIELD_ROLES)).min(1).max(PAGE_FIELD_ROLES.length),
  types: z.array(z.enum(DATASET_COLUMN_TYPES)).min(1).max(DATASET_COLUMN_TYPES.length),
  goalOf: z
    .strictObject({
      slot: nameSchema,
      chosen: z
        .strictObject({
          option: nameSchema,
          key: nameSchema,
          where: z.record(nameSchema, z.string().max(64)),
        })
        .optional(),
    })
    .optional(),
  alongside: z
    .strictObject({
      slots: z.array(nameSchema).max(PAGE_MAX_SLOTS).optional(),
      options: z.array(optionPathSchema).max(MAX_ALONGSIDE).optional(),
      places: z.array(optionPathSchema).max(MAX_ALONGSIDE).optional(),
    })
    .optional(),
  named: z.literal(true).optional(),
  proposed: z.literal(true).optional(),
});
const slotsSchema = z.record(nameSchema, slotSchema);

const boxSize = z.strictObject({
  w: z.number().int().min(1).max(PAGE_GRID_COLUMNS),
  h: z.number().int().min(1).max(100),
});
const breakpointSize = z.strictObject({ min: boxSize, recommended: boxSize });

const conditionValueSchema = z.union([z.string().max(1000), z.boolean(), z.null()]);
const fillCountSchema = z.number().int().min(0).max(PAGE_SLOT_MAX_FIELDS).optional();
/** Ways of filling the slots: one of them is enough (ADR 0441). */
const filledSchema = z
  .array(
    z
      .array(z.strictObject({ slot: nameSchema, from: fillCountSchema, upTo: fillCountSchema }))
      .min(1)
      .max(PAGE_MAX_SLOTS),
  )
  .min(1)
  .max(PAGE_MAX_SLOTS);
const oneConditionSchema = z.strictObject({
  option: optionPathSchema,
  is: z.union([
    conditionValueSchema,
    z.array(conditionValueSchema).min(1).max(WIDGET_MAX_PANEL_OPTIONS),
  ]),
  not: z.boolean().optional(),
  orCompared: z.boolean().optional(),
  orOf: z.enum(["numbers", "names"]).optional(),
  orFilled: filledSchema.optional(),
});
/** A condition, or another that is enough in its place: only one, so that it always ends. */
const conditionSchema = oneConditionSchema.extend({ or: oneConditionSchema.optional() });
const panelSeriesSchema = z.strictObject({
  slot: nameSchema,
  name: localizedSchema,
  add: localizedSchema,
  remove: localizedSchema,
  options: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS),
  paired: z.array(nameSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  places: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
});
/** The panel of a version (ADR 0329). */
const panelSchema = z.strictObject({
  series: z
    .union([panelSeriesSchema, z.array(panelSeriesSchema).min(1).max(WIDGET_MAX_PANEL_OPTIONS)])
    .optional(),
  sections: z
    .array(
      z.strictObject({
        label: localizedSchema,
        options: z.array(optionPathSchema).min(1).max(WIDGET_MAX_PANEL_OPTIONS),
      }),
    )
    .max(WIDGET_MAX_PANEL_OPTIONS),
  labels: z.record(optionPathSchema, localizedSchema).optional(),
  add: z.record(optionPathSchema, localizedSchema).optional(),
  code: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  compared: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  filled: z.record(optionPathSchema, filledSchema).optional(),
  when: z
    .record(
      optionPathSchema,
      z.union([conditionSchema, z.array(conditionSchema).min(1).max(WIDGET_MAX_PANEL_OPTIONS)]),
    )
    .optional(),
  gray: z.record(optionPathSchema, conditionSchema.nullable()).optional(),
  empty: z.record(optionPathSchema, localizedSchema).optional(),
  picks: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  ordered: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  multiline: z.array(optionPathSchema).max(WIDGET_MAX_PANEL_OPTIONS).optional(),
  slotValues: z.record(optionPathSchema, nameSchema).optional(),
  ofNumbers: z
    .record(
      optionPathSchema,
      z.union([
        z.literal(true),
        z.array(z.string().max(1000)).min(1).max(WIDGET_MAX_PANEL_OPTIONS),
      ]),
    )
    .optional(),
  needs: z.record(optionPathSchema, z.record(z.string().max(1000), nameSchema)).optional(),
  byField: z.record(optionPathSchema, nameSchema).optional(),
  asks: z
    .record(
      nameSchema,
      z.strictObject({
        when: z.union([
          conditionSchema,
          z.array(conditionSchema).min(1).max(WIDGET_MAX_PANEL_OPTIONS),
        ]),
        unless: z.array(z.enum(AGGREGATIONS)).max(AGGREGATIONS.length).optional(),
        from: z.record(nameSchema, nameSchema).optional(),
      }),
    )
    .optional(),
});

/** The declaration of a version, minus `options`, which is checked apart. */
const versionSchema = z.strictObject({
  size: z.strictObject({ phone: breakpointSize, tablet: breakpointSize, desktop: breakpointSize }),
  data: z
    .strictObject({
      required: z.boolean(),
      compare: z.boolean(),
      slots: slotsSchema,
      extra: z.record(
        nameSchema,
        z.strictObject({
          label: localizedSchema,
          required: z.boolean(),
          compare: z.boolean(),
          slots: slotsSchema,
        }),
      ),
      wholes: z
        .record(nameSchema, z.record(nameSchema, z.number().int().min(1).max(PAGE_SLOT_MAX_FIELDS)))
        .optional(),
      before: lookBackSchema.shape.amount.optional(),
    })
    .nullable(),
  events: z.record(
    nameSchema,
    z.strictObject({
      label: localizedSchema,
      point: z.boolean(),
      value: z.array(z.enum(PAGE_VARIABLE_TYPES)).max(PAGE_VARIABLE_TYPES.length),
    }),
  ),
  areas: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("fixed"), names: z.record(nameSchema, localizedSchema) }),
      z.strictObject({
        kind: z.literal("option"),
        option: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
        key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
      }),
    ])
    .nullable(),
  options: z.unknown(),
  optionLabels: z.record(optionPathSchema, localizedSchema),
  valueLabels: z.record(optionPathSchema, z.record(z.string().max(1000), localizedSchema)),
  images: z.array(optionPathSchema).max(WIDGET_MAX_IMAGES).optional(),
  askOnAdd: z
    .strictObject({
      compare: z.array(optionPathSchema).max(WIDGET_MAX_ASKED).optional(),
      trend: z.array(optionPathSchema).max(WIDGET_MAX_ASKED).optional(),
    })
    .optional(),
  starts: z
    .strictObject({
      question: z.enum(STARTING_QUESTIONS),
      options: z
        .record(
          z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
          z.union([z.string().max(1000), z.boolean()]),
        )
        .optional(),
    })
    .optional(),
  startsCompared: z.literal(true).optional(),
  plainWhen: z.strictObject({ option: optionPathSchema, is: z.string().max(1000) }).optional(),
  controlsBeside: z.literal(true).optional(),
  panel: panelSchema.optional(),
  check: z
    .custom<NonNullable<WidgetVersion["check"]>>((value) => typeof value === "function")
    .optional(),
  says: z
    .custom<NonNullable<WidgetVersion["says"]>>((value) => typeof value === "function")
    .optional(),
});

// ── Reasons of the contract itself ───────────────────────────────────────────────────────

/**
 * The reasons of a definition that does not meet the contract. What does not fit the shape of the
 * declaration comes out with the structure reasons of every document (`required`, `wrong_type`,
 * `bad_format`, `too_many`…), with the same path and the same `params`.
 */
export const WIDGET_DEFINITION_REASONS = [
  /**
   * The versions do not go from 1 to N without gaps. The path is the version that is extra or
   * missing.
   */
  "version_gap",
  /** `manifest.version` is not the highest version of `versions`. `params.expected`. */
  "version_mismatch",
  /** The conversion from version N to N+1 is missing (path `/upgrades/N`). */
  "missing_upgrade",
  /** A conversion that leads to no version. */
  "unknown_upgrade",
  /** `load` or a conversion is not a function. */
  "not_a_function",
  /** The options schema is not a strict Zod object. */
  "options_not_strict_object",
  /**
   * The options schema has a node, a field or a value that is not in the closed list
   * (`WIDGET_OPTION_NODES`): something its frozen copy cannot say, or that may take long without a
   * cap. `params.detail` says what: `node` (with `params.node`, the type), `field` (with
   * `params.field`), `value` (with `params.field`), or a name for the known: `transform`, `refine`,
   * `rewrite`, `coerce`, `catch`, `prefault`, `recursive`, `not_json`, `not_strict`, `meta`,
   * `pattern`, `format`, `cannot_freeze`, `cannot_copy`. The path is the option where it is.
   */
  "options_not_plain",
  /** A first-level option that is not required and has no default value. */
  "option_without_default",
  /** The default value of an option does not pass its own schema. */
  "bad_default",
  /** An option without a label. The path is the missing label. */
  "missing_label",
  /** A label of an option that does not exist. */
  "unknown_label",
  /** The minimum goes past the maximum, or the minimum past the recommended. `params.maximum`. */
  "min_over_max",
  /**
   * The areas come from an option that is not a list of objects with that required text, with the
   * name pattern.
   */
  "bad_area_option",
  /**
   * An options node accepts `{ kind: "field", field }` or `{ kind: "variable", name }` without being
   * the reference of `optionFieldRef()` or `optionVariableRef()`: the page would read it as a
   * reference. Or a node marked as a reference that is not that of the function. `params.shape`.
   */
  "reserved_shape",
  /**
   * The type name is not of its space: one of the catalog does not start with `x-`, and an outside
   * one is `x-<author>-<type>` (`WIDGET_EXTERNAL_TYPE_PATTERN`). `params.origin`.
   */
  "reserved_type_name",
  /**
   * An image option (`images`) that does not exist in the options, or that repeats (ADR 0212).
   */
  "unknown_image",
  /**
   * An option of `askOnAdd` that cannot be asked about: it does not exist, repeats, or is neither a
   * yes or no nor a closed list with a default value (ADR 0264).
   */
  "unaskable_option",
  /**
   * `starts` names an option that is neither a yes or no nor a closed list, or a value it does not
   * have (ADR 0369).
   */
  "unknown_start_option",
  /** What the question of `starts` brings does not fill the slots the type cannot be without. */
  "unanswerable_start",
  /** `plainWhen` names an option that is not a closed list, or a value it does not have (ADR 0311). */
  "unknown_frame_option",
  /**
   * The panel (`panel`) names an option or a slot that does not exist or repeats, or one there is no
   * control for (ADR 0329).
   */
  "bad_panel",
  /** An option that is in no place of the panel: on screen nobody would know it exists (ADR 0329). */
  "option_out_of_panel",
  /**
   * What goes with the fields of a slot (`alongside`) names a slot that is not another one of the
   * type, an option that is not a list or a place that does not exist (ADR 0388).
   */
  "bad_alongside",
  /**
   * What cuts a whole (`wholes`) is not a slot of dimensions of the type, or asks for more fields
   * than it takes (ADR 0403).
   */
  "bad_whole",
] as const;
export type WidgetDefinitionReason = (typeof WIDGET_DEFINITION_REASONS)[number];
export type DefinitionProblem = DocumentProblem<string>;

const problem = (
  path: readonly PropertyKey[],
  reason: WidgetDefinitionReason | "too_many",
  params: Record<string, string | number | boolean | null | readonly (string | number)[]> = {},
): DefinitionProblem => ({ path: jsonPointer(path), reason, params });

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ── Options schema ────────────────────────────────────────────────────────────────

/** The internal definition of a Zod node (or of a check), if it is one. */
function zodDef(node: unknown): Record<string, unknown> | null {
  if (node === null || typeof node !== "object" || !("_zod" in node)) return null;
  const internals = node._zod;
  if (internals === null || typeof internals !== "object" || !("def" in internals)) return null;
  return isRecord(internals.def) ? internals.def : null;
}

/** The constructor of a Zod node, without calling anything of the node. */
function constructorOf(node: object): unknown {
  return "_zod" in node && isRecord(node._zod) ? node._zod.constr : undefined;
}

/** The `.meta()` keys an options schema may carry: none describes the value. */
const PLAIN_META: ReadonlySet<string> = new Set(["title", "description", "widgetReference"]);

function isPlainMeta(meta: unknown): meta is Record<string, string> {
  return (
    isRecord(meta) &&
    Object.entries(meta).every(([key, value]) => PLAIN_META.has(key) && typeof value === "string")
  );
}

// ── Approved patterns and formats ──────────────────────────────────────────────────────

/** A regular expression by what it does: its text and its flags. */
const regexKey = (pattern: unknown): string =>
  pattern instanceof RegExp ? `/${pattern.source}/${pattern.flags}` : "";

/**
 * The Zod text formats an options schema may use: those the F2 catalog asks for, measured with
 * texts of 20,000 characters (ADR 0157, «Changes after the review»). It is a closed list,
 * like core's `WIDGET_OPTION_PATTERNS`:
 * - `date`: `z.iso.date()`;
 * - `datetime`: `z.iso.datetime()`, with or without `offset` and `local`, without `precision`. No
 *   address (`url`): Zod's trims the spaces and removes tabs and line breaks from the value, so the
 *   component would not receive what the document keeps. The image and link task decides it. Adding
 *   one later invalidates no frozen copy.
 */
export const WIDGET_OPTION_FORMATS = ["date", "datetime"] as const;

/** The patterns each place may carry: core's, and those built by the library that runs. */
const NAME_PATTERNS: ReadonlySet<string> = new Set(
  Object.values(WIDGET_OPTION_PATTERNS).map(regexKey),
);
const DATE_PATTERNS: ReadonlySet<string> = new Set([regexKey(z.iso.date()._zod.def.pattern)]);
const DATETIME_PATTERNS: ReadonlySet<string> = new Set(
  [false, true].flatMap((offset) =>
    [false, true].map((local) => regexKey(z.iso.datetime({ offset, local })._zod.def.pattern)),
  ),
);

/**
 * The `when` Zod puts on its length checks (do not check what has no length). It is a single
 * function of the library, the same in all: it is compared by identity, not by its text. An
 * author's `when` is not this one, and does not pass.
 */
const ZOD_WHEN: unknown = z.minLength(1)._zod.def.when;

// ── The closed list of nodes ──────────────────────────────────────────────────────────

type Scalar = string | number | boolean | null;

/** What a field of a node's definition may be worth. */
type FieldRule =
  /** One of these values. */
  | { readonly is: "one_of"; readonly values: readonly Scalar[] }
  /** A finite number, a yes or no, or a text. */
  | { readonly is: "number" | "boolean" | "text" }
  /** The entries of a `z.enum`: texts or numbers. */
  | { readonly is: "entries" }
  /** The values of a `z.literal`: texts, numbers, yes or no, or null. */
  | { readonly is: "values" }
  /** The default value: it is read once and stays as JSON data. */
  | { readonly is: "default" }
  /** The text of an error: a function. It is admitted and not copied; it is never called. */
  | { readonly is: "message" }
  /** The `when` of a length check: only Zod's (`ZOD_WHEN`). It is not copied: Zod puts it back. */
  | { readonly is: "zod_when" }
  /** A regular expression of that list. */
  | { readonly is: "pattern"; readonly approved: ReadonlySet<string> }
  /** A child node. `inner`: the path of its option adds `*`. `nullable`: it may be null. */
  | { readonly is: "node"; readonly inner: boolean; readonly nullable?: true }
  /** A list of child nodes. */
  | { readonly is: "nodes"; readonly inner: boolean }
  /** The `z.never()` of a strict object. */
  | { readonly is: "never" }
  /** The options of an object, by name. */
  | { readonly is: "shape" }
  /** The checks of a node, of those types. */
  | { readonly is: "checks"; readonly kinds: readonly string[] };

interface NodeSpec {
  /** The library constructor that builds the node from its definition. */
  readonly constr: new (
    def: never,
  ) => unknown;
  /** Each field the definition may have, and what it may be worth. No other. */
  readonly fields: Readonly<Record<string, FieldRule>>;
  /** The fields that cannot be missing (the `never` of a strict object). */
  readonly required?: readonly string[];
}

const oneOf = (...values: Scalar[]): FieldRule => ({ is: "one_of", values });
const MESSAGE: FieldRule = { is: "message" };
const NUMBER: FieldRule = { is: "number" };
const BOOLEAN: FieldRule = { is: "boolean" };
const NODE: FieldRule = { is: "node", inner: false };
const LENGTH_CHECKS = ["check/min_length", "check/max_length", "check/length_equals"];
const STRING_CHECKS = [...LENGTH_CHECKS, "check/regex"];
const NUMBER_CHECKS = [
  "number/safeint",
  "check/greater_than",
  "check/less_than",
  "check/multiple_of",
];

const leaf = (type: string, constr: NodeSpec["constr"]): NodeSpec => ({
  constr,
  fields: { type: oneOf(type), error: MESSAGE },
});
const wrapper = (type: string, constr: NodeSpec["constr"], error = false): NodeSpec => ({
  constr,
  fields: { type: oneOf(type), innerType: NODE, ...(error ? { error: MESSAGE } : {}) },
});
const check = (
  name: string,
  constr: NodeSpec["constr"],
  fields: Record<string, FieldRule>,
): NodeSpec => ({
  constr,
  fields: { check: oneOf(name), abort: BOOLEAN, error: MESSAGE, ...fields },
});

/**
 * The nodes an options schema may have: a closed list, by node type, with each field of its
 * definition and what it may be worth (ADR 0157, «Second review»). It is what a plain schema
 * with what is approved in Zod 4.6.7 produces, and nothing more:
 * - a node that is not there, or a field that is not there, gives `options_not_plain` with its
 *   path. Also what a new version of Zod adds: a new node or field does not pass until it is
 *   decided here;
 * - a node with another constructor than that of the list does not pass, even if its definition is
 *   the same;
 * - the same list builds the validator from the frozen copy (`optionSchemaFromRules`). Out, by
 *   decision: `intersection` (the page would read it wrong, minor 1), `z.xor()`, a map that is
 *   partial or lets keys through, `z.any()` and `z.unknown()` (they accept any value, also a
 *   reference).
 */
const OPTION_NODES: Readonly<Record<string, NodeSpec>> = {
  string: {
    constr: z.ZodString,
    fields: {
      type: oneOf("string"),
      checks: { is: "checks", kinds: STRING_CHECKS },
      error: MESSAGE,
    },
  },
  "string/date": {
    constr: z.ZodISODate,
    fields: {
      type: oneOf("string"),
      check: oneOf("string_format"),
      format: oneOf("date"),
      pattern: { is: "pattern", approved: DATE_PATTERNS },
      error: MESSAGE,
    },
  },
  "string/datetime": {
    constr: z.ZodISODateTime,
    fields: {
      type: oneOf("string"),
      check: oneOf("string_format"),
      format: oneOf("datetime"),
      pattern: { is: "pattern", approved: DATETIME_PATTERNS },
      offset: BOOLEAN,
      local: BOOLEAN,
      precision: oneOf(null),
      error: MESSAGE,
    },
  },
  number: {
    constr: z.ZodNumber,
    fields: {
      type: oneOf("number"),
      checks: { is: "checks", kinds: NUMBER_CHECKS },
      error: MESSAGE,
    },
  },
  "number/safeint": {
    constr: z.ZodNumberFormat,
    fields: {
      type: oneOf("number"),
      check: oneOf("number_format"),
      format: oneOf("safeint"),
      abort: BOOLEAN,
      checks: { is: "checks", kinds: NUMBER_CHECKS },
      error: MESSAGE,
    },
  },
  boolean: leaf("boolean", z.ZodBoolean),
  null: leaf("null", z.ZodNull),
  never: leaf("never", z.ZodNever),
  enum: {
    constr: z.ZodEnum,
    fields: { type: oneOf("enum"), entries: { is: "entries" }, error: MESSAGE },
  },
  literal: {
    constr: z.ZodLiteral,
    fields: { type: oneOf("literal"), values: { is: "values" }, error: MESSAGE },
  },
  array: {
    constr: z.ZodArray,
    fields: {
      type: oneOf("array"),
      element: { is: "node", inner: true },
      checks: { is: "checks", kinds: LENGTH_CHECKS },
      error: MESSAGE,
    },
  },
  tuple: {
    constr: z.ZodTuple,
    fields: {
      type: oneOf("tuple"),
      items: { is: "nodes", inner: true },
      rest: { is: "node", inner: true, nullable: true },
      error: MESSAGE,
    },
  },
  record: {
    constr: z.ZodRecord,
    fields: {
      type: oneOf("record"),
      keyType: NODE,
      valueType: { is: "node", inner: true },
      error: MESSAGE,
    },
  },
  object: {
    constr: z.ZodObject,
    fields: {
      type: oneOf("object"),
      shape: { is: "shape" },
      catchall: { is: "never" },
      error: MESSAGE,
    },
    required: ["catchall"],
  },
  union: {
    constr: z.ZodUnion,
    fields: { type: oneOf("union"), options: { is: "nodes", inner: false }, error: MESSAGE },
  },
  "union/discriminated": {
    constr: z.ZodDiscriminatedUnion,
    fields: {
      type: oneOf("union"),
      options: { is: "nodes", inner: false },
      discriminator: { is: "text" },
      inclusive: oneOf(false),
      error: MESSAGE,
    },
  },
  default: {
    constr: z.ZodDefault,
    fields: { type: oneOf("default"), innerType: NODE, defaultValue: { is: "default" } },
  },
  optional: wrapper("optional", z.ZodOptional),
  nullable: wrapper("nullable", z.ZodNullable),
  readonly: wrapper("readonly", z.ZodReadonly),
  nonoptional: wrapper("nonoptional", z.ZodNonOptional, true),
  "check/min_length": check("min_length", z.core.$ZodCheckMinLength, {
    minimum: NUMBER,
    when: { is: "zod_when" },
  }),
  "check/max_length": check("max_length", z.core.$ZodCheckMaxLength, {
    maximum: NUMBER,
    when: { is: "zod_when" },
  }),
  "check/length_equals": check("length_equals", z.core.$ZodCheckLengthEquals, {
    length: NUMBER,
    when: { is: "zod_when" },
  }),
  "check/greater_than": check("greater_than", z.core.$ZodCheckGreaterThan, {
    value: NUMBER,
    inclusive: BOOLEAN,
  }),
  "check/less_than": check("less_than", z.core.$ZodCheckLessThan, {
    value: NUMBER,
    inclusive: BOOLEAN,
  }),
  "check/multiple_of": check("multiple_of", z.core.$ZodCheckMultipleOf, { value: NUMBER }),
  "check/regex": check("string_format", z.core.$ZodCheckRegex, {
    format: oneOf("regex"),
    pattern: { is: "pattern", approved: NAME_PATTERNS },
  }),
};

/** Each node of the list with the fields it may have. The tests that guard it read it. */
export const WIDGET_OPTION_NODES: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    Object.entries(OPTION_NODES).map(([kind, spec]) => [kind, Object.keys(spec.fields).sort()]),
  ),
);

/**
 * The node type of a definition, as the list names it: Zod's `type` (`string`), with the format if
 * it has one (`string/date`, `number/safeint`), `union/discriminated` and `union/exclusive`, or the
 * check (`check/max_length`, `check/regex`).
 */
export function optionNodeKind(def: Record<string, unknown>): string {
  const { type, check: name, format } = def;
  if (typeof type !== "string") {
    if (typeof name !== "string") return "";
    return `check/${name === "string_format" ? String(format) : name}`;
  }
  if (name !== undefined) return `${type}/${String(format)}`;
  if (type === "union" && Object.hasOwn(def, "discriminator")) return "union/discriminated";
  // `z.xor()`: a union that demands a single branch.
  if (type === "union" && Object.hasOwn(def, "inclusive")) return "union/exclusive";
  return type;
}

/** The node of the list for that type, if it is there, and if it fits in that place. */
function specFor(kind: string, kinds?: readonly string[]): NodeSpec | undefined {
  if (kinds && !kinds.includes(kind)) return undefined;
  if (kind.startsWith("check/") && !kinds) return undefined;
  return Object.hasOwn(OPTION_NODES, kind) ? OPTION_NODES[kind] : undefined;
}

/**
 * The problem name of a node that is not in the list. It only names: what decides is the list. What
 * is not here is `node`, with its type.
 */
const REJECTED_DETAILS: Readonly<Record<string, string>> = {
  transform: "transform",
  pipe: "transform",
  catch: "catch",
  prefault: "prefault",
  custom: "refine",
  "check/custom": "refine",
  "check/overwrite": "rewrite",
  lazy: "recursive",
  // A pattern built with the parts: it is not in the list and may take long.
  template_literal: "pattern",
  promise: "not_json",
  function: "not_json",
  symbol: "not_json",
  bigint: "not_json",
  date: "not_json",
  map: "not_json",
  set: "not_json",
  undefined: "not_json",
  void: "not_json",
  nan: "not_json",
  file: "not_json",
};

/** The problem name of a field that is not in the list. The rest is `field`, with its name. */
const REJECTED_FIELDS: Readonly<Record<string, string>> = {
  coerce: "coerce",
  // A map that lets through keys that are not in its list.
  mode: "not_strict",
};

const isScalar = (value: unknown): value is Scalar =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

/** Whether a value fits in a field that is data (neither a node nor a function). */
function plainFieldValue(rule: FieldRule, value: unknown): boolean {
  switch (rule.is) {
    case "one_of":
      return rule.values.some((allowed) => allowed === value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "text":
      return typeof value === "string";
    case "entries":
      return (
        isRecord(value) &&
        Object.values(value).every(
          (v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)),
        )
      );
    case "values":
      return Array.isArray(value) && value.every(isScalar);
    default:
      return false;
  }
}

/** A copied JSON value: what is left of it after saving and reading it. */
const jsonCopy = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/** The path of an option, as in `optionLabels`: `["tabs", "*", "id"]`. */
type OptionPath = readonly string[];

interface NotPlain {
  readonly path: OptionPath;
  readonly params: Record<string, string>;
}

/** What is read of an options schema: its rules as data, or what does not fit in the list. */
interface OptionReading {
  readonly rules: unknown;
  readonly problems: readonly NotPlain[];
}

/** A field that does not fit in the list, and why. */
class Rejected {
  constructor(readonly detail: string) {}
}

/** A field that is not copied (`error`, Zod's `when`). */
const OMIT = Symbol("omit");

/**
 * Reads an options schema against the closed list of nodes, and takes out its rules as plain data:
 * the definition of each node, field by field, with the expressions as `{ regex, flags }`, the
 * default value as JSON and the approved `.meta()`. No function goes into the rules: the text of an
 * error is not copied, and neither is Zod's `when` (Zod puts it back on building the node).
 *
 * It reads each field once. A default value written as a function, or a node the author returns
 * with a getter, runs here and nowhere else. One problem per node: the first.
 */
function readOptionRules(schema: unknown): OptionReading {
  const found = new Map<string, NotPlain>();
  const add = (path: OptionPath, detail: string, extra: Record<string, string> = {}) => {
    found.set(`${jsonPointer(path)} ${detail}`, { path, params: { detail, ...extra } });
  };
  const ancestors = new Set<object>();

  // The border with what is the author's: reading a node never throws. A getter or a Proxy that
  // throws anywhere in the node (`_zod`, its definition, its keys, its `.meta()`), or the stack
  // running out on reading a schema too deep, is a problem on the path of that node. It is not a
  // depth cap: the steps that follow the reading can still exhaust the stack.
  const readNode = (value: unknown, path: OptionPath, kinds?: readonly string[]): unknown => {
    try {
      return readNodeInside(value, path, kinds);
    } catch {
      add(path, "cannot_freeze");
      return null;
    }
  };

  const readNodeInside = (value: unknown, path: OptionPath, kinds?: readonly string[]): unknown => {
    const def = zodDef(value);
    if (value === null || typeof value !== "object" || !def) {
      add(path, "node", { node: typeof value });
      return null;
    }
    // A node inside itself, with `lazy` or with a getter: recursion.
    if (ancestors.has(value)) {
      add(path, "recursive");
      return null;
    }
    const kind = optionNodeKind(def);
    const spec = specFor(kind, kinds);
    if (!spec) {
      // `refine` leaves a `custom` node that is also a check: it is named by its type.
      const named = [kind, typeof def.type === "string" ? def.type : ""]
        .map((k) => (Object.hasOwn(REJECTED_DETAILS, k) ? REJECTED_DETAILS[k] : undefined))
        .find((d) => d !== undefined);
      const detail = named ?? (def.check === "string_format" ? "format" : "node");
      add(path, detail, detail === "node" ? { node: kind } : {});
      return null;
    }
    // With another constructor, the same definition validates something else
    // (`z.stringFormat("date", …)`).
    if (constructorOf(value) !== spec.constr) {
      add(path, def.check === "string_format" ? "format" : "cannot_copy");
      return null;
    }
    // `.meta()` is copied over the JSON Schema: with `maxLength` or `default` it would say
    // something other than what is validated. Only the keys that do not describe the value hold.
    const meta = value instanceof z.ZodType ? z.globalRegistry.get(value) : undefined;
    if (meta !== undefined && !isPlainMeta(meta)) {
      add(path, "meta");
      return null;
    }
    if ((spec.required ?? []).some((key) => !Object.hasOwn(def, key))) {
      add(path, "not_strict");
      return null;
    }
    // The definition is read whole. Zod also reads what arrives through the prototype, a key that
    // is not enumerated or a `Symbol`: what the list cannot see does not pass.
    const proto: unknown = Object.getPrototypeOf(def);
    if (proto !== Object.prototype && proto !== null) {
      add(path, "cannot_copy");
      return null;
    }
    const keys = Reflect.ownKeys(def);
    const symbol = keys.find((key) => typeof key === "symbol");
    if (symbol !== undefined) {
      add(path, "field", { field: String(symbol) });
      return null;
    }
    ancestors.add(value);
    try {
      const out: Record<string, unknown> = meta === undefined ? {} : { meta: { ...meta } };
      for (const key of keys.filter((k) => typeof k === "string").sort()) {
        const rule = Object.hasOwn(spec.fields, key) ? spec.fields[key] : undefined;
        if (!rule) {
          const named = Object.hasOwn(REJECTED_FIELDS, key) ? REJECTED_FIELDS[key] : undefined;
          add(path, named ?? "field", named ? {} : { field: key });
          return null;
        }
        let raw: unknown;
        try {
          raw = def[key];
        } catch {
          add(path, "cannot_freeze");
          return null;
        }
        const read = readField(rule, raw, path);
        if (read instanceof Rejected) {
          add(path, read.detail, read.detail === "value" ? { field: key } : {});
          return null;
        }
        if (read !== OMIT) out[key] = read;
      }
      return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
    } finally {
      ancestors.delete(value);
    }
  };

  const readField = (rule: FieldRule, raw: unknown, path: OptionPath): unknown => {
    switch (rule.is) {
      case "message":
        return typeof raw === "function" || typeof raw === "string" ? OMIT : new Rejected("value");
      case "zod_when":
        return raw === ZOD_WHEN ? OMIT : new Rejected("value");
      case "default":
        try {
          return jsonCopy(raw);
        } catch {
          return new Rejected("cannot_freeze");
        }
      case "pattern":
        return raw instanceof RegExp && rule.approved.has(regexKey(raw))
          ? { regex: raw.source, flags: raw.flags }
          : new Rejected("pattern");
      case "never":
        return optionNodeKind(zodDef(raw) ?? {}) === "never"
          ? readNode(raw, path, ["never"])
          : new Rejected("not_strict");
      case "node":
        if (raw === null && rule.nullable) return null;
        return readNode(raw, rule.inner ? [...path, "*"] : path);
      case "nodes":
        if (!Array.isArray(raw)) return new Rejected("value");
        return raw.map((item) => readNode(item, rule.inner ? [...path, "*"] : path));
      case "checks":
        if (!Array.isArray(raw)) return new Rejected("value");
        return raw.map((item) => readNode(item, path, rule.kinds));
      case "shape": {
        if (!isRecord(raw)) return new Rejected("value");
        const out: Record<string, unknown> = {};
        for (const name of Object.keys(raw)) {
          let child: unknown;
          try {
            child = raw[name];
          } catch {
            add([...path, name], "cannot_freeze");
            continue;
          }
          // With `out[name] =`, an option called `__proto__` would change the prototype and
          // disappear from the rules.
          Object.defineProperty(out, name, {
            value: readNode(child, [...path, name]),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return out;
      }
      default:
        return plainFieldValue(rule, raw) ? jsonCopy(raw) : new Rejected("value");
    }
  };

  const rules = readNode(schema, []);
  const problems = [...found.values()].sort((a, b) => {
    const pa = `${jsonPointer(a.path)} ${a.params.detail}`;
    const pb = `${jsonPointer(b.path)} ${b.params.detail}`;
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
  return { rules, problems };
}

/** The options schema has something that is not data: it cannot be frozen. */
class NotPlainRules extends Error {}

/** The frozen copy of the options schema: its input JSON Schema, with the default values. */
export function freezeOptions(schema: z.ZodType): unknown {
  return JSON.parse(
    JSON.stringify(z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" })),
  );
}

/**
 * The rules of the options schema, whole: the Zod definition of each node, as plain data
 * (`readOptionRules`). It is what Zod reads on validating, so nothing of what is validated is left
 * out. The JSON Schema alone is not enough: it does not say the flags of a pattern nor whether a
 * check cuts the following ones (`abort`). Throws if the schema has something that is not in the
 * closed list.
 */
export function freezeOptionRules(schema: z.ZodType): unknown {
  const { rules, problems } = readOptionRules(schema);
  if (problems.length > 0) throw new NotPlainRules();
  return jsonCopy(rules);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/**
 * Builds a node from its rules, with the constructor of the list. Throws if they do not fit in it.
 */
function buildNode(data: unknown, kinds?: readonly string[]): unknown {
  if (!isRecord(data)) throw new NotPlainRules();
  const spec = specFor(optionNodeKind(data), kinds);
  if (!spec) throw new NotPlainRules();
  const def: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "meta") continue;
    const rule = Object.hasOwn(spec.fields, key) ? spec.fields[key] : undefined;
    if (!rule) throw new NotPlainRules();
    if (rule.is === "default") {
      // The default value is data, and each use receives its own copy.
      const kept = deepFreeze(jsonCopy(value));
      Object.defineProperty(def, key, { enumerable: true, get: () => structuredClone(kept) });
      continue;
    }
    def[key] = buildField(rule, value);
  }
  const node: unknown = Reflect.construct(spec.constr, [def]);
  if (Object.hasOwn(data, "meta")) {
    if (!(node instanceof z.ZodType) || !isPlainMeta(data.meta)) throw new NotPlainRules();
    z.globalRegistry.add(node, { ...data.meta });
  }
  return node;
}

function buildField(rule: FieldRule, value: unknown): unknown {
  switch (rule.is) {
    case "pattern": {
      if (!isRecord(value) || typeof value.regex !== "string" || typeof value.flags !== "string") {
        throw new NotPlainRules();
      }
      const pattern = new RegExp(value.regex, value.flags);
      if (!rule.approved.has(regexKey(pattern))) throw new NotPlainRules();
      return pattern;
    }
    case "never":
      return buildNode(value, ["never"]);
    case "node":
      return value === null && rule.nullable ? null : buildNode(value);
    case "nodes":
      if (!Array.isArray(value)) throw new NotPlainRules();
      return value.map((item) => buildNode(item));
    case "checks":
      if (!Array.isArray(value)) throw new NotPlainRules();
      return value.map((item) => buildNode(item, rule.kinds));
    case "shape":
      if (!isRecord(value)) throw new NotPlainRules();
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, buildNode(v)]));
    default:
      if (!plainFieldValue(rule, value)) throw new NotPlainRules();
      return jsonCopy(value);
  }
}

/**
 * Builds the options schema from its frozen rules (`freezeOptionRules`), which are data: each node
 * with the constructor of the closed list and its definition copied from the rules. It is what
 * validates pages. No function of the author is left, because none is ever copied: the only
 * functions are those the library puts on building each node. Throws if the rules do not fit in the
 * list.
 */
export function optionSchemaFromRules(rules: unknown): z.ZodType {
  const schema = buildNode(rules);
  if (!(schema instanceof z.ZodType)) throw new NotPlainRules();
  return schema;
}

/**
 * A copy of its own of the options schema: its rules read once, and the schema built from them
 * (`optionSchemaFromRules`). It shares nothing with the original. Throws if it cannot be copied.
 */
export function copyOptionSchema(schema: z.ZodType): z.ZodType {
  return optionSchemaFromRules(freezeOptionRules(schema));
}

/**
 * Walks an options schema already built from its rules: each node and its checks, with the path of
 * its option. Each node is visited once, on the first path where it appears. The default value is
 * not read: it is data, not a node. `false`: that node is not entered.
 */
function walkSchema(
  schema: unknown,
  visit: (node: object, def: Record<string, unknown>, path: OptionPath) => boolean,
): void {
  const seen = new Set<object>();
  const step = (value: unknown, path: OptionPath): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) step(item, path);
      return;
    }
    const def = zodDef(value);
    if (!def) {
      for (const item of Object.values(value)) step(item, path);
      return;
    }
    if (!visit(value, def, path)) return;
    for (const key of Object.keys(def)) {
      if (key === "defaultValue") continue;
      const child = def[key];
      if (key === "shape" && isRecord(child)) {
        for (const [name, option] of Object.entries(child)) step(option, [...path, name]);
      } else if (key === "element" || key === "valueType" || key === "items" || key === "rest") {
        step(child, [...path, "*"]);
      } else {
        step(child, path);
      }
    }
  };
  step(schema, []);
}

/**
 * An option that names a field of the widget's main shape: `{ kind: "field", field }`. With the
 * same shape as the references of the document (ADR 0151), and the page check verifies that the
 * field comes from the shape. An option does not name fields with a loose text.
 */
export const optionFieldRef = () =>
  z
    .strictObject({ kind: z.literal("field"), field: z.string().min(1).max(200) })
    .meta({ widgetReference: "field" });

/** An option that names a page variable: `{ kind: "variable", name }`. */
export const optionVariableRef = () =>
  z
    .strictObject({ kind: z.literal("variable"), name: z.string().regex(PAGE_NAME_PATTERN) })
    .meta({ widgetReference: "variable" });

/**
 * The two shapes the page reads as a reference in `options`, without looking at the schema: every
 * object that is exactly `{ kind: "field", field }` or `{ kind: "variable", name }` (ADR 0157,
 * point 3).
 */
const REFERENCE_SHAPES = [
  { kind: "field", key: "field", rules: JSON.stringify(freezeOptionRules(optionFieldRef())) },
  { kind: "variable", key: "name", rules: JSON.stringify(freezeOptionRules(optionVariableRef())) },
] as const;

/** Whether a node may accept some text. Conservative: in doubt, yes. */
function acceptsText(node: unknown): boolean {
  const def = zodDef(node);
  if (!def) return true;
  switch (def.type) {
    case "string":
      return true;
    case "literal":
      return Array.isArray(def.values) && def.values.some((v) => typeof v === "string");
    case "enum":
      return isRecord(def.entries) && Object.values(def.entries).some((v) => typeof v === "string");
    case "optional":
    case "nullable":
    case "nonoptional":
    case "default":
    case "readonly":
      return acceptsText(def.innerType);
    case "union":
      return Array.isArray(def.options) && def.options.some(acceptsText);
    default:
      return false;
  }
}

/** Whether a node that is not a reference accepts a value with one of those two shapes. */
function acceptsReference(
  def: Record<string, unknown>,
  shape: (typeof REFERENCE_SHAPES)[number],
): boolean {
  if (def.type === "object" && isRecord(def.shape)) {
    const { kind, [shape.key]: value, ...others } = def.shape;
    // Exact on `kind` (the text is tested), conservative on the other text, and the remaining keys
    // have to be able to be missing. Without the other key it does not accept it: the object is
    // strict (minor 2).
    return (
      kind instanceof z.ZodType &&
      kind.safeParse(shape.kind).success &&
      value !== undefined &&
      acceptsText(value) &&
      Object.values(others).every((o) => o instanceof z.ZodType && o._zod.optin !== undefined)
    );
  }
  if (def.type === "record" && def.keyType instanceof z.ZodType) {
    // Exact: `{ kind: "field", field: "field" }` is a value of this map.
    return (
      def.keyType.safeParse("kind").success &&
      def.keyType.safeParse(shape.key).success &&
      def.valueType instanceof z.ZodType &&
      def.valueType.safeParse(shape.kind).success
    );
  }
  return false;
}

/**
 * The reserved shapes: a node that is not `optionFieldRef()` or `optionVariableRef()` cannot accept
 * a value with their shape, because the page would read it as a reference. And a node marked as a
 * reference has to be that of the function, without changes.
 */
function reservedShapeProblems(schema: z.ZodType, at: PropertyKey[]): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  walkSchema(schema, (node, def, path) => {
    const marked = node instanceof z.ZodType ? z.globalRegistry.get(node) : undefined;
    const reference = marked?.widgetReference;
    if (reference !== undefined && node instanceof z.ZodType) {
      const helper = REFERENCE_SHAPES.find((s) => s.kind === reference);
      if (!helper || JSON.stringify(freezeOptionRules(node)) !== helper.rules) {
        out.push(
          problem([...at, "options", ...path], "reserved_shape", { shape: String(reference) }),
        );
      }
      return false;
    }
    // One node, one problem: the first shape it accepts.
    const shape = REFERENCE_SHAPES.find((s) => acceptsReference(def, s));
    if (shape) {
      out.push(problem([...at, "options", ...path], "reserved_shape", { shape: shape.kind }));
    }
    return true;
  });
  return out;
}

/**
 * The frozen copy of a version: everything the document may name (options, slots, additional shapes,
 * events and areas), without labels or size, which can be corrected without a new version. Changing a
 * published version in place would invalidate saved pages: the suite catches it.
 */
export function freezeVersion(version: WidgetVersion): unknown {
  const slots = (decl: Readonly<Record<string, SlotDeclaration>>) =>
    Object.fromEntries(
      Object.entries(decl).map(([name, s]) => [
        name,
        { min: s.min, max: s.max, roles: s.roles, types: s.types },
      ]),
    );
  const { data, areas } = version;
  // The rules are read once, and the JSON Schema comes from the schema built from them: it is what
  // validates, and runs nothing of the author.
  const optionRules = freezeOptionRules(version.options);
  return JSON.parse(
    JSON.stringify({
      options: freezeOptions(optionSchemaFromRules(optionRules)),
      optionRules,
      data: data && {
        required: data.required,
        compare: data.compare,
        slots: slots(data.slots),
        extra: Object.fromEntries(
          Object.entries(data.extra).map(([name, e]) => [
            name,
            { required: e.required, compare: e.compare, slots: slots(e.slots) },
          ]),
        ),
      },
      events: Object.fromEntries(
        Object.entries(version.events).map(([name, e]) => [
          name,
          { point: e.point, value: e.value },
        ]),
      ),
      areas:
        areas &&
        (areas.kind === "fixed" ? { kind: "fixed", names: Object.keys(areas.names) } : areas),
      // What the app brings through its server: changing it changes the contract. Without images it
      // is not written, and the earlier frozen copies stay the same (ADR 0212).
      ...(version.images !== undefined && version.images.length > 0
        ? { images: [...version.images].sort() }
        : {}),
    }),
  );
}

type JsonSchema = Record<string, unknown>;

/** The options of a JSON Schema: their paths (`tabs`, `tabs.*.label`) and the values of each closed list. */
function optionTree(root: unknown): { paths: Set<string>; values: Map<string, Set<string>> } {
  const paths = new Set<string>();
  const values = new Map<string, Set<string>>();
  const defs = isRecord(root) && isRecord(root.$defs) ? root.$defs : {};
  const seen = new Set<unknown>();
  const addValue = (path: string, value: unknown) => {
    if (path === "" || (value !== null && typeof value === "object")) return;
    const set = values.get(path) ?? new Set<string>();
    set.add(String(value));
    values.set(path, set);
  };
  const keyValues = (node: JsonSchema, prefix: string): void => {
    if (Array.isArray(node.enum)) for (const value of node.enum) addValue(prefix, value);
    if (Object.hasOwn(node, "const")) addValue(prefix, node.const);
    for (const key of ["anyOf", "oneOf"]) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        for (const branch of branches) if (isRecord(branch)) keyValues(branch, prefix);
      }
    }
  };
  const visit = (node: unknown, prefix: string): void => {
    if (!isRecord(node) || seen.has(node)) return;
    seen.add(node);
    // A reference is a single option: it carries the label of its path and nothing more inside.
    if (typeof node.widgetReference === "string") return;
    if (Array.isArray(node.enum)) for (const value of node.enum) addValue(prefix, value);
    if (Object.hasOwn(node, "const")) addValue(prefix, node.const);
    if (typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
      visit(defs[node.$ref.slice("#/$defs/".length)], prefix);
    }
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      const branches = node[key];
      if (Array.isArray(branches)) for (const branch of branches) visit(branch, prefix);
    }
    if (isRecord(node.properties)) {
      for (const [key, value] of Object.entries(node.properties)) {
        const path = prefix === "" ? key : `${prefix}.${key}`;
        paths.add(path);
        visit(value, path);
      }
    }
    // The keys of a closed-list map carry a label, on the map's path (minor 4).
    if (isRecord(node.propertyNames)) keyValues(node.propertyNames, prefix);
    const inner = prefix === "" ? "*" : `${prefix}.*`;
    if (isRecord(node.items)) visit(node.items, inner);
    if (isRecord(node.additionalProperties)) visit(node.additionalProperties, inner);
  };
  visit(root, "");
  return { paths, values };
}

/** The paths of all the options of a JSON Schema: `tabs`, `tabs.*.label`. */
export function optionPaths(root: unknown): string[] {
  return [...optionTree(root).paths].sort();
}

/**
 * The values of each closed list (`z.enum`, `z.literal`) of a JSON Schema, by the path of its
 * option: `{ format: ["currency", "number", "percent"] }`. Each one carries its label in
 * `valueLabels`. Those of a reference do not: the reference is a single option.
 */
export function optionValues(root: unknown): Record<string, string[]> {
  return Object.fromEntries(
    [...optionTree(root).values.entries()]
      .map(([path, set]) => [path, [...set].sort()] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** What was checked of a version's options schema: its problems and, if it has none, its rules. */
interface OptionSchemaReview {
  readonly problems: DefinitionProblem[];
  readonly rules: unknown;
}

/**
 * Checks the options schema of a version. `at` is the path of the version. It reads the author's
 * schema only once (`readOptionRules`); everything else is checked on the schema built from those
 * rules, which is the one the registry keeps: what is checked is what validates.
 */
function optionSchemaProblems(
  version: Record<string, unknown>,
  at: PropertyKey[],
): OptionSchemaReview {
  const out: DefinitionProblem[] = [];
  const fail = (problems: DefinitionProblem[]): OptionSchemaReview => ({ problems, rules: null });
  const original = version.options;
  let strict: boolean;
  try {
    const top = zodDef(original);
    strict =
      original instanceof z.ZodType &&
      top?.type === "object" &&
      zodDef(top.catchall)?.type === "never";
  } catch {
    // Looking at the root already runs what is the author's (a Proxy, a getter): if it throws, it
    // cannot be read.
    return fail([problem([...at, "options"], "options_not_plain", { detail: "cannot_freeze" })]);
  }
  if (!strict) {
    return fail([problem([...at, "options"], "options_not_strict_object")]);
  }
  const reading = readOptionRules(original);
  if (reading.problems.length > 0) {
    return fail(
      reading.problems.map(({ path, params }) =>
        problem([...at, "options", ...path], "options_not_plain", params),
      ),
    );
  }
  const rules = jsonCopy(reading.rules);
  // The schema that validates comes from the rules. Read again, it has to give the same ones: if a
  // version of Zod builds a different node from its definition, it fails here and does not validate
  // differently in silence.
  let schema: z.ZodType;
  let frozen: unknown;
  try {
    schema = optionSchemaFromRules(rules);
    const again = readOptionRules(schema);
    if (again.problems.length > 0 || JSON.stringify(again.rules) !== JSON.stringify(rules)) {
      throw new NotPlainRules();
    }
    frozen = freezeOptions(schema);
  } catch {
    return fail([problem([...at, "options"], "options_not_plain", { detail: "cannot_copy" })]);
  }
  out.push(...reservedShapeProblems(schema, at));
  const def = zodDef(schema);
  const shape = def && isRecord(def.shape) ? def.shape : {};
  for (const [key, option] of Object.entries(shape)) {
    // The question is whether the key can be missing in what the component receives, not which node
    // goes outside: `.optional().nullable()` or a union with an optional branch also let it be
    // missing.
    if (option instanceof z.ZodType && option._zod.optout === "optional") {
      out.push(problem([...at, "options", key], "option_without_default"));
    }
  }
  // Each default value, at any level, passes its own schema: the component receives it as is,
  // without validating (Zod does not validate a default value).
  walkSchema(schema, (_node, d, path) => {
    if (
      d.type === "default" &&
      d.innerType instanceof z.ZodType &&
      !d.innerType.safeParse(d.defaultValue).success
    ) {
      out.push(problem([...at, "options", ...path], "bad_default"));
    }
    return true;
  });
  // Labels: one per option and one per each value of a closed list, not one more.
  const tree = optionTree(frozen);
  const paths = [...tree.paths].sort();
  if (paths.length > WIDGET_MAX_OPTION_LABELS) {
    out.push(problem([...at, "optionLabels"], "too_many", { maximum: WIDGET_MAX_OPTION_LABELS }));
    return { problems: out, rules };
  }
  const labels = isRecord(version.optionLabels) ? version.optionLabels : {};
  for (const path of paths) {
    if (!Object.hasOwn(labels, path))
      out.push(problem([...at, "optionLabels", path], "missing_label"));
  }
  for (const key of Object.keys(labels)) {
    if (!tree.paths.has(key)) out.push(problem([...at, "optionLabels", key], "unknown_label"));
  }
  // The images name options that exist, once each (ADR 0212).
  const images: unknown[] = Array.isArray(version.images) ? version.images : [];
  images.forEach((path, i) => {
    if (typeof path !== "string" || !tree.paths.has(path) || images.indexOf(path) !== i) {
      out.push(problem([...at, "images", i], "unknown_image"));
    }
  });
  const asked = isRecord(version.askOnAdd) ? version.askOnAdd : {};
  for (const [when, list] of Object.entries(asked)) {
    const listed: unknown[] = Array.isArray(list) ? list : [];
    listed.forEach((path, i) => {
      if (
        typeof path !== "string" ||
        askedOption(frozen, path) === null ||
        listed.indexOf(path) !== i
      ) {
        out.push(problem([...at, "askOnAdd", when, i], "unaskable_option"));
      }
    });
  }
  out.push(...startProblems(version, frozen, [...at, "starts"]));
  const valueLabels = isRecord(version.valueLabels) ? version.valueLabels : {};
  const values = optionValues(frozen);
  if (isRecord(version.plainWhen)) {
    const { option, is } = version.plainWhen;
    const listed =
      typeof option === "string" && Object.hasOwn(values, option) ? values[option] : [];
    if (!listed?.some((value) => value === is)) {
      out.push(problem([...at, "plainWhen"], "unknown_frame_option"));
    }
  }
  // One that does not fit its shape already comes out with the rest of the declaration.
  const panel = panelSchema.safeParse(version.panel);
  if (panel.success) {
    const misfits = panelMisfits(panel.data, {
      slots: isRecord(version.data) && isRecord(version.data.slots) ? version.data.slots : {},
      extra: Object.fromEntries(
        Object.entries(
          isRecord(version.data) && isRecord(version.data.extra) ? version.data.extra : {},
        ).map(([name, one]) => [name, isRecord(one) && isRecord(one.slots) ? one.slots : {}]),
      ),
      options: frozen,
      paths: tree.paths,
      compares: isRecord(version.data) && version.data.compare === true,
      elsewhere: (Array.isArray(asked.compare) ? asked.compare : []).filter(
        (path) => typeof path === "string" && !path.includes("."),
      ),
    });
    for (const { path, kind } of misfits) {
      const reason = kind === "missing" ? "option_out_of_panel" : "bad_panel";
      out.push(problem([...at, "panel", ...path], reason));
    }
  }
  out.push(...alongsideProblems(version.data, frozen, tree.paths, [...at, "data", "slots"]));
  out.push(...wholesProblems(version.data, [...at, "data", "wholes"]));
  for (const [path, list] of Object.entries(values)) {
    const declared = Object.hasOwn(valueLabels, path) ? valueLabels[path] : undefined;
    for (const value of list) {
      if (!isRecord(declared) || !Object.hasOwn(declared, value)) {
        out.push(problem([...at, "valueLabels", path, value], "missing_label"));
      }
    }
  }
  for (const [path, declared] of Object.entries(valueLabels)) {
    const known = Object.hasOwn(values, path) ? values[path] : undefined;
    for (const value of isRecord(declared) ? Object.keys(declared) : []) {
      if (!known?.includes(value)) {
        out.push(problem([...at, "valueLabels", path, value], "unknown_label"));
      }
    }
  }
  // Areas that come from an option: a list of objects with that required text.
  const areas = version.areas;
  if (isRecord(areas) && areas.kind === "option" && typeof areas.option === "string") {
    if (!areaOptionFits(frozen, areas.option, String(areas.key))) {
      out.push(problem([...at, "areas", "option"], "bad_area_option"));
    }
  }
  return { problems: out, rules };
}

/** What goes with the fields of each slot and does not fit the type. */
function alongsideProblems(
  data: unknown,
  frozen: unknown,
  paths: ReadonlySet<string>,
  at: readonly PropertyKey[],
): DefinitionProblem[] {
  const declared = isRecord(data) ? z.object({ slots: slotsSchema }).safeParse(data) : null;
  if (!declared?.success) return [];
  const { slots } = declared.data;
  const options = isRecord(frozen) && isRecord(frozen.properties) ? frozen.properties : {};
  const isList = (option: string) => {
    const node = Object.hasOwn(options, option) ? options[option] : undefined;
    return isRecord(node) && node.type === "array";
  };
  return Object.entries(slots).flatMap(([name, { alongside }]) => {
    const wrong = (key: keyof Alongside, fits: (one: string) => boolean) =>
      (alongside?.[key] ?? []).flatMap((one, i, all) =>
        fits(one) && all.indexOf(one) === i
          ? []
          : [problem([...at, name, "alongside", key, i], "bad_alongside")],
      );
    return [
      ...wrong("slots", (slot) => slot !== name && Object.hasOwn(slots, slot)),
      ...wrong("options", isList),
      ...wrong("places", (path) => paths.has(path)),
    ];
  });
}

/** What cuts each whole and does not fit the type. */
function wholesProblems(data: unknown, at: readonly PropertyKey[]): DefinitionProblem[] {
  const declared = versionSchema.shape.data.safeParse(data);
  if (!declared.success || !declared.data?.wholes) return [];
  const { slots, wholes } = declared.data;
  return Object.entries(wholes).flatMap(([name, cuts]) =>
    Object.entries(cuts).flatMap(([slot, fields]) => {
      const cut = Object.hasOwn(slots, slot) ? slots[slot] : undefined;
      const fits = cut !== undefined && !cut.roles.includes("measure") && fields <= cut.max;
      return fits ? [] : [problem([...at, name, slot], "bad_whole")];
    }),
  );
}

/** A type that proposes itself has to be able to answer with what its question brings (ADR 0369). */
function startProblems(
  version: Readonly<Record<string, unknown>>,
  frozen: unknown,
  at: readonly PropertyKey[],
): DefinitionProblem[] {
  const declared = versionSchema.shape.starts.safeParse(version.starts);
  if (!declared.success || declared.data === undefined) return [];
  const { question, options = {} } = declared.data;
  const out = Object.entries(options).flatMap(([option, value]) => {
    const asked = askedOption(frozen, option);
    const fits =
      asked?.kind === "boolean"
        ? typeof value === "boolean"
        : asked?.values.some((one) => one === value) === true;
    return fits ? [] : [problem([...at, "options", option], "unknown_start_option")];
  });
  const data = isRecord(version.data)
    ? z.object({ slots: slotsSchema }).safeParse(version.data)
    : null;
  if (data !== null && !data.success) return out;
  const { dates, names, measures } = STARTING_FIELDS[question];
  const needed = Object.values(data?.data.slots ?? {}).filter((slot) => slot.min > 0);
  const least = (role: PageFieldRole) =>
    needed
      .filter((slot) => slot.roles.every((one) => one === role))
      .reduce((sum, slot) => sum + slot.min, 0);
  const takes = (role: PageFieldRole, types: readonly DatasetColumnType[]) =>
    needed.some((slot) => slot.roles.includes(role) && types.some((t) => slot.types.includes(t)));
  const answers =
    needed.every((slot) => slot.goalOf === undefined) &&
    least("dimension") <= dates + names &&
    least("measure") <= measures &&
    takes("measure", ["integer", "decimal", "float"]) &&
    (dates === 0 || takes("dimension", ["date"])) &&
    (names === 0 || takes("dimension", ["text"]));
  return answers ? out : [...out, problem([...at, "question"], "unanswerable_start")];
}

/**
 * The areas come from a list of objects, and the key is a required text with the name pattern: it
 * is what `layout.parent.area` can name. Without the pattern, a tab «Mi pestaña» would pass and
 * could never have children.
 */
function areaOptionFits(frozen: unknown, option: string, key: string): boolean {
  if (!isRecord(frozen) || !isRecord(frozen.properties)) return false;
  const list = frozen.properties[option];
  if (!isRecord(list) || list.type !== "array" || !isRecord(list.items)) return false;
  const item: JsonSchema = list.items;
  if (item.type !== "object" || !isRecord(item.properties)) return false;
  const keySchema = item.properties[key];
  const required = Array.isArray(item.required) ? item.required : [];
  return (
    isRecord(keySchema) &&
    keySchema.type === "string" &&
    keySchema.pattern === PAGE_NAME_PATTERN.source &&
    required.includes(key)
  );
}

// ── Check of a definition ─────────────────────────────────────────────────────────

const VERSION_KEY = /^[1-9]\d*$/;

/** Checks the caps of a version's maps before the schema: Zod cannot say them. */
function mapCaps(version: Record<string, unknown>, at: PropertyKey[]): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  const cap = (value: unknown, path: PropertyKey[], maximum: number) => {
    if (isRecord(value) && Object.keys(value).length > maximum) {
      out.push(problem(path, "too_many", { maximum }));
    }
  };
  const data = version.data;
  if (isRecord(data)) {
    cap(data.slots, [...at, "data", "slots"], PAGE_MAX_SLOTS);
    cap(data.extra, [...at, "data", "extra"], PAGE_MAX_EXTRA_RESULTS);
    if (isRecord(data.extra)) {
      for (const [name, extra] of Object.entries(data.extra)) {
        if (isRecord(extra))
          cap(extra.slots, [...at, "data", "extra", name, "slots"], PAGE_MAX_SLOTS);
      }
    }
  }
  cap(version.events, [...at, "events"], WIDGET_MAX_EVENTS);
  if (isRecord(version.areas))
    cap(version.areas.names, [...at, "areas", "names"], WIDGET_MAX_AREAS);
  cap(version.optionLabels, [...at, "optionLabels"], WIDGET_MAX_OPTION_LABELS);
  cap(version.valueLabels, [...at, "valueLabels"], WIDGET_MAX_OPTION_LABELS);
  if (isRecord(version.valueLabels)) {
    for (const [path, labels] of Object.entries(version.valueLabels)) {
      cap(labels, [...at, "valueLabels", path], WIDGET_MAX_VALUE_LABELS);
    }
  }
  return out;
}

/** What a version valid in shape may still have wrong: minimums over maximums. */
function orderProblems(
  version: z.output<typeof versionSchema>,
  at: PropertyKey[],
): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  const slots = (decl: Record<string, z.output<typeof slotSchema>>, path: PropertyKey[]) => {
    for (const [name, slot] of Object.entries(decl)) {
      if (slot.min > slot.max) {
        out.push(problem([...path, name, "min"], "min_over_max", { maximum: slot.max }));
      }
    }
  };
  if (version.data) {
    slots(version.data.slots, [...at, "data", "slots"]);
    for (const [name, extra] of Object.entries(version.data.extra)) {
      slots(extra.slots, [...at, "data", "extra", name, "slots"]);
    }
  }
  for (const bp of PAGE_BREAKPOINTS) {
    const { min, recommended } = version.size[bp];
    for (const side of ["w", "h"] as const) {
      if (min[side] > recommended[side]) {
        out.push(
          problem([...at, "size", bp, "min", side], "min_over_max", { maximum: recommended[side] }),
        );
      }
    }
  }
  return out;
}

/**
 * Checks a definition against the contract, without running the component load or the conversions.
 * It reads the options schema once: if the author wrote a default value as a function, or an option
 * with a getter, that runs here. It returns the problems with their path inside the definition. The
 * list has no cap: the definition is written by whoever makes the widget, it does not arrive from
 * outside.
 */
export function checkWidgetDefinition(definition: unknown): DefinitionProblem[] {
  return reviewWidgetDefinition(definition).problems;
}

/** A checked version: its declaration as it came out of the check, and the rules of its options. */
export interface ReviewedVersion {
  readonly declaration: Omit<WidgetVersion, "options">;
  readonly optionRules: unknown;
}

/**
 * What checking a definition leaves: its problems and, if it has none, what was checked as data of
 * its own.
 */
export interface WidgetReview {
  readonly problems: DefinitionProblem[];
  readonly reviewed: {
    readonly manifest: WidgetManifest;
    readonly versions: ReadonlyMap<number, ReviewedVersion>;
  } | null;
}

/**
 * Checks a definition like `checkWidgetDefinition`, and returns also what was checked: the manifest
 * and each version as they came out of their schemas, and the rules of each options schema, read
 * once. The registry keeps that and does not read the definition again: what was checked is what
 * validates.
 */
export function reviewWidgetDefinition(definition: unknown): WidgetReview {
  const seen: Seen = { manifest: null, versions: new Map() };
  const problems = reviewInto(definition, seen);
  const { manifest, versions } = seen;
  return { problems, reviewed: problems.length === 0 && manifest ? { manifest, versions } : null };
}

/** What the check leaves as it goes, as it came out of each schema. */
interface Seen {
  manifest: WidgetManifest | null;
  readonly versions: Map<number, ReviewedVersion>;
}

function reviewInto(definition: unknown, seen: Seen): DefinitionProblem[] {
  if (!isRecord(definition)) return [{ path: "", reason: "not_an_object", params: {} }];
  const out: DefinitionProblem[] = [];
  const manifest = widgetManifestSchema.safeParse(definition.manifest);
  if (!manifest.success) {
    out.push(...problemsFromZod(manifest.error.issues, definition, ["manifest"]));
  } else {
    seen.manifest = manifest.data;
  }
  if (typeof definition.load !== "function") out.push(problem(["load"], "not_a_function"));

  const versions = isRecord(definition.versions) ? definition.versions : null;
  if (!versions) {
    out.push({ path: "/versions", reason: "wrong_type", params: { expected: "object" } });
    return out;
  }
  const keys = Object.keys(versions);
  const numbers = keys.filter((k) => VERSION_KEY.test(k)).map(Number);
  const highest = Math.max(0, ...numbers.filter((n) => n <= WIDGET_MAX_VERSION));
  for (const key of keys) {
    const n = Number(key);
    if (!VERSION_KEY.test(key) || n > WIDGET_MAX_VERSION)
      out.push(problem(["versions", key], "version_gap"));
  }
  for (let n = 1; n <= highest; n += 1) {
    if (!Object.hasOwn(versions, String(n)))
      out.push(problem(["versions", String(n)], "version_gap"));
  }
  if (highest === 0) out.push(problem(["versions"], "version_gap"));
  if (manifest.success && manifest.data.version !== highest) {
    out.push(problem(["manifest", "version"], "version_mismatch", { expected: highest }));
  }

  for (const key of keys) {
    const version = versions[key];
    const at: PropertyKey[] = ["versions", key];
    if (!isRecord(version)) {
      out.push({ path: jsonPointer(at), reason: "wrong_type", params: { expected: "object" } });
      continue;
    }
    const caps = mapCaps(version, at);
    out.push(...caps);
    let declaration: Omit<WidgetVersion, "options"> | null = null;
    if (caps.length === 0) {
      const parsed = versionSchema.safeParse(version);
      if (parsed.success) {
        out.push(...orderProblems(parsed.data, at));
        const { options: _options, ...rest } = parsed.data;
        declaration = rest;
      } else out.push(...problemsFromZod(parsed.error.issues, definition, at));
    }
    const options = optionSchemaProblems(version, at);
    out.push(...options.problems);
    if (declaration && VERSION_KEY.test(key)) {
      seen.versions.set(Number(key), { declaration, optionRules: options.rules });
    }
  }

  const upgrades = isRecord(definition.upgrades) ? definition.upgrades : null;
  if (!upgrades) {
    out.push({ path: "/upgrades", reason: "wrong_type", params: { expected: "object" } });
    return out;
  }
  for (let n = 1; n < highest; n += 1) {
    const upgrade = upgrades[String(n)];
    if (upgrade === undefined) out.push(problem(["upgrades", String(n)], "missing_upgrade"));
    else if (typeof upgrade !== "function")
      out.push(problem(["upgrades", String(n)], "not_a_function"));
  }
  for (const key of Object.keys(upgrades)) {
    if (!VERSION_KEY.test(key) || Number(key) >= highest) {
      out.push(problem(["upgrades", key], "unknown_upgrade"));
    }
  }
  return out;
}

/**
 * The areas of a container for these options (already validated), or null if it is not a container.
 */
export function areasOf(version: WidgetVersion, options: unknown): string[] | null {
  const areas = version.areas;
  if (!areas) return null;
  if (areas.kind === "fixed") return Object.keys(areas.names);
  const list = isRecord(options) ? options[areas.option] : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const name = isRecord(item) ? item[areas.key] : undefined;
    return typeof name === "string" ? [name] : [];
  });
}

/**
 * What a type declares, as plain data: the manifest and its current version, with the options
 * schema as JSON Schema (with its default values). The API, the F3 properties panel and the F5
 * agent read it.
 */
export function describeWidget(definition: WidgetDefinition) {
  const version = definition.versions[definition.manifest.version];
  if (!version) throw new Error(`${definition.manifest.type}: no current version`);
  const { options, ...rest } = version;
  // From the schema built from its rules: it runs nothing of the author.
  return {
    manifest: definition.manifest,
    ...rest,
    options: freezeOptions(copyOptionSchema(options)),
  };
}

// ── Name space ─────────────────────────────────────────────────────────────────

/**
 * Where a type comes from: from the catalog, or from outside (a third party or the installation).
 */
export const WIDGET_ORIGINS = ["catalog", "external"] as const;
export type WidgetOrigin = (typeof WIDGET_ORIGINS)[number];

/**
 * The name of an outside type: `x-<author>-<type>`, within the document's pattern. What does not
 * start with `x-` is the catalog's, also what the catalog adds later: an outside type never clashes
 * with a future one of the catalog, and a page saved with one is never read with the other.
 */
export const WIDGET_EXTERNAL_TYPE_PATTERN = /^x-[a-z][a-z0-9]{0,15}-[a-z0-9][a-z0-9-]*$/;

/** The space of a type name, taken from the name alone. */
export function widgetTypeOrigin(type: string): WidgetOrigin {
  return type.startsWith("x-") ? "external" : "catalog";
}

/** Whether it is one of the spaces (`WIDGET_ORIGINS`), even if it arrives from a JSON. */
export function isWidgetOrigin(value: unknown): value is WidgetOrigin {
  return WIDGET_ORIGINS.some((origin) => origin === value);
}

/**
 * Whether the type name is of its space. The registry and the suite check it. A space that is not
 * in the list has no name at all: nothing gets in as from the catalog by default (minor 3).
 */
export function typeNameProblems(type: string, origin: WidgetOrigin): DefinitionProblem[] {
  const fits =
    origin === "external"
      ? WIDGET_EXTERNAL_TYPE_PATTERN.test(type) && WIDGET_TYPE_PATTERN.test(type)
      : origin === "catalog" && !type.startsWith("x-");
  return fits
    ? []
    : [problem(["manifest", "type"], "reserved_type_name", { origin: String(origin) })];
}

// ── Own copy of a definition ─────────────────────────────────────────────────────

/** What the registry keeps of a type: the definition it delivers and what validates, apart. */
export interface WidgetCopy<Component> {
  /**
   * The definition, all frozen. Each read of `options` builds a new schema from the frozen rules:
   * whoever changes it does not change what is validated or what the next one reads.
   */
  readonly definition: WidgetDefinition<Component>;
  /** The options schema of each version, built once from its rules. It does not leave the registry. */
  readonly validators: ReadonlyMap<number, z.ZodType>;
}

/**
 * A copy of its own of an already checked definition (`reviewWidgetDefinition`), made with what was
 * checked and not with the definition again: the manifest and the declarations as they came out of
 * their schemas, frozen, and each options schema built from its frozen rules. The load and the
 * conversions are code: the same functions are kept, in a list that does not change.
 */
export function copyWidgetDefinition<Component>(
  definition: WidgetDefinition<Component>,
  reviewed: NonNullable<WidgetReview["reviewed"]>,
): WidgetCopy<Component> {
  const versions: Record<number, WidgetVersion> = {};
  const validators = new Map<number, z.ZodType>();
  for (const [n, { declaration, optionRules }] of reviewed.versions) {
    const rules = deepFreeze(jsonCopy(optionRules));
    validators.set(n, optionSchemaFromRules(rules));
    // `check` and `says` are code, like the conversions: they are kept as they are.
    const { check, says, ...declared } = declaration;
    const data = deepFreeze(structuredClone(declared));
    versions[n] = Object.freeze({
      ...data,
      ...(check ? { check } : {}),
      ...(says ? { says } : {}),
      get options() {
        return optionSchemaFromRules(rules);
      },
    });
  }
  return {
    definition: Object.freeze({
      manifest: deepFreeze(structuredClone(reviewed.manifest)),
      versions: Object.freeze(versions),
      upgrades: Object.freeze({ ...definition.upgrades }),
      load: definition.load,
    }),
    validators,
  };
}
