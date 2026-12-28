/**
 * Lo que una página nombra fuera de sí misma (ADR 0159): datasets, sus columnas y parámetros,
 * grupos, otras páginas y reglas de comparación, y el tipo de columna que pide cada ranura de un
 * widget. `validatePage` no puede verlo: vive en la base y en el registro de tipos.
 *
 * Son funciones puras: reciben la página ya validada y los hechos (`PageFacts`) y responden con los
 * problemas en el formato del documento (`{ path, reason, params }`, JSON Pointer). Una página con
 * alguno se guarda y no se publica.
 *
 * La app las corre en dos partes (ADR 0177): lo que cuesta poco (`checkPageOutline`) en el hilo del
 * proceso, y lo de los datos de cada widget (`checkWidgetData`), que corre el motor de forma, en el
 * grupo de hilos de las formas (`ShapeRunner.review`). `assembleReferences` junta las dos.
 * `checkPageReferences` es todo junto, sin hilos.
 */
import {
  type ComparisonRule,
  type DatasetColumn,
  type DatasetDefinition,
  type DocumentProblem,
  formulaPieces,
  jsonPointer,
  type Page,
  type PageShape,
  type PageWidget,
  shapeFieldRoles,
} from "@mixto/core";
import { type DataModel, usesComparison, validateDataModelQuestion } from "@mixto/core/data-model";
import type { ShapedResult } from "@mixto/query";
import type { SlotDeclaration, WidgetRegistry } from "@mixto/widgets";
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
  /** El dataset no existe en el espacio. `params.name` es el alias de la página. */
  "dataset_not_found",
  /** El dataset no tiene versión publicada, que es la que leen las páginas. */
  "dataset_not_published",
  /** Su versión publicada no guardó columnas y el widget nombra alguna. */
  "dataset_not_measured",
  /** La columna no existe en la versión publicada del dataset. `params.name`. */
  "unknown_column",
  /** La fuente entrega más de una columna con ese nombre: no se sabe cuál es. `params.name`. */
  "ambiguous_column",
  /** El dataset no tiene ese parámetro. `params.name`. */
  "unknown_parameter",
  /** Un parámetro obligatorio y sin valor por defecto que el widget no entrega. `params.name`. */
  "missing_parameter",
  /** `rangeParam` nombra un parámetro que no es un rango de fechas. `params.name`, `actual`. */
  "wrong_parameter_type",
  /**
   * El motor de forma no aplica la operación a los tipos de estas columnas (ADR 0177):
   * `wrong_type`, el tipo no sirve a una medida, un calculado, un filtro o el orden. `params.name`;
   * en un filtro, `actual` y `variable`.
   */
  "wrong_type",
  /** El valor de un filtro no es del tipo de su columna. Los mismos `params`. */
  "invalid_value",
  /** La forma entregaría dos campos con el mismo nombre. `params.name`. */
  "duplicate_field",
  /** Por qué una fórmula no se puede calcular con estas columnas (ADR 0274). `params.name`: su campo. */
  ...FORMULA_REASONS,
  /**
   * La revisión no terminó dentro de sus topes: no se sabe si la página se puede ver, así que no se
   * publica. `params.limit` (`time`, `memory` o `rows`) y `max`. Al crear y guardar, también si el
   * grupo de hilos no pudo revisar: `limit: "unavailable"` y `cause`, la razón del grupo.
   */
  "review_incomplete",
  /** El motor rechaza la forma y no se pudo decir en qué parte. `params.problem`. */
  "shape_not_applicable",
  /** La columna contra la que se compara no es un número. `params.name`. */
  "against_not_numeric",
  /** La forma no entrega ninguna otra medida numérica que comparar. */
  "nothing_to_compare",
  /**
   * Contra otro período (ADR 0177), lo que el motor de comparación rechaza sin filas:
   * `range_param_missing`, el dataset no tiene ningún parámetro de rango de fechas que desplazar;
   * `range_param_ambiguous`, tiene más de uno y `rangeParam` no dice cuál (`params.names`).
   */
  "range_param_missing",
  "range_param_ambiguous",
  /** Un filtro de la forma sobre una fecha recortaría el otro período. `params.field`. */
  "date_filter_not_comparable",
  /** Más de una dimensión de fecha: no se sabe cuál se desplaza. `params.names`. */
  "date_dimension_ambiguous",
  /** Agrupa por una fecha y el rango no dice qué columna filtra (`column: null`). `params.name`. */
  "date_dimension_unproven",
  /** Agrupa por una fecha que no es la columna del rango. `params.name` y `column`. */
  "date_dimension_not_range",
  /**
   * La variable filtra columnas sin ningún valor en común (ADR 0177). La ruta es la del primer
   * filtro que no admite lo que admiten los anteriores. `params.variable`, `name` y `actual`.
   */
  "no_common_value",
  /** La ranura no acepta el tipo de la columna. `params.expected`, `actual`, `name`. */
  "wrong_column_type",
  /** El grupo no existe en el espacio. `params.id`. */
  "unknown_group",
  /** El modelo no existe en el espacio. `params.name` es el alias de la página. */
  "model_not_found",
  /** El modelo no tiene versión publicada, que es la que responde a las páginas. */
  "model_not_published",
  /**
   * La pregunta del widget no calza con lo publicado del modelo (ADR 0246). `params.problem` es la
   * razón del contrato de la pregunta y `params.name`, lo que nombra, si nombra algo.
   */
  "model_question",
  /** La página de `open_page` no existe en el espacio. `params.id`. */
  "unknown_page",
  /** La página de destino no tiene esa variable. `params.name`. */
  "unknown_target_variable",
  /** No hay una regla de comparación con ese nombre. `params.name`. */
  "unknown_comparison_rule",
  /**
   * El calendario de la regla no sirve (ADR 0162). `params.name` es la regla; `calendar`, por qué
   * (`calendar_not_found`, `calendar_not_published`, `calendar_not_measured` o `calendar_column`,
   * esta última con `column` y `problem`).
   */
  "broken_comparison_calendar",
] as const;
export type PageReferenceReason = (typeof PAGE_REFERENCE_REASONS)[number];
export type PageReferenceProblem = DocumentProblem<string>;

export interface DatasetFacts {
  /** La definición de la versión publicada, o null si no hay ninguna publicada. */
  readonly published: DatasetDefinition | null;
}

export interface TargetPageFacts {
  /**
   * Las variables de la versión publicada de la página de destino, o null si todavía no tiene
   * ninguna: entonces sus nombres no se pueden revisar (ADR 0159).
   */
  readonly variables: ReadonlySet<string> | null;
}

export interface PageFacts {
  /** Por id de dataset. Uno que no está aquí no existe en el espacio. */
  readonly datasets: ReadonlyMap<string, DatasetFacts>;
  /** Por id de modelo, lo publicado (`null` si nada). Uno que no está aquí no existe. */
  readonly models: ReadonlyMap<string, { readonly published: DataModel | null }>;
  readonly groups: ReadonlySet<string>;
  /** Por id de página. */
  readonly pages: ReadonlyMap<string, TargetPageFacts>;
  /** Las reglas de comparación del espacio que la página nombra, por nombre. */
  readonly comparisonRules: ReadonlyMap<string, ComparisonRule>;
  /** El idioma y la zona del espacio: el motor de forma los pide. */
  readonly settings: ShapeSettings;
}

type Params = PageReferenceProblem["params"];
type Add = (path: readonly PropertyKey[], reason: PageReferenceReason, params?: Params) => void;

/** La regla existe y, si es de calendario, su dataset sirve. */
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
/** De lo que declara un tipo sobre sus datos, lo que esta revisión mira. */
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

/** La forma entrega sus propios campos solo si agrupa o mide; si no, son las columnas. */
const knowsFields = (shape: PageShape | undefined): boolean => shapeFieldRoles(shape) !== null;

/** Los campos `{ kind: "field", field }` de las opciones de un widget, con su ruta. */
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

/** Los campos del resultado principal que el widget lee fuera de sus ranuras, con su ruta. */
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

/** Los nombres que la forma entrega: los suyos si agrupa o mide; si no, las columnas. */
function outputNames(shape: PageShape | undefined, columns: Columns): ReadonlySet<string> {
  const own = knowsFields(shape)
    ? [...(shape?.groupBy ?? []), ...(shape?.measures?.map((m) => m.name) ?? [])]
    : [...columns.byName.keys()];
  return new Set([...own, ...(shape?.calculated?.map((c) => c.name) ?? [])]);
}

/** Los campos que un resultado nombra y que tienen que ser columnas del dataset. */
function checkResultColumns(
  page: Page,
  result: Result,
  at: PropertyKey[],
  column: (name: string, path: PropertyKey[], extra?: Params) => void,
): void {
  const shape = result.shape;
  // Las columnas de entrada, siempre.
  shape?.filters?.forEach((f, i) => {
    column(f.field, [...at, "shape", "filters", i, "field"]);
  });
  shape?.groupBy?.forEach((name, i) => {
    column(name, [...at, "shape", "groupBy", i]);
  });
  shape?.measures?.forEach((m, i) => {
    if (m.agg !== "count_rows") column(m.field, [...at, "shape", "measures", i, "field"]);
  });
  // Las columnas de una fórmula son siempre las del dataset; los campos de la forma que usa los nombra
  // con otro nodo, y esos ya los revisó `validatePage`.
  shape?.calculated?.forEach((c, i) => {
    if (c.op !== "formula") return;
    for (const { node, path } of formulaPieces(c.formula)) {
      if (node.kind === "column") {
        column(node.name, [...at, "shape", "calculated", i, "formula", ...path]);
      }
    }
  });
  // Con `groupBy` o `measures`, lo demás ya lo revisó `validatePage` contra la forma.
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

/** El tipo que llega a cada ranura es el que entrega el motor, con cada candidato posible. */
function checkSlotTypes(
  result: Result,
  declared: Slots,
  at: PropertyKey[],
  applied: readonly ShapedResult[],
  add: Add,
): void {
  for (const [name, fields] of Object.entries(result.slots)) {
    // Con `hasOwn`: un nombre como `constructor` no puede encontrar lo heredado.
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
  // Un dataset que falta o sin publicar ya se dijo en `/datasets`.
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

    // Con una columna sin resolver, lo que diga el motor repetiría ese problema.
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
    // El punto elegido y los campos de `options` leen el resultado principal.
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
    // Lo que viaja además de las ranuras (ADR 0160), de lo que la forma puede entregar.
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
    if (slots) checkSlotTypes(result, slots, resultAt, checked.applied, add);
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

/** Un widget con datos y las ranuras que declara su tipo. Solo datos: viaja a un hilo. */
export interface WidgetDataTask {
  readonly index: number;
  readonly declared: DeclaredData | undefined;
}

export interface WidgetDataCheck {
  readonly problems: readonly PageReferenceProblem[];
  readonly uses: readonly VariableUse[];
  /** Los filtros sobre un `datetime`, con el id de su dataset: se cruzan en toda la página. */
  readonly rowForms: readonly DatasetRowForm[];
}

export type DatasetRowForm = RowFormUse & { readonly dataset: string };

/** Lo que se cruza entre widgets y resultados: lo junta `assembleReferences`. */
interface Crossing {
  readonly uses: VariableUse[];
  readonly rowForms: DatasetRowForm[];
}

/** Los widgets con datos. Del registro de tipos solo se llevan las ranuras: lo demás son funciones. */
export function widgetDataTasks(page: Page, registry: WidgetRegistry): WidgetDataTask[] {
  return page.widgets.flatMap((widget, index) => {
    if (!widget.data) return [];
    const data = registry.get(widget.type)?.versions[widget.typeVersion]?.data;
    const declared: DeclaredData | undefined = data
      ? {
          slots: data.slots,
          extra: Object.fromEntries(
            Object.entries(data.extra).map(([name, extra]) => [name, { slots: extra.slots }]),
          ),
        }
      : undefined;
    return [{ index, declared }];
  });
}

/** Los datos de un widget contra su dataset. Es lo que cuesta: corre el motor de forma. */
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
  return { problems, ...crossing };
}

export interface PageOutline {
  /** Los datasets y las variables. */
  readonly head: readonly PageReferenceProblem[];
  /** Por widget: sus grupos y las páginas que abre. */
  readonly widgets: readonly (readonly PageReferenceProblem[])[];
}

/** La pregunta del widget contra lo publicado del modelo: que nombre lo que el modelo tiene. */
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
  const model = id === undefined ? null : facts.models.get(id)?.published;
  // Lo que falta del modelo ya se dijo en `models`.
  if (id === undefined || !model) return;
  // Un widget todavía no dice con qué período comparar: una métrica que lo pide saldría vacía.
  for (const name of data.measures) {
    if (Object.hasOwn(model.measures, name) && usesComparison(model, name)) {
      add(at, "model_question", { problem: "comparison_required", name });
    }
  }
  const checked = validateDataModelQuestion(
    {
      model: id,
      measures: data.measures,
      by: data.by ?? [],
      // El valor de una variable todavía no se sabe: de ese filtro se revisa solo lo que nombra.
      filters: (data.filters ?? []).map((filter) =>
        "value" in filter && filter.value.kind === "value"
          ? { field: filter.field, op: filter.op, value: filter.value.value }
          : { field: filter.field, op: "is_null" },
      ),
      relations: data.relations ?? [],
      currency: data.currency ?? null,
      sort: data.sort ?? [],
      limit: data.limit ?? null,
    },
    model,
  );
  if (checked.ok) return;
  for (const problem of checked.problems) {
    const name = problem.params.name;
    add(at, "model_question", {
      problem: problem.reason,
      ...(name === undefined ? {} : { name }),
    });
  }
}

/** Lo que no mira los datos de ningún widget. */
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
 * Junta las dos partes en el orden del documento y revisa lo que cruza widgets: las variables que
 * filtran en más de un lugar y los filtros sobre una misma columna `datetime`, que entrega una sola
 * forma de fila en toda la página. `data` va por la posición del widget y tiene que traerlos todos.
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
