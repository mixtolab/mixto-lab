/**
 * Los datos de una página abierta (tarea 8 de F2, ADR 0183): el proveedor que la ruta de datos en
 * lote pasa a `servePageData` (ADR 0166, punto 6).
 *
 * Lo que promete:
 *
 * - **Una consulta por dataset y parámetros.** Los widgets se juntan por el dataset que nombran y
 *   los valores ya resueltos de sus parámetros. Cada junta es **una** llamada a `runShapedQuery`:
 *   una consulta a la fuente (o una lectura de la caché) y **un** pedido en el grupo de hilos con
 *   todas sus formas. Dos widgets con la misma forma la piden una sola vez.
 * - **Entre instancias, la une la caché de resultados.** Dos peticiones iguales, en el mismo
 *   proceso o en dos instancias, llegan a `runQuery` con la misma llave (ADR 0041): una gana el
 *   reclamo de la llave y va a la fuente, la otra espera lo que esa deje. Aquí no hay ninguna
 *   memoria propia de lo que está en curso, que solo valdría dentro de un proceso.
 * - **Todo pasa por el grupo de hilos** (`ShapeRunner`, ADR 0175), con quien pide como dueño: aquí
 *   no se aplica ninguna forma ni se compara nada. Las formas con `compare` de una junta van aparte,
 *   por `runComparedQuery` (ADR 0162 y 0264), que las compara con los permisos de quien mira; si la
 *   comparación falla, los datos actuales llegan igual.
 * - **Un widget que falla no tira a los demás.** El error de una junta es de sus widgets; el de
 *   una forma, de su widget. Cada parte sale apenas su junta termina, en el orden en que terminan.
 * - **Lo de un modelo** (ADR 0246) se junta por pregunta: dos widgets que preguntan lo mismo la
 *   hacen una vez. Cada sentencia del motor pasa por `runQuery` con la página, sin caché todavía.
 * - **Lo que corta:** la señal de quien pide (cerrar la pantalla corta la consulta y el hilo). Las
 *   juntas corren de a `parallel` a la vez, el tope de consultas de una persona: una página con
 *   muchos datasets no se rechaza a sí misma por llenar la cola de su conexión.
 */
import {
  type Actor,
  AppError,
  isAppError,
  PAGE_MAX_VARIABLES,
  PAGE_MAX_WIDGETS,
  type Page,
  type PageVariableValues,
  type PageWidget,
  pageComparisonRuleNames,
  pageVariableSchema,
} from "@mixto/core";
import { type DataModel, type DataModelAnswer, measureDivides } from "@mixto/core/data-model";
import { formulaDivides } from "@mixto/core/formula";
import { workspace } from "@mixto/db";
import {
  type CalendarContext,
  calendarDateIn,
  type PageCompare,
  resolveDatePreset,
  resolveRangePreset,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
} from "@mixto/query";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  DATA_PROTOCOL,
  DATA_SHAPE_CAUSES,
  DATA_SOURCE_CLASSES,
  type WidgetDataPart,
  type WithheldFromAgent,
} from "@/lib/viewer/protocol";
import { type AgentShapeOutcome, agentOutputOf, isSummary, runAgentShapes } from "./agent-data";
import { older, runAsOf } from "./data-as-of";
import { variableTypesOf } from "./formula-context";
import { askDataModel } from "./model-query";
import type { OpenPageData, PageDataProvider } from "./page-viewer";
import { type ComparisonOutcome, runComparedQuery } from "./query-compare";
import type { ColumnSettings, QueryRunDeps } from "./query-run";
import { runShapedQuery, type ShapeOutcome } from "./query-shape";
import type { ShapeRunner } from "./shape-runner";
import { widgetFormulas } from "./widget-formulas";

/**
 * Lo más largo que puede ser el nombre de una variable en la petición. Uno declarado es más corto
 * (`PAGE_NAME_PATTERN`, 40); 64 es el recorte que usa el motor para los nombres de parámetro.
 */
export const VARIABLE_NAME_MAX = 64;
/**
 * Lo más que puede pesar el valor de una variable, en caracteres de su JSON. El valor más grande
 * que una página puede declarar es una lista de 100 textos de 200 (unos 20.400).
 */
export const VARIABLE_VALUE_MAX_CHARS = 32_768;
/** Lo más hondo que puede estar anidado un valor: ninguno declarable pasa de un objeto o una lista. */
export const VARIABLE_VALUE_MAX_DEPTH = 3;

/**
 * Si el valor cabe en los topes: recorre a lo más `VARIABLE_VALUE_MAX_DEPTH` niveles y suma su
 * largo hasta pasar de `VARIABLE_VALUE_MAX_CHARS`, y ahí se detiene. No llama a `JSON.stringify`
 * sobre lo que llegó: un valor anidado miles de veces no la hace recorrerlo entero.
 */
export function variableValueFits(value: unknown): boolean {
  let size = 0;
  const visit = (node: unknown, depth: number): boolean => {
    if (depth > VARIABLE_VALUE_MAX_DEPTH) return false;
    if (node === null || typeof node !== "object") {
      size += typeof node === "string" ? node.length + 2 : 8;
      return size <= VARIABLE_VALUE_MAX_CHARS;
    }
    const entries = Array.isArray(node) ? node.map((v) => ["", v] as const) : Object.entries(node);
    for (const [key, child] of entries) {
      size += key.length + 4;
      if (size > VARIABLE_VALUE_MAX_CHARS || !visit(child, depth + 1)) return false;
    }
    return true;
  };
  return visit(value, 0);
}

/**
 * El cuerpo de la petición de datos de una página (`POST …/pages/[pageId]/data`). Las variables
 * tienen tope de nombre, de valor y de cantidad (revisión, K10): el cuerpo ya tiene el suyo
 * (`MAX_BODY_BYTES`), pero dentro de él un nombre de 900 KB llegaba hasta el rechazo.
 */
export const pageDataRequestSchema = z.strictObject({
  protocol: z.literal(DATA_PROTOCOL),
  versionId: z.uuid(),
  // El valor de cada variable con que el visor dibuja (ADR 0178). Lo revisa la puerta contra la
  // versión publicada, con el esquema de las variables: una que no declara o un valor que no calza
  // se rechaza diciendo cuál (ADR 0185).
  variables: z
    .record(
      z.string().min(1).max(VARIABLE_NAME_MAX),
      z.unknown().refine(variableValueFits, { message: "value_too_large" }),
    )
    .refine((variables) => Object.keys(variables).length <= PAGE_MAX_VARIABLES, {
      message: "too_many_variables",
    }),
  widgets: z.array(z.string().min(1).max(200)).max(PAGE_MAX_WIDGETS),
});

export interface PageDataOptions {
  /** Cuántas juntas corren a la vez: el tope de consultas por persona (`QUERY_MAX_PER_PERSON`). */
  readonly parallel: number;
  readonly signal?: AbortSignal | undefined;
  /**
   * Anota en el registro de seguridad un permiso negado que sale como parte, dentro de una
   * respuesta 200 (SR-07, ADR 0122): la ruta pasa `getSecurityLog().registerDenied`. Es obligatorio
   * para que ningún llamador pueda dejar un 403 sin anotar.
   */
  readonly registerDenied: (error: AppError) => void;
  /** Las pruebas pasan su grupo de hilos; sin él, el del proceso. */
  readonly runner?: ShapeRunner | undefined;
  /** El reloj de «hoy» para las fechas relativas. */
  readonly now?: (() => Date) | undefined;
  /**
   * The data go to an agent (ADR 0271): the analyst. Same person, same page and same variables;
   * sensitive columns come empty and each connection's level for agents applies.
   */
  readonly reader?: "agent" | undefined;
}

type Binding = NonNullable<PageWidget["data"]>;
type Variables = Page["variables"];

// ── Las variables ──────────────────────────────────────────────────────────────────────

/**
 * El valor de cada variable para las formas (un rango es `[desde, hasta]`) y para los parámetros
 * del dataset (un rango es `{ kind: "fixed", from, to }`). `values` son los de la vista, ya
 * revisados contra la versión publicada por la puerta (`openPageData`, ADR 0178 y 0185): los de la
 * dirección web o la preferencia, o el de la página para la que no llegó. Una fecha relativa se
 * resuelve una sola vez, con el día de hoy en la zona del espacio, y la misma viaja a la forma y a
 * la consulta. Una que se sale del calendario queda sin elegir.
 */
export function resolveVariables(
  variables: Variables,
  values: PageVariableValues,
  calendar: CalendarContext,
): { shape: Record<string, unknown>; param: Record<string, unknown> } {
  const shape: Record<string, unknown> = {};
  const param: Record<string, unknown> = {};
  for (const [name, declared] of Object.entries(variables)) {
    const given = Object.hasOwn(values, name) ? values[name] : declared.default;
    // La variable con el valor de la vista en su lugar: así el tipo del valor sale del de la
    // variable. La puerta ya lo revisó; uno que no calce queda sin elegir.
    const parsed = pageVariableSchema.safeParse({ ...declared, default: given });
    const variable = parsed.success ? parsed.data : null;
    let forShape: unknown = null;
    let forParam: unknown = null;
    try {
      if (variable === null || variable.default === null) {
        // Nada elegido: así viaja a la forma y al parámetro.
      } else if (variable.type === "date") {
        const value =
          variable.default.kind === "fixed"
            ? variable.default.value
            : resolveDatePreset(variable.default.preset, calendar);
        forShape = value;
        forParam = value;
      } else if (variable.type === "date_range") {
        const range =
          variable.default.kind === "fixed"
            ? { from: variable.default.from, to: variable.default.to }
            : resolveRangePreset(variable.default, calendar);
        forShape = [range.from, range.to];
        forParam = { kind: "fixed", from: range.from, to: range.to };
      } else {
        forShape = variable.default;
        forParam = variable.default;
      }
    } catch (error) {
      if (!isAppError(error) || error.details.reason !== "date_out_of_range") throw error;
    }
    shape[name] = forShape;
    param[name] = forParam;
  }
  return { shape, param };
}

/**
 * The dates the page is showing: its date range variable, if it has exactly one and it holds a
 * value, resolved like the data's (ADR 0297).
 */
export function pagePeriodDates(
  variables: Variables,
  values: PageVariableValues,
  calendar: CalendarContext,
): { from: string; to: string } | null {
  const ranges = Object.entries(variables).filter(([, v]) => v.type === "date_range");
  const [only] = ranges;
  if (ranges.length !== 1 || only === undefined) return null;
  const range = resolveVariables(variables, values, calendar).shape[only[0]];
  if (!Array.isArray(range)) return null;
  const [from, to] = range;
  return typeof from === "string" && typeof to === "string" ? { from, to } : null;
}

/**
 * An agent is told apart what it gets, summaries or rows: a connection may give one and not the
 * other (ADR 0271).
 */
function askedByAnswer(shapes: ReadonlyMap<string, ShapeRequest>) {
  const summaries = new Map([...shapes].filter(([, shape]) => isSummary(shape)));
  const rows = new Map([...shapes].filter(([, shape]) => !isSummary(shape)));
  return [
    [summaries, "aggregates"],
    [rows, "rows"],
  ] as const;
}

/** Las variables de tipo `field` con sus candidatos, para las ranuras y el orden. */
export function fieldChoices(variables: Variables, values: Record<string, unknown>) {
  const fields: Record<string, { value: unknown; choices: string[] }> = {};
  for (const [name, variable] of Object.entries(variables)) {
    if (variable.type !== "field") continue;
    fields[name] = { value: values[name], choices: variable.choices.map((c) => c.field) };
  }
  return fields;
}

// ── Las juntas ─────────────────────────────────────────────────────────────────────────

/** Un texto estable para un valor JSON: las claves de cada objeto, ordenadas. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Los campos de la forma principal que nombran las opciones del widget: `{ kind: "field", field }`,
 * la misma lectura que la revisión de la página (`optionReferences` de `@mixto/widgets`, ADR 0157).
 */
export function optionFields(options: unknown): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 2 && record.kind === "field" && typeof record.field === "string") {
      out.push(record.field);
      return;
    }
    if (keys.length === 2 && record.kind === "variable" && typeof record.name === "string") return;
    for (const key of keys) visit(record[key]);
  };
  visit(options);
  return out;
}

/** Los campos del punto elegido que usan las interacciones del widget. */
function pointFields(widget: PageWidget): string[] {
  const out: string[] = [];
  for (const action of widget.interactions ?? []) {
    if (action.action === "set_variable" && action.from) out.push(action.from.field);
    if (action.action === "open_page") {
      for (const value of Object.values(action.pass ?? {})) {
        if (value.kind === "point") out.push(value.field);
      }
    }
  }
  return out;
}

function shapeRequest(
  result: Pick<Binding, "shape" | "slots" | "compare">,
  keep: readonly string[],
): ShapeRequest {
  return {
    ...(result.shape === undefined ? {} : { shape: result.shape }),
    slots: result.slots,
    ...(result.compare === undefined ? {} : { compare: { against: result.compare.against } }),
    ...(keep.length === 0 ? {} : { keep: [...new Set(keep)].sort() }),
  };
}

/** Lo que un widget pide: su forma principal y sus adicionales, cada una con su llave en la junta. */
interface Ask {
  readonly widget: string;
  readonly main: string;
  readonly extra: ReadonlyMap<string, string>;
}

export interface Group {
  readonly datasetId: string;
  readonly params: Record<string, unknown>;
  /** Llave → la forma. Dos widgets con la misma forma comparten llave. */
  readonly shapes: Map<string, ShapeRequest>;
  /** Las llaves de las formas que se comparan, con su `compare` entero. */
  readonly compares: Map<string, { readonly spec: PageCompare; readonly path: string }>;
  readonly asks: Ask[];
}

/** Junta los widgets por dataset y valores de sus parámetros. */
export function groupWidgets(
  widgets: readonly PageWidget[],
  datasets: Page["datasets"],
  params: Record<string, unknown>,
): Group[] {
  const groups = new Map<string, Group>();
  for (const widget of widgets) {
    const data = widget.data;
    if (data === undefined) continue;
    const dataset = datasets[data.dataset];
    // El documento publicado ya validó que el alias existe.
    if (dataset === undefined) continue;
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(data.params)) {
      values[name] = value.kind === "variable" ? (params[value.name] ?? null) : value.value;
    }
    const key = canonical([dataset.id, values]);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        datasetId: dataset.id,
        params: values,
        shapes: new Map(),
        compares: new Map(),
        asks: [],
      };
      groups.set(key, group);
    }
    const add = (request: ShapeRequest, compare: PageCompare | undefined, path: string): string => {
      // La misma forma comparada de otra manera (otro parámetro de rango) es otra.
      const shapeKey = canonical(compare === undefined ? request : [request, compare]);
      group.shapes.set(shapeKey, request);
      if (compare !== undefined) group.compares.set(shapeKey, { spec: compare, path });
      return shapeKey;
    };
    const at = `/widgets/${widget.id}/data`;
    const main = add(
      shapeRequest(data, [...pointFields(widget), ...optionFields(widget.options)]),
      data.compare,
      `${at}/compare`,
    );
    const extra = new Map<string, string>();
    for (const [name, result] of Object.entries(data.extra ?? {})) {
      extra.set(name, add(shapeRequest(result, []), result.compare, `${at}/extra/${name}/compare`));
    }
    group.asks.push({ widget: widget.id, main, extra });
  }
  return [...groups.values()];
}

// ── El formato de cada columna ─────────────────────────────────────────────────────────

/** Las agregaciones cuyo resultado sigue siendo lo que era la columna: una suma de montos es un monto. */
const KEEPS_MEANING = new Set(["sum", "avg", "min", "max"]);

/**
 * El ajuste de cada columna de salida de una forma que conserva el significado de la columna del
 * dataset de la que sale (ADR 0166, «Formato (tarea 8)»): la columna misma (sin agrupar, en una
 * agrupación o en `keep`), una suma, un promedio, un mínimo o un máximo de ella, y el acumulado de
 * una de esas. Un conteo, una participación o una razón no la conservan: sin ajuste, manda el tipo.
 * El rótulo viaja con la misma regla (ADR 0193): la suma de «Ventas» se llama «Ventas», y un conteo
 * se queda sin rótulo. Una fórmula lleva la moneda o la unidad que dan las columnas que usa
 * (`ShapedColumn.magnitude`, ADR 0274), y nada más: ninguna le presta su rótulo ni sus decimales.
 */
export function columnFormats(
  request: ShapeRequest,
  settings: readonly ColumnSettings[],
  columns: ShapedResult["columns"] = [],
): Map<string, ColumnSettings> {
  const byName = new Map(settings.map((s) => [s.name, s]));
  const out = new Map<string, ColumnSettings>();
  const inherit = (name: string, from: string, source: ReadonlyMap<string, ColumnSettings>) => {
    const found = source.get(from);
    if (found !== undefined) out.set(name, { ...found, name });
  };
  const shape = request.shape;
  if (shape?.groupBy === undefined && shape?.measures === undefined) {
    // Sin agrupar ni agregar, las columnas del resultado son las del dataset.
    for (const [name, found] of byName) out.set(name, found);
  }
  for (const field of [...(shape?.groupBy ?? []), ...(request.keep ?? [])]) {
    inherit(field, field, byName);
  }
  for (const measure of shape?.measures ?? []) {
    if (measure.agg !== "count_rows" && KEEPS_MEANING.has(measure.agg)) {
      inherit(measure.name, measure.field, byName);
    }
  }
  for (const { name, magnitude } of columns) {
    if (magnitude === undefined) continue;
    const money = magnitude.kind === "currency";
    out.set(name, {
      name,
      label: null,
      format: money ? "currency" : "number",
      decimals: null,
      currency: money ? magnitude.name : null,
      unit: money ? null : magnitude.name,
    });
  }
  for (const calculated of shape?.calculated ?? []) {
    if (calculated.op === "cumulative") inherit(calculated.name, calculated.field, out);
  }
  return out;
}

/**
 * De dónde sale cada columna de salida (`WidgetColumn.agg`, ADR 0243): sin agrupar ni agregar,
 * las del dataset van tal cual (`value`); con medidas, cada una lleva su agregación. Las llaves de
 * grupo, los campos que acompañan y los calculados no la llevan. Con un tope de filas sin fila del
 * resto, ninguna: las filas que llegan son solo las primeras, y sumarlas no da el total.
 */
export function columnAggregations(
  request: ShapeRequest,
  names: readonly string[],
): Map<string, NonNullable<WidgetColumn["agg"]>> {
  const shape = request.shape;
  if (shape?.limit !== undefined && !shape.limit.rest) return new Map();
  const calculated = new Set((shape?.calculated ?? []).map((entry) => entry.name));
  if (shape?.groupBy === undefined && shape?.measures === undefined) {
    return new Map(
      names.filter((name) => !calculated.has(name)).map((name) => [name, "value" as const]),
    );
  }
  return new Map((shape.measures ?? []).map((measure) => [measure.name, measure.agg]));
}

/**
 * Las columnas de salida cuya cifra sale de una división (`WidgetColumn.divided`, ADR 0261): un
 * promedio, una razón, una participación, una fórmula que divide y lo que se calcule con ellas.
 */
export function dividedColumns(request: ShapeRequest): Set<string> {
  const shape = request.shape;
  const calculated = shape?.calculated ?? [];
  const out = new Set(
    [
      ...(shape?.measures ?? []).filter((measure) => measure.agg === "avg"),
      ...calculated.filter((entry) => entry.op === "ratio" || entry.op === "share"),
    ].map((entry) => entry.name),
  );
  // Un acumulado o una fórmula puede nombrar un calculado que se declara después: se repite hasta
  // que no se suma ninguno.
  let before: number;
  do {
    before = out.size;
    for (const entry of calculated) {
      const divides =
        entry.op === "formula"
          ? formulaDivides(entry.formula, (name) => out.has(name))
          : entry.op === "cumulative" && out.has(entry.field);
      if (divides) out.add(entry.name);
    }
  } while (out.size > before);
  return out;
}

function withSettings(
  { notices: _notices, ...result }: ShapedResult,
  formats: ReadonlyMap<string, ColumnSettings>,
  aggregations: ReadonlyMap<string, NonNullable<WidgetColumn["agg"]>>,
  divided: ReadonlySet<string>,
): WidgetResult {
  return {
    ...result,
    columns: result.columns.map(({ magnitude: _magnitude, ...column }) => {
      const found = formats.get(column.name);
      const agg = aggregations.get(column.name);
      return {
        ...column,
        ...(agg === undefined ? {} : { agg }),
        ...(divided.has(column.name) ? { divided: true as const } : {}),
        ...(!found || found.label === null ? {} : { label: found.label }),
        ...(!found || found.format === null ? {} : { format: found.format }),
        ...(!found || found.decimals === null ? {} : { decimals: found.decimals }),
        ...(!found || found.currency === null ? {} : { currency: found.currency }),
        ...(!found || found.unit === null ? {} : { unit: found.unit }),
      };
    }),
  };
}

// ── Lo que se pregunta a un modelo ─────────────────────────────────────────────────────

type ModelBinding = NonNullable<PageWidget["modelData"]>;

interface ModelAsk {
  readonly widget: string;
  readonly slots: ModelBinding["slots"];
}

export interface ModelGroup {
  readonly modelId: string;
  readonly question: Readonly<Record<string, unknown>>;
  readonly asks: ModelAsk[];
}

/**
 * La pregunta de un widget con los valores de sus variables. Un filtro cuya variable no tiene nada
 * elegido no se aplica, como en la forma de un dataset.
 */
function questionOf(
  data: ModelBinding,
  variables: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  const filters = (data.filters ?? []).flatMap((filter): Record<string, unknown>[] => {
    if (!("value" in filter)) return [{ field: filter.field, op: filter.op }];
    const value =
      filter.value.kind === "variable" ? variables[filter.value.name] : filter.value.value;
    const empty =
      value === null ||
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    return empty ? [] : [{ field: filter.field, op: filter.op, value }];
  });
  // Lo que no calce con el contrato (un valor de otro tipo) lo dice el motor al preguntar.
  return {
    measures: data.measures,
    by: data.by ?? [],
    filters,
    relations: data.relations ?? [],
    currency: data.currency ?? null,
    compare: null,
    sort: data.sort ?? [],
    limit: data.limit ?? null,
  };
}

/** Junta los widgets que le preguntan lo mismo al mismo modelo. */
export function groupModelWidgets(
  widgets: readonly PageWidget[],
  models: Page["models"],
  variables: Record<string, unknown>,
): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const widget of widgets) {
    const data = widget.modelData;
    if (data === undefined) continue;
    const model = models?.[data.model];
    // El documento publicado ya validó que el alias existe.
    if (model === undefined) continue;
    const modelId = model.id.toLowerCase();
    const question = questionOf(data, variables);
    const key = canonical([modelId, question]);
    const group = groups.get(key) ?? { modelId, question, asks: [] };
    groups.set(key, group);
    group.asks.push({ widget: widget.id, slots: data.slots });
  }
  return [...groups.values()];
}

/** El ajuste de una columna según la medida o la dimensión del modelo de la que sale. */
function modelColumn(
  model: DataModel,
  column: DataModelAnswer["columns"][number],
): WidgetResult["columns"][number] {
  const source = column.role === "measure" ? model.measures : model.dimensions;
  // La fecha común no está entre las dimensiones: su nombre visible lo dice `time`.
  const piece = Object.hasOwn(source, column.name)
    ? source[column.name]
    : column.name === model.time?.dimension
      ? model.time
      : undefined;
  return {
    name: column.name,
    type: column.type,
    role: column.role,
    label: piece?.label ?? column.name,
    ...(column.masked === undefined ? {} : { masked: column.masked }),
    ...(column.role === "measure" && measureDivides(model, column.name)
      ? { divided: true as const }
      : {}),
    ...(column.format === undefined ? {} : { format: column.format }),
    ...(column.decimals === undefined ? {} : { decimals: column.decimals }),
    ...(column.currency === undefined ? {} : { currency: column.currency }),
    ...(column.unit === undefined ? {} : { unit: column.unit }),
  };
}

/** La respuesta del motor como el resultado que dibuja un widget. */
export function modelResult(
  model: DataModel,
  answer: DataModelAnswer,
  slots: ModelBinding["slots"],
): WidgetResult {
  const names = answer.columns.map((column) => column.name);
  // Sin moneda elegida, una medida con varias llega en varias columnas del mismo nombre: un
  // widget no puede saber cuál dibujar, y sumarlas estaría mal.
  if (new Set(names).size !== names.length) {
    throw new AppError("conflict", "A measure comes in more than one currency", {
      details: { reason: "mixed_currencies" },
    });
  }
  return {
    columns: answer.columns.map((column) => modelColumn(model, column)),
    rows: answer.rows,
    slots,
    restRow: answer.restRow,
    rowsBeforeLimit: answer.rows.length,
    truncated: answer.notices.some((notice) => notice.code === "truncated"),
  };
}

// ── Las partes ─────────────────────────────────────────────────────────────────────────

/**
 * El error dice que no cupo: las filas llegaron cortadas y sobre una parte no se puede calcular, o
 * las formas piden más memoria de la que la instalación les da.
 */
function tooMuchData({ details }: AppError): boolean {
  return (
    details.problem === "truncated_input" ||
    details.problem === "comparison_truncated" ||
    (details.reason === "shape_too_heavy" && details.limit !== "time")
  );
}

/** Lo que falta es una copia: la del dataset, o las que juntan las tablas de un modelo (ADR 0272). */
const COPY_CAUSES = ["saved_copy_missing", "needs_saved_copy"] as const;

export function errorPart(widget: string, error: AppError): WidgetDataPart {
  if (error.code === "forbidden") return { widget, status: "forbidden" };
  const sourceClass = DATA_SOURCE_CLASSES.find((c) => c === error.details.errorClass);
  const { problem, cause } = error.details;
  const shapeCause = DATA_SHAPE_CAUSES.find(
    // La causa de una fórmula que no calza dice qué tiene mal: eso es de quien edita la página.
    (c) => c === (problem === "invalid_formula" ? problem : cause),
  );
  const copyCause = COPY_CAUSES.find((c) => c === error.details.reason);
  return {
    widget,
    status: "error",
    code: error.code,
    ...(error.code === "source_error" && sourceClass ? { sourceClass } : {}),
    ...(tooMuchData(error) ? { cause: "too_much_data" } : {}),
    ...(copyCause === undefined ? {} : { cause: copyCause }),
    ...(error.code === "validation_failed" && shapeCause ? { shapeCause } : {}),
  };
}

/** La comparación como la recibe un widget: sin lo que solo le sirve al motor. */
function widgetComparison(outcome: ComparisonOutcome): NonNullable<WidgetResult["comparison"]> {
  if (!outcome.ok) return { failed: true };
  const { against, measures, values, periods } = outcome.comparison;
  // El motor entrega «año anterior» como un desplazamiento de un año: se nombra como lo que es, lo
  // haya pedido así la página o una regla guardada.
  const aYear = against.kind === "shift" && against.unit === "year" && against.amount === 1;
  return {
    against: {
      kind: aYear ? "previous_year" : against.kind,
      ...("field" in against ? { field: against.field } : {}),
    },
    measures,
    values,
    periods,
  };
}

/** What an agent was not given of a result, or `null` if it has everything. */
function withheldIn(outcome: ShapeOutcome | AgentShapeOutcome): WithheldFromAgent | null {
  if (!outcome.ok || !("withheld" in outcome)) return null;
  const { withheld: groups, withheldValues: values, restWithheld: rest } = outcome;
  return groups > 0 || values > 0 || rest ? { groups, values, rest } : null;
}

function partsOf(
  group: Group,
  results: ReadonlyMap<string, ShapeOutcome>,
  settings: readonly ColumnSettings[],
  comparisons: ReadonlyMap<string, ComparisonOutcome>,
  withheld: ReadonlyMap<string, WithheldFromAgent>,
): WidgetDataPart[] {
  const toWidgetResult = (key: string, result: ShapedResult): WidgetResult => {
    const request = group.shapes.get(key);
    if (request === undefined) return result;
    const names = result.columns.map((column) => column.name);
    const written = withSettings(
      result,
      columnFormats(request, settings, result.columns),
      columnAggregations(request, names),
      dividedColumns(request),
    );
    const compared = comparisons.get(key);
    return compared === undefined
      ? written
      : { ...written, comparison: widgetComparison(compared) };
  };
  return group.asks.map((ask) => {
    const outcome = (key: string): ShapeOutcome =>
      results.get(key) ?? {
        ok: false,
        error: new AppError("internal", "The shape did not come back"),
      };
    const main = outcome(ask.main);
    if (!main.ok) return errorPart(ask.widget, main.error);
    const extra: Record<string, WidgetResult> = {};
    const shaped = [{ request: group.shapes.get(ask.main), result: main.result }];
    for (const [name, key] of ask.extra) {
      const got = outcome(key);
      // Un widget dibuja todas sus formas o ninguna: una fila de totales que falta engañaría.
      if (!got.ok) return errorPart(ask.widget, got.error);
      extra[name] = toWidgetResult(key, got.result);
      shaped.push({ request: group.shapes.get(key), result: got.result });
    }
    const mainWithheld = withheld.get(ask.main);
    const extraWithheld = Object.fromEntries(
      [...ask.extra].flatMap(([name, key]) => {
        const found = withheld.get(key);
        return found === undefined ? [] : [[name, found] as const];
      }),
    );
    return {
      widget: ask.widget,
      status: "ok",
      data: { main: toWidgetResult(ask.main, main.result), extra },
      ...remarksOf(shaped),
      ...(mainWithheld === undefined && Object.keys(extraWithheld).length === 0
        ? {}
        : { withheld: { main: mainWithheld, extra: extraWithheld } }),
    };
  });
}

/** Lo que se dice de las fórmulas de un widget junto a sus cifras (ADR 0274, punto 5). */
function remarksOf(
  shaped: readonly { readonly request: ShapeRequest | undefined; readonly result: ShapedResult }[],
): Pick<Extract<WidgetDataPart, { status: "ok" }>, "notices" | "formulas" | "emptyVariables"> {
  const formulas = widgetFormulas(shaped.flatMap(({ request }) => request ?? []));
  const said = shaped.flatMap(({ result }) => result.notices ?? []);
  const emptyVariables = said.flatMap((one) =>
    one.code === "empty_variable" ? [one.variable] : [],
  );
  const notices = (["empty_operands", "comparison_required"] as const).filter((code) =>
    said.some((one) => one.code === code),
  );
  return {
    ...(notices.length === 0 ? {} : { notices }),
    ...(formulas.length === 0 ? {} : { formulas }),
    ...(emptyVariables.length === 0 ? {} : { emptyVariables: [...new Set(emptyVariables)] }),
  };
}

const isCancelled = (error: unknown) => isAppError(error) && error.details.reason === "cancelled";

/**
 * El proveedor de una petición. Cada junta pide sus datos con el actor de quien mira: el permiso
 * de la página ya lo revisó `openPageData`, el del dataset y el acceso por fila y columna lo
 * revisa `runQuery` en cada llamada.
 */
export function pageDataProvider(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  options: PageDataOptions,
): PageDataProvider {
  return (open) => serve(deps, actor, workspaceId, options, open);
}

async function* serve(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  options: PageDataOptions,
  open: OpenPageData,
): AsyncGenerator<WidgetDataPart> {
  if (open.widgets.length === 0) return;
  const [space] = await deps.db
    .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (space === undefined) throw new AppError("not_found", "The workspace does not exist");
  const now = options.now?.() ?? new Date();
  const { variables } = open.page.document;
  const today = calendarDateIn(space.timezone, now);
  const values = resolveVariables(variables, open.page.variables, {
    today,
    weekStart: space.weekStart,
  });
  const variableTypes = variableTypesOf(variables);
  const fields: ShapeContext["fields"] = fieldChoices(variables, values.shape);
  const groups = groupWidgets(open.widgets, open.page.document.datasets, values.param);
  const modelGroups = groupModelWidgets(open.widgets, open.page.document.models, values.shape);

  /** El error de una junta como el de sus widgets. Una cancelación corta la petición entera. */
  const failureOf = (error: unknown, context: Record<string, string>): AppError => {
    if (isCancelled(error) || options.signal?.aborted) throw error;
    if (!isAppError(error)) {
      deps.logger.error("page.data.failed", { ...context, error });
      return new AppError("internal", "The data could not be computed");
    }
    if (error.code === "forbidden") options.registerDenied(error);
    if (error.code === "internal") deps.logger.error("page.data.failed", { ...context, error });
    return error;
  };

  const pageRules = new Set(pageComparisonRuleNames({ variables, widgets: [...open.widgets] }));
  // Quien solo ve la página corre sus datasets por ella (ADR 0183): el motor comprueba que la
  // versión publicada los declara.
  const via = { pageId: open.page.view.id };

  const forAgent = options.reader === "agent";
  const agentReadsRows = async (datasetId: string) =>
    (await agentOutputOf(deps, { workspaceId, datasetId })).level === "rows";

  /** Las formas de una junta: las comparadas van aparte, con sus dos períodos. */
  const shapesOf = async (group: Group) => {
    const results = new Map<string, ShapeOutcome>();
    const comparisons = new Map<string, ComparisonOutcome>();
    const withheld = new Map<string, WithheldFromAgent>();
    let columnSettings: readonly ColumnSettings[] = [];
    // La copia guardada pasó de la frescura que su dataset declaró: se muestra, y se dice.
    let late = false;
    let asOf: Date | null = null;
    // Two periods are compared over rows. A connection that gives an agent only summaries, or
    // nothing, is asked without comparing, through the rules for agents.
    const compares =
      forAgent && group.compares.size > 0 && !(await agentReadsRows(group.datasetId))
        ? new Map<string, never>()
        : group.compares;
    const plain = new Map([...group.shapes].filter(([key]) => !compares.has(key)));
    if (compares.size > 0) {
      const compared = await runComparedQuery(
        { ...deps, securityLog: { registerDenied: options.registerDenied } },
        actor,
        workspaceId,
        {
          datasetId: group.datasetId,
          params: group.params,
          results: new Map(
            [...compares].map(([key, compare]) => [
              key,
              { shape: group.shapes.get(key) ?? { slots: {} }, compare },
            ]),
          ),
          variables: values.shape,
          variableTypes,
          fields,
          pageRules,
          signal: options.signal,
          runner: options.runner,
          page: via,
          agent: forAgent,
          onColumnSettings: (found) => {
            columnSettings = found;
          },
        },
      );
      late = compared.late;
      asOf = compared.asOf;
      for (const [key, outcome] of compared.results) {
        if (outcome.ok) {
          results.set(key, outcome);
          if (outcome.comparison !== null) comparisons.set(key, outcome.comparison);
          continue;
        }
        // Lo actual no se pudo armar con las filas traídas (más que el tope, por ejemplo): se pide
        // como sin comparar, que sabe calcular en la fuente, y solo la comparación queda fallada.
        const shape = group.shapes.get(key);
        if (shape !== undefined) plain.set(key, shape);
        comparisons.set(key, { ok: false, error: outcome.error });
      }
    }
    for (const [shapes, ask] of forAgent ? askedByAnswer(plain) : [[plain, null] as const]) {
      if (shapes.size === 0) continue;
      const request = {
        datasetId: group.datasetId,
        params: group.params,
        results: shapes,
        variables: values.shape,
        variableTypes,
        today,
        fields,
        signal: options.signal,
        runner: options.runner,
        page: via,
      };
      let shaped: Awaited<ReturnType<typeof runShapedQuery | typeof runAgentShapes>>;
      try {
        shaped =
          ask === null
            ? await runShapedQuery(deps, actor, workspaceId, request)
            : await runAgentShapes(deps, actor, workspaceId, { ...request, answer: ask });
      } catch (error) {
        // A connection may give an agent summaries and not rows: what it refuses does not take
        // the rest of the group with it.
        if (ask === null || !isAppError(error) || error.code !== "forbidden") throw error;
        options.registerDenied(error);
        for (const key of shapes.keys()) results.set(key, { ok: false, error });
        continue;
      }
      columnSettings = shaped.columnSettings;
      late ||= shaped.run.saved?.late === true;
      asOf = older(asOf, runAsOf(shaped.run, now));
      for (const [key, outcome] of shaped.results) {
        results.set(key, outcome);
        const missing = withheldIn(outcome);
        if (missing !== null) withheld.set(key, missing);
      }
    }
    return { results, comparisons, withheld, columnSettings, late, asOf };
  };

  const runGroup = async (group: Group): Promise<WidgetDataPart[]> => {
    try {
      const { results, comparisons, withheld, columnSettings, late, asOf } = await shapesOf(group);
      const marks = {
        ...(late ? { stale: true } : {}),
        ...(asOf === null ? {} : { asOf: asOf.toISOString() }),
      };
      return partsOf(group, results, columnSettings, comparisons, withheld).map((part) =>
        part.status === "ok" ? { ...part, ...marks } : part,
      );
    } catch (error) {
      const failure = failureOf(error, { datasetId: group.datasetId });
      return group.asks.map((ask) => errorPart(ask.widget, failure));
    }
  };

  const runModelGroup = async (group: ModelGroup): Promise<WidgetDataPart[]> => {
    try {
      const { answer, model, saved, asOf } = await askDataModel(deps, actor, workspaceId, {
        modelId: group.modelId,
        question: group.question,
        origin: forAgent ? "agent" : "page",
        page: { pageId: open.page.view.id },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      const notices = [...new Set(answer.notices.map((notice) => notice.code))].filter(
        (code) => code !== "truncated",
      );
      return group.asks.map((ask) => {
        try {
          return {
            widget: ask.widget,
            status: "ok",
            data: { main: modelResult(model, answer, ask.slots), extra: {} },
            ...(saved?.late === true ? { stale: true } : {}),
            ...(asOf === null ? {} : { asOf: asOf.toISOString() }),
            ...(notices.length === 0 ? {} : { notices }),
          };
        } catch (error) {
          if (!isAppError(error)) throw error;
          return errorPart(ask.widget, error);
        }
      });
    } catch (error) {
      const failure = failureOf(error, { modelId: group.modelId });
      return group.asks.map((ask) => errorPart(ask.widget, failure));
    }
  };

  // De a `parallel` juntas; cada una entrega sus partes apenas termina.
  const waiting = [
    ...groups.map((group) => () => runGroup(group)),
    ...modelGroups.map((group) => () => runModelGroup(group)),
  ];
  const running = new Map<number, Promise<{ id: number; parts: WidgetDataPart[] }>>();
  let next = 0;
  const launch = () => {
    while (running.size < Math.max(1, options.parallel) && waiting.length > 0) {
      const run = waiting.shift();
      if (run === undefined) break;
      const id = next++;
      running.set(
        id,
        run().then((parts) => ({ id, parts })),
      );
    }
  };
  try {
    launch();
    while (running.size > 0) {
      const { id, parts } = await Promise.race(running.values());
      running.delete(id);
      launch();
      yield* parts;
    }
  } finally {
    // Si quien lee se fue (o una junta lanzó por cancelación), las que siguen en curso terminan
    // solas con la señal: aquí solo se evita que su rechazo quede sin atender.
    for (const pending of running.values()) pending.catch(() => {});
  }
}
