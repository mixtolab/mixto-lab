/**
 * What a page names outside itself (ADR 0159): datasets, their columns and parameters, groups,
 * other pages and comparison rules, and the column type each slot of a widget asks for.
 * `validatePage` cannot see it: it lives in the database and in the type registry.
 *
 * They are pure functions: they receive the already validated page and the facts (`PageFacts`) and
 * answer with the problems in the document format (`{ path, reason, params }`, JSON Pointer). A
 * page with any is saved and not published.
 *
 * The app runs them in two parts (ADR 0177): what costs little (`checkPageOutline`) in the process
 * thread, and that of each widget's data (`checkWidgetData`), which the shape engine runs, in the
 * thread group of the shapes (`ShapeRunner.review`). `assembleReferences` joins the two.
 * `checkPageReferences` is all together, without threads.
 */
import {
  type ComparisonRule,
  type DatasetColumn,
  type DatasetDefinition,
  type DocumentProblem,
  formulaPieces,
  groupField,
  jsonPointer,
  type Page,
  type PageModelData,
  type PageModelField,
  type PageShape,
  type PageWidget,
  questionColumns,
  shapeFieldRoles,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelLosses,
  isOwnName,
  lostInQuestion,
  usesComparison,
  validateDataModelQuestion,
  withOwnColumns,
  withOwnLosses,
} from "@mixto/core/data-model";
import { type FormattedColumn, sameMagnitude } from "@mixto/core/format";
import type { ShapedResult } from "@mixto/query";
import type { GoalOf, SlotDeclaration, WidgetRegistry } from "@mixto/widgets";
import { columnFormats } from "./column-formats";
import { calendarDatasetProblems } from "./comparison-calendar";
import {
  checkShape,
  commonValueProblems,
  FORMULA_REASONS,
  type RowFormUse,
  rowFormProblems,
  type ShapeSettings,
  type VariableUse,
} from "./page-shape-check";

export const PAGE_REFERENCE_REASONS = [
  /** The dataset does not exist in the workspace. `params.name` is the page alias. */
  "dataset_not_found",
  /** The dataset has no published version, which is the one pages read. */
  "dataset_not_published",
  /** Its published version saved no columns and the widget names one. */
  "dataset_not_measured",
  /** The column does not exist in the published version of the dataset. `params.name`. */
  "unknown_column",
  /**
   * The source delivers more than one column with that name: it is not known which it is.
   * `params.name`.
   */
  "ambiguous_column",
  /** The dataset does not have that parameter. `params.name`. */
  "unknown_parameter",
  /**
   * A mandatory parameter without a default value that the widget does not deliver. `params.name`.
   */
  "missing_parameter",
  /** `rangeParam` names a parameter that is not a date range. `params.name`, `actual`. */
  "wrong_parameter_type",
  /**
   * The shape engine does not apply the operation to the types of these columns (ADR 0177):
   * `wrong_type`, the type does not serve a measure, a calculated one, a filter or the order.
   * `params.name`; in a filter, `actual` and `variable`.
   */
  "wrong_type",
  /** The value of a filter is not of its column's type. The same `params`. */
  "invalid_value",
  /** The shape would deliver two fields with the same name. `params.name`. */
  "duplicate_field",
  /** Why a formula cannot be calculated with these columns (ADR 0274). `params.name`: its field. */
  ...FORMULA_REASONS,
  /**
   * The check did not finish within its caps: it is not known whether the page can be seen, so it
   * is not published. `params.limit` (`time`, `memory` or `rows`) and `max`. On creating and
   * saving, also if the thread group could not check: `limit: "unavailable"` and `cause`, the
   * group's reason.
   */
  "review_incomplete",
  /** The engine rejects the shape and it could not be said in which part. `params.problem`. */
  "shape_not_applicable",
  /** The column compared against is not a number. `params.name`. */
  "against_not_numeric",
  /** The shape delivers no other numeric measure to compare. */
  "nothing_to_compare",
  /**
   * Against another period (ADR 0177), what the comparison engine rejects without rows:
   * `range_param_missing`, the dataset has no date range parameter to shift;
   * `range_param_ambiguous`, it has more than one and `rangeParam` does not say which
   * (`params.names`).
   */
  "range_param_missing",
  "range_param_ambiguous",
  /** A shape filter on a date would clip the other period. `params.field`. */
  "date_filter_not_comparable",
  /** More than one date dimension: it is not known which one is shifted. `params.names`. */
  "date_dimension_ambiguous",
  /**
   * It groups by a date and the range does not say which column it filters (`column: null`).
   * `params.name`.
   */
  "date_dimension_unproven",
  /** It groups by a date that is not the range column. `params.name` and `column`. */
  "date_dimension_not_range",
  /**
   * The variable filters columns without any value in common (ADR 0177). The path is that of the
   * first filter that does not admit what the previous ones admit. `params.variable`, `name` and
   * `actual`.
   */
  "no_common_value",
  /** The slot does not accept the column type. `params.expected`, `actual`, `name`. */
  "wrong_column_type",
  /**
   * A goal is in another currency or unit than its value: there is no figure to say of the two
   * (ADR 0324). `params.name`, the goal field; `against`, the value field.
   */
  "goal_other_magnitude",
  /** The group does not exist in the workspace. `params.id`. */
  "unknown_group",
  /** The model does not exist in the workspace. `params.name` is the page alias. */
  "model_not_found",
  /** The model has no published version, which is the one that answers pages. */
  "model_not_published",
  /**
   * The widget question does not fit what is published of the model (ADR 0246). `params.problem` is
   * the reason of the question contract and `params.name`, what it names, if it names something.
   */
  "model_question",
  /**
   * The model has what the widget asks for, and one of its datasets no longer brings the column it
   * comes from (ADR 0358). `params.name`, the metric or the cut; `column`, if one is missing.
   */
  "model_field_lost",
  /** The page of `open_page` does not exist in the workspace. `params.id`. */
  "unknown_page",
  /** The target page does not have that variable. `params.name`. */
  "unknown_target_variable",
  /** There is no comparison rule with that name. `params.name`. */
  "unknown_comparison_rule",
  /**
   * The calendar of the rule does not serve (ADR 0162). `params.name` is the rule; `calendar`, why
   * (`calendar_not_found`, `calendar_not_published`, `calendar_not_measured` or `calendar_column`,
   * the last one with `column` and `problem`).
   */
  "broken_comparison_calendar",
] as const;
export type PageReferenceReason = (typeof PAGE_REFERENCE_REASONS)[number];
export type PageReferenceProblem = DocumentProblem<string>;

export interface DatasetFacts {
  /** The definition of the published version, or null if none is published. */
  readonly published: DatasetDefinition | null;
}

export interface TargetPageFacts {
  /**
   * The variables of the published version of the target page, or null if it has none yet: then
   * their names cannot be checked (ADR 0159).
   */
  readonly variables: ReadonlySet<string> | null;
}

export interface PageFacts {
  /** By dataset id. One that is not here does not exist in the workspace. */
  readonly datasets: ReadonlyMap<string, DatasetFacts>;
  /**
   * By model id, what is published (`null` if nothing), and what of it no longer fits its datasets.
   * One that is not here does not exist.
   */
  readonly models: ReadonlyMap<
    string,
    { readonly published: DataModel | null; readonly losses?: DataModelLosses }
  >;
  readonly groups: ReadonlySet<string>;
  /** By page id. */
  readonly pages: ReadonlyMap<string, TargetPageFacts>;
  /** The workspace comparison rules the page names, by name. */
  readonly comparisonRules: ReadonlyMap<string, ComparisonRule>;
  /** The language and zone of the workspace: the shape engine asks for them. */
  readonly settings: ShapeSettings;
}

type Params = PageReferenceProblem["params"];
type Add = (path: readonly PropertyKey[], reason: PageReferenceReason, params?: Params) => void;

/** The rule exists and, if it is a calendar one, its dataset serves. */
function checkRule(name: string, path: PropertyKey[], facts: PageFacts, add: Add): void {
  if (!facts.comparisonRules.has(name)) {
    add(path, "unknown_comparison_rule", { name });
    return;
  }
  const alignment = facts.comparisonRules.get(name)?.alignment;
  if (alignment?.kind !== "calendar") return;
  const calendar = facts.datasets.get(alignment.datasetId);
  for (const problem of calendarDatasetProblems(alignment, calendar)) {
    add(path, "broken_comparison_calendar", {
      name,
      calendar: problem.reason,
      ...problem.params,
    });
  }
}

type Slots = Readonly<Record<string, SlotDeclaration>>;
/** Of what a type declares about its data, what this check looks at. */
export interface DeclaredData {
  readonly slots: Slots;
  readonly extra: Readonly<Record<string, { readonly slots: Slots }>>;
}

type Data = NonNullable<PageWidget["data"]>;
type Result = Pick<Data, "shape" | "slots" | "compare">;
type FieldRef = Data["slots"][string][number];

interface Columns {
  readonly byName: ReadonlyMap<string, DatasetColumn>;
  readonly repeated: ReadonlySet<string>;
}

function columnsOf(definition: DatasetDefinition): Columns {
  const byName = new Map<string, DatasetColumn>();
  const repeated = new Set<string>();
  for (const column of definition.columns) {
    if (byName.has(column.name)) repeated.add(column.name);
    else byName.set(column.name, column);
  }
  return { byName, repeated };
}

/**
 * The shape delivers fields of its own only if it groups or measures; if not, they are the columns.
 */
const knowsFields = (shape: PageShape | undefined): boolean => shapeFieldRoles(shape) !== null;

/** The `{ kind: "field", field }` fields of a widget's options, with their path. */
function optionFields(
  value: unknown,
  path: PropertyKey[],
  out: { path: PropertyKey[]; field: string }[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      optionFields(item, [...path, i], out);
    });
    return;
  }
  if (value === null || typeof value !== "object") return;
  const entries = Object.entries(value);
  const record = Object.fromEntries(entries);
  if (entries.length === 2 && record.kind === "field" && typeof record.field === "string") {
    out.push({ path: [...path, "field"], field: record.field });
    return;
  }
  for (const [key, item] of entries) optionFields(item, [...path, key], out);
}

/** The fields of the main result the widget reads outside its slots, with their path. */
function widgetFields(
  widget: PageWidget,
  at: PropertyKey[],
): { path: PropertyKey[]; field: string }[] {
  const out: { path: PropertyKey[]; field: string }[] = [];
  widget.interactions?.forEach((action, k) => {
    const path = [...at, "interactions", k];
    if (action.action === "set_variable" && action.from) {
      out.push({ path: [...path, "from", "field"], field: action.from.field });
    }
    if (action.action === "open_page") {
      for (const [key, value] of Object.entries(action.pass)) {
        if (value.kind === "point") {
          out.push({ path: [...path, "pass", key, "field"], field: value.field });
        }
      }
    }
  });
  optionFields(widget.options, [...at, "options"], out);
  return out;
}

/** The names the shape delivers: its own if it groups or measures; if not, the columns. */
function outputNames(shape: PageShape | undefined, columns: Columns): ReadonlySet<string> {
  const own = knowsFields(shape)
    ? [...(shape?.groupBy?.map(groupField) ?? []), ...(shape?.measures?.map((m) => m.name) ?? [])]
    : [...columns.byName.keys()];
  return new Set([...own, ...(shape?.calculated?.map((c) => c.name) ?? [])]);
}

/** The fields a result names and that have to be dataset columns. */
function checkResultColumns(
  page: Page,
  result: Result,
  at: PropertyKey[],
  column: (name: string, path: PropertyKey[], extra?: Params) => void,
): void {
  const shape = result.shape;
  // The input columns, always.
  shape?.filters?.forEach((f, i) => {
    column(f.field, [...at, "shape", "filters", i, "field"]);
  });
  shape?.groupBy?.forEach((entry, i) => {
    const own = typeof entry === "string" ? [] : ["field"];
    column(groupField(entry), [...at, "shape", "groupBy", i, ...own]);
  });
  shape?.measures?.forEach((m, i) => {
    if (m.agg !== "count_rows") column(m.field, [...at, "shape", "measures", i, "field"]);
  });
  // The columns of a formula are always the dataset's; the shape fields it uses it names with another
  // node, and those `validatePage` already checked.
  shape?.calculated?.forEach((c, i) => {
    if (c.op !== "formula") return;
    for (const { node, path } of formulaPieces(c.formula)) {
      if (node.kind === "column") {
        column(node.name, [...at, "shape", "calculated", i, "formula", ...path]);
      }
    }
  });
  // With `groupBy` or `measures`, the rest was already checked by `validatePage` against the shape.
  if (knowsFields(shape)) return;

  const earlier = new Set<string>();
  const output = (name: string, path: PropertyKey[], extra?: Params) => {
    if (!earlier.has(name)) column(name, path, extra);
  };
  shape?.calculated?.forEach((c, i) => {
    const path = [...at, "shape", "calculated", i];
    if (c.op === "ratio") {
      output(c.numerator, [...path, "numerator"]);
      output(c.denominator, [...path, "denominator"]);
    } else if (c.op !== "formula") output(c.field, [...path, "field"]);
    earlier.add(c.name);
  });
  const reference = (ref: FieldRef, path: PropertyKey[]) => {
    if (typeof ref === "string") {
      output(ref, path);
      return;
    }
    const variable = page.variables[ref.name];
    if (variable?.type !== "field") return;
    for (const choice of variable.choices) output(choice.field, path, { variable: ref.name });
  };
  shape?.sort?.forEach((s, i) => {
    reference(s.field, [...at, "shape", "sort", i, "field"]);
  });
  for (const [slot, fields] of Object.entries(result.slots)) {
    fields.forEach((ref, i) => {
      reference(ref, [...at, "slots", slot, i]);
    });
  }
  if (result.compare?.against.kind === "measure") {
    output(result.compare.against.field, [...at, "compare", "against", "field"]);
  }
}

/** The type that reaches each slot is the one the engine delivers, with each possible candidate. */
function checkSlotTypes(
  result: Result,
  declared: Slots,
  at: PropertyKey[],
  applied: readonly ShapedResult[],
  add: Add,
): void {
  for (const [name, fields] of Object.entries(result.slots)) {
    // With `hasOwn`: a name like `constructor` cannot find what is inherited.
    const slot = Object.hasOwn(declared, name) ? declared[name] : undefined;
    if (!slot) continue;
    fields.forEach((_, i) => {
      for (const shaped of applied) {
        const field = shaped.slots[name]?.[i];
        const actual = shaped.columns.find((c) => c.name === field)?.type;
        if (field !== undefined && actual !== undefined && !slot.types.includes(actual)) {
          add([...at, "slots", name, i], "wrong_column_type", {
            name: field,
            expected: [...slot.types],
            actual,
          });
          return;
        }
      }
    });
  }
}

/** The pairs of fields, value and goal, a slot declares, with the position of the goal. */
function goalPairs(
  goalOf: GoalOf,
  goals: readonly string[],
  values: readonly string[],
  options: unknown,
): { value: string; goal: string; at: number }[] {
  const pair = (value: string | undefined, at: number) => {
    const goal = goals[at];
    return value === undefined || goal === undefined ? [] : [{ value, goal, at }];
  };
  const { chosen } = goalOf;
  if (chosen === undefined) return goals.flatMap((_, at) => pair(values[at], at));
  // The options as saved: one that is not there is not a chosen pair.
  const list = isRecord(options) ? options[chosen.option] : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown, i) => {
    if (!isRecord(item)) return [];
    const at = item[chosen.key];
    const holds = Object.entries(chosen.where).every(([key, value]) => item[key] === value);
    return holds && typeof at === "number" ? pair(values[i], at) : [];
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * A goal in another currency or unit than its value is not published (ADR 0324). The settings are
 * those the result will carry on screen.
 */
function checkGoals(
  result: Result,
  declared: Slots,
  at: PropertyKey[],
  applied: readonly ShapedResult[],
  definition: DatasetDefinition,
  options: unknown,
  keep: readonly string[],
  currency: string,
  add: Add,
): void {
  for (const [name, slot] of Object.entries(declared)) {
    const { goalOf } = slot;
    if (goalOf === undefined) continue;
    const said = new Set<number>();
    for (const shaped of applied) {
      const formats = columnFormats(
        { shape: result.shape, slots: result.slots, keep },
        definition.columns,
        shaped.columns,
      );
      const column = (field: string): FormattedColumn | undefined => {
        const found = formats.get(field);
        const type = shaped.columns.find((c) => c.name === field)?.type;
        if (found === undefined || type === undefined) return undefined;
        return {
          type,
          format: found.format ?? undefined,
          currency: found.currency ?? undefined,
          unit: found.unit ?? undefined,
        };
      };
      const pairs = goalPairs(
        goalOf,
        shaped.slots[name] ?? [],
        shaped.slots[goalOf.slot] ?? [],
        options,
      );
      for (const found of pairs) {
        if (said.has(found.at)) continue;
        if (sameMagnitude([column(found.value), column(found.goal)], currency)) continue;
        said.add(found.at);
        add([...at, "slots", name, found.at], "goal_other_magnitude", {
          name: found.goal,
          against: found.value,
        });
      }
    }
  }
}

function checkData(
  page: Page,
  widget: PageWidget,
  data: Data,
  at: PropertyKey[],
  facts: PageFacts,
  declared: DeclaredData | undefined,
  add: Add,
  crossing: Crossing,
): void {
  const id = page.datasets[data.dataset]?.id;
  const definition = id === undefined ? null : (facts.datasets.get(id)?.published ?? null);
  // A missing or unpublished dataset was already said in `/datasets`.
  if (!definition) return;
  const dataAt = [...at, "data"];

  const parameters = new Map(definition.parameters.map((p) => [p.name, p]));
  for (const name of Object.keys(data.params)) {
    if (!parameters.has(name)) add([...dataAt, "params", name], "unknown_parameter", { name });
  }
  for (const p of definition.parameters) {
    if (p.required && p.default === null && !Object.hasOwn(data.params, p.name)) {
      add([...dataAt, "params", p.name], "missing_parameter", { name: p.name });
    }
  }

  const results: [Result, PropertyKey[], string | null][] = [[data, dataAt, null]];
  for (const [name, extra] of Object.entries(data.extra ?? {})) {
    results.push([extra, [...dataAt, "extra", name], name]);
  }
  const columns = columnsOf(definition);
  let unmeasured = false;
  for (const [result, resultAt, extraName] of results) {
    const range = result.compare?.rangeParam;
    if (range !== undefined) {
      const found = parameters.get(range);
      const path = [...resultAt, "compare", "rangeParam"];
      if (!found) add(path, "unknown_parameter", { name: range });
      else if (found.type !== "date_range") {
        add(path, "wrong_parameter_type", { name: range, actual: found.type });
      }
    }
    const against = result.compare?.against;
    if (against?.kind === "rule") {
      checkRule(against.name, [...resultAt, "compare", "against", "name"], facts, add);
    }

    // With an unresolved column, what the engine says would repeat that problem.
    let resolved = definition.columns.length > 0;
    const column = (name: string, path: PropertyKey[], extra: Params = {}) => {
      const reason =
        definition.columns.length === 0
          ? null
          : columns.repeated.has(name)
            ? "ambiguous_column"
            : columns.byName.has(name)
              ? undefined
              : "unknown_column";
      if (reason === undefined) return;
      resolved = false;
      if (reason === null) unmeasured = true;
      else add(path, reason, { name, ...extra });
    };
    checkResultColumns(page, result, resultAt, column);
    // The chosen point and the `options` fields read the main result.
    const read = extraName === null ? widgetFields(widget, at) : [];
    if (!knowsFields(result.shape)) {
      const calculated = new Set(result.shape?.calculated?.map((c) => c.name));
      for (const found of read) {
        if (!calculated.has(found.field)) column(found.field, found.path);
      }
    }
    const slots =
      extraName === null
        ? declared?.slots
        : declared && Object.hasOwn(declared.extra, extraName)
          ? declared.extra[extraName]?.slots
          : undefined;
    if (!resolved) continue;
    // What travels besides the slots (ADR 0160), of what the shape can deliver.
    const delivered = outputNames(result.shape, columns);
    const keep = read.map((found) => found.field).filter((field) => delivered.has(field));
    const checked = checkShape(
      page,
      result,
      {
        columns: definition.columns,
        parameters: definition.parameters,
        settings: facts.settings,
        keep,
      },
      resultAt,
    );
    crossing.uses.push(...checked.uses);
    if (id !== undefined) {
      crossing.rowForms.push(...checked.rowForms.map((use) => ({ ...use, dataset: id })));
    }
    for (const problem of checked.problems) add(problem.path, problem.reason, problem.params);
    if (!slots) continue;
    checkSlotTypes(result, slots, resultAt, checked.applied, add);
    checkGoals(
      result,
      slots,
      resultAt,
      checked.applied,
      definition,
      widget.options,
      keep,
      facts.settings.currency,
      add,
    );
  }
  if (unmeasured) add([...dataAt, "dataset"], "dataset_not_measured", { name: data.dataset });
}

function collector(): { problems: PageReferenceProblem[]; add: Add } {
  const problems: PageReferenceProblem[] = [];
  const add: Add = (path, reason, params = {}) => {
    problems.push({ path: jsonPointer(path), reason, params });
  };
  return { problems, add };
}

/** A widget with data and the slots its type declares. Only data: it travels to a thread. */
export interface WidgetDataTask {
  readonly index: number;
  readonly declared: DeclaredData | undefined;
}

export interface WidgetDataCheck {
  readonly problems: readonly PageReferenceProblem[];
  readonly uses: readonly VariableUse[];
  /** The filters on a `datetime`, with their dataset id: they are crossed over the whole page. */
  readonly rowForms: readonly DatasetRowForm[];
}

export type DatasetRowForm = RowFormUse & { readonly dataset: string };

/** What is crossed between widgets and results: `assembleReferences` joins it. */
interface Crossing {
  readonly uses: VariableUse[];
  readonly rowForms: DatasetRowForm[];
}

/**
 * What a measure of a model is in, as far as its definition says it without reading anything; what
 * it takes from a column is only known on calculating, and the widget looks at it again then.
 */
function measureColumn(
  model: DataModel,
  name: string,
  chosen: string | null,
  workspaceCurrency: string,
): FormattedColumn | undefined {
  const measure = Object.hasOwn(model.measures, name) ? model.measures[name] : undefined;
  const format = measure?.format;
  if (format?.kind === "number" && format.unit !== undefined) {
    return { type: "decimal", format: "number", unit: format.unit };
  }
  // That of a formula does not name its currency: it comes from what the formula uses.
  if (format?.kind !== "currency" || !("currency" in format)) return undefined;
  const { currency } = format;
  const code =
    chosen ??
    (currency.kind === "fixed"
      ? currency.currency
      : currency.kind === "workspace"
        ? workspaceCurrency
        : null);
  return code === null ? undefined : { type: "decimal", format: "currency", currency: code };
}

/** The same rule as `checkGoals`, for a widget that asks a model. */
function checkModelGoals(
  page: Page,
  widget: PageWidget,
  declared: Slots,
  at: PropertyKey[],
  facts: PageFacts,
  add: Add,
): void {
  const data = widget.modelData;
  if (data === undefined) return;
  const id = page.models[data.model]?.id;
  const model = id === undefined ? null : facts.models.get(id)?.published;
  if (!model) return;
  const { currency } = facts.settings;
  const wider = withOwnColumns(model, questionColumns(page, data));
  const column = (field: string) => measureColumn(wider, field, data.currency ?? null, currency);
  const fields = (slot: string) => (data.slots[slot] ?? []).map((ref) => startingField(page, ref));
  for (const [name, { goalOf }] of Object.entries(declared)) {
    if (goalOf === undefined) continue;
    const pairs = goalPairs(goalOf, fields(name), fields(goalOf.slot), widget.options);
    for (const found of pairs) {
      if (sameMagnitude([column(found.value), column(found.goal)], currency)) continue;
      add([...at, "slots", name, found.at], "goal_other_magnitude", {
        name: found.goal,
        against: found.value,
      });
    }
  }
}

/**
 * The widgets with data, and those of a model that have a goal to check. From the type registry
 * only the slots are taken: the rest are functions.
 */
export function widgetDataTasks(page: Page, registry: WidgetRegistry): WidgetDataTask[] {
  return page.widgets.flatMap((widget, index) => {
    if (!widget.data && !widget.modelData) return [];
    const data = registry.get(widget.type)?.versions[widget.typeVersion]?.data;
    const declared: DeclaredData | undefined = data
      ? {
          slots: data.slots,
          extra: Object.fromEntries(
            Object.entries(data.extra).map(([name, extra]) => [name, { slots: extra.slots }]),
          ),
        }
      : undefined;
    const goals = Object.values(declared?.slots ?? {}).some((slot) => slot.goalOf !== undefined);
    return widget.data || goals ? [{ index, declared }] : [];
  });
}

/** The data of a widget against its dataset. It is what costs: it runs the shape engine. */
export function checkWidgetData(
  page: Page,
  facts: PageFacts,
  { index, declared }: WidgetDataTask,
): WidgetDataCheck {
  const widget = page.widgets[index];
  const { problems, add } = collector();
  const crossing: Crossing = { uses: [], rowForms: [] };
  if (widget?.data) {
    checkData(page, widget, widget.data, ["widgets", index], facts, declared, add, crossing);
  }
  if (widget?.modelData && declared) {
    const at = ["widgets", index, "modelData"];
    checkModelGoals(page, widget, declared.slots, at, facts, add);
  }
  return { problems, ...crossing };
}

export interface PageOutline {
  /** The datasets and the variables. */
  readonly head: readonly PageReferenceProblem[];
  /** Per widget: its groups and the pages it opens. */
  readonly widgets: readonly (readonly PageReferenceProblem[])[];
}

/** What a place shows before anyone chooses anything: what it names, or what its variable starts with. */
function startingField(page: Page, ref: PageModelField): string {
  if (typeof ref === "string") return ref;
  const variable = Object.hasOwn(page.variables, ref.name) ? page.variables[ref.name] : undefined;
  return variable?.type === "field" ? variable.default : "";
}

/** The orders of a widget, once per measure a variable can put in them: it has to be able to go by any. */
function everyOrder(page: Page, { sort = [] }: PageModelData) {
  const places = sort.map(({ field: ref, ...how }) => {
    const variable = typeof ref === "string" ? undefined : page.variables[ref.name];
    const choices = variable?.type === "field" ? variable.choices.map((one) => one.field) : [];
    return { how, fields: typeof ref === "string" ? [ref] : choices };
  });
  const times = Math.max(1, ...places.map(({ fields }) => fields.length));
  return Array.from({ length: times }, (_, turn) => {
    const orders = places.flatMap(({ how, fields }) => {
      const field = fields[Math.min(turn, fields.length - 1)];
      return field === undefined ? [] : [{ ...how, field }];
    });
    // Two may end up going by the same one: the first says it, as when they are asked for.
    const keyOf = ({ field, part }: (typeof orders)[number]) => `${field} ${part ?? ""}`;
    return orders.filter((one, i) => orders.findIndex((o) => keyOf(o) === keyOf(one)) === i);
  });
}

/**
 * The sets a widget looks at before anyone chooses anything: those it names, and the one its variable
 * starts with. The choices of a control belong to its widget, and the engine checks the one chosen.
 */
function setNames(page: Page, { sets = [] }: PageModelData): string[] {
  const names = sets.flatMap((set) => {
    if (set.kind === "value") return [set.value];
    const variable = Object.hasOwn(page.variables, set.name) ? page.variables[set.name] : undefined;
    return variable?.type === "choice" && variable.default ? [variable.default] : [];
  });
  return [...new Set(names)];
}

/** The widget question against what is published of the model: that it names what the model has. */
function checkModelData(
  page: Page,
  widget: PageWidget,
  at: PropertyKey[],
  facts: PageFacts,
  add: Add,
): void {
  const data = widget.modelData;
  if (data === undefined) return;
  const id = page.models[data.model]?.id;
  const found = id === undefined ? undefined : facts.models.get(id);
  const model = found?.published;
  // What is missing from the model was already said in `models`.
  if (id === undefined || !model) return;
  const columns = questionColumns(page, data);
  const wider = withOwnColumns(model, columns);
  if (found.losses !== undefined) {
    const published = new Map(
      [...facts.datasets].flatMap(([key, one]) =>
        one.published ? [[key, one.published] as const] : [],
      ),
    );
    const { currency } = facts.settings;
    const losses = withOwnLosses(model, found.losses, columns, published, currency);
    const lost = lostInQuestion(wider, losses, {
      measures: data.measures,
      by: data.by ?? [],
      filters: data.filters ?? [],
      relations: data.relations ?? [],
      sets: setNames(page, data),
    });
    for (const { label, column } of lost) {
      add(at, "model_field_lost", { name: label, ...(column === null ? {} : { column }) });
    }
  }
  // A metric that looks at another period would come out empty in a widget that is not compared with
  // one. With a variable, whoever looks can choose not to compare: there it arrives empty and says so.
  const against = data.compare?.against.kind;
  const comparesPeriods = against !== undefined && against !== "measure";
  for (const key of ["compare", "setsPeriod"] as const) {
    const named = data[key]?.against;
    if (named?.kind === "rule") checkRule(named.name, [...at, key, "against", "name"], facts, add);
  }
  for (const name of comparesPeriods ? [] : data.measures) {
    if (Object.hasOwn(wider.measures, name) && usesComparison(wider, name)) {
      const said = isOwnName(name) ? wider.measures[name]?.label : undefined;
      add(at, "model_question", { problem: "comparison_required", name: said ?? name });
    }
  }
  const question = {
    model: id,
    columns: columns ?? {},
    measures: data.measures,
    by: data.by ?? [],
    // The value of a variable is not known yet: of that filter only what it names is checked.
    filters: (data.filters ?? []).map((filter) =>
      "value" in filter && filter.value.kind === "value"
        ? { field: filter.field, op: filter.op, value: filter.value.value }
        : { field: filter.field, op: "is_null" },
    ),
    relations: data.relations ?? [],
    sets: setNames(page, data),
    currency: data.currency ?? null,
    // Which one does not matter: every period asks the same of the model.
    compare: comparesPeriods ? { kind: "previous_period" } : null,
    setsPeriod: data.setsPeriod ? { against: { kind: "previous_period" } } : null,
    limit: data.limit ?? null,
  };
  const problems = everyOrder(page, data).flatMap((sort) => {
    const checked = validateDataModelQuestion({ ...question, sort }, model);
    return checked.ok ? [] : checked.problems;
  });
  // What is wrong with the rest of the question is wrong in every order.
  const said = new Map(problems.map((one) => [JSON.stringify([one.reason, one.params]), one]));
  for (const problem of said.values()) {
    const { name: named } = problem.params;
    // What the page brings is known by its name on screen, not by the one that starts with `_`.
    const name =
      typeof named === "string" && isOwnName(named)
        ? ((wider.measures[named] ?? wider.dimensions[named])?.label ?? named)
        : named;
    add(at, "model_question", {
      problem: problem.reason,
      ...(name === undefined ? {} : { name }),
    });
  }
}

/** What does not look at the data of any widget. */
export function checkPageOutline(page: Page, facts: PageFacts): PageOutline {
  const head = collector();
  for (const [alias, { id }] of Object.entries(page.datasets)) {
    const found = facts.datasets.get(id);
    const path = ["datasets", alias, "id"];
    if (!found) head.add(path, "dataset_not_found", { name: alias });
    else if (!found.published) head.add(path, "dataset_not_published", { name: alias });
  }
  for (const [alias, { id }] of Object.entries(page.models)) {
    const found = facts.models.get(id);
    const path = ["models", alias, "id"];
    if (!found) head.add(path, "model_not_found", { name: alias });
    else if (!found.published) head.add(path, "model_not_published", { name: alias });
  }
  for (const [name, variable] of Object.entries(page.variables)) {
    if (variable.type === "comparison" && variable.default?.kind === "rule") {
      checkRule(variable.default.name, ["variables", name, "default", "name"], facts, head.add);
    }
  }
  const widgets = page.widgets.map((widget, i) => {
    const { problems, add } = collector();
    const at: PropertyKey[] = ["widgets", i];
    widget.visibleWhen?.forEach((condition, j) => {
      if (condition.kind !== "group") return;
      condition.groups.forEach((id, k) => {
        if (!facts.groups.has(id))
          add([...at, "visibleWhen", j, "groups", k], "unknown_group", { id });
      });
    });
    checkModelData(page, widget, [...at, "modelData"], facts, add);
    widget.interactions?.forEach((action, k) => {
      if (action.action !== "open_page") return;
      const path = [...at, "interactions", k];
      const target = facts.pages.get(action.page);
      if (!target) {
        add([...path, "page"], "unknown_page", { id: action.page });
        return;
      }
      for (const name of Object.keys(action.pass)) {
        if (target.variables && !target.variables.has(name)) {
          add([...path, "pass", name], "unknown_target_variable", { name });
        }
      }
    });
    return problems;
  });
  return { head: head.problems, widgets };
}

/**
 * Joins the two parts in document order and checks what crosses widgets: the variables that filter
 * in more than one place and the filters on the same `datetime` column, which delivers a single row
 * form on the whole page. `data` goes by widget position and has to bring them all.
 */
export function assembleReferences(
  outline: PageOutline,
  data: ReadonlyMap<number, WidgetDataCheck>,
): PageReferenceProblem[] {
  const out = [...outline.head];
  const uses: VariableUse[] = [];
  const rowForms: DatasetRowForm[] = [];
  outline.widgets.forEach((own, i) => {
    out.push(...own);
    const checked = data.get(i);
    out.push(...(checked?.problems ?? []));
    uses.push(...(checked?.uses ?? []));
    rowForms.push(...(checked?.rowForms ?? []));
  });
  const { problems, add } = collector();
  for (const problem of rowFormProblems(rowForms)) {
    add(problem.path, problem.reason, problem.params);
  }
  for (const problem of commonValueProblems(uses)) {
    add(problem.path, problem.reason, problem.params);
  }
  out.push(...problems);
  return out;
}

export function checkPageReferences(
  page: Page,
  facts: PageFacts,
  registry: WidgetRegistry,
): PageReferenceProblem[] {
  return assembleReferences(
    checkPageOutline(page, facts),
    new Map(
      widgetDataTasks(page, registry).map((task) => [
        task.index,
        checkWidgetData(page, facts, task),
      ]),
    ),
  );
}
