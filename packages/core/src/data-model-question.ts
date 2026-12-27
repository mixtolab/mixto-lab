/**
 * La pregunta a un modelo de datos y su respuesta (F5a tarea 1, ADR 0225 punto 2). Es la misma
 * forma para la pantalla, la API y las herramientas de un agente. No es un documento guardado: no
 * lleva versión, y lo que se omite queda dicho al leerla (`by: []`, `currency: null`).
 *
 * Los filtros, el orden y el límite se llaman igual y valen igual que en la forma de un widget (ADR
 * 0151 y 0160), con los valores ya resueltos: aquí no hay variables de página.
 */
import { z } from "zod";
import { type DataModel, dataModelCurrencySchema, dataModelTimeLevels } from "./data-model";
import { usesRunning } from "./data-model-formulas";
import type { DatasetColumnFormat, DatasetColumnType } from "./datasets";
import {
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  type ProblemParam,
  problemsFromZod,
  type StructureProblemReason,
} from "./documents-problems";
import {
  comparisonSchema,
  FILTER_LIST_OPS,
  FILTER_NULL_OPS,
  FILTER_RANGE_OPS,
  FILTER_SCALAR_OPS,
  isStorableText,
  nameSchema,
} from "./page-document";

export const DATA_MODEL_QUESTION_MAX_MEASURES = 50;
export const DATA_MODEL_QUESTION_MAX_BY = 10;
export const DATA_MODEL_QUESTION_MAX_FILTERS = 50;
/** Valores de `in`: los mismos que una lista elegida en una página (`SHAPE_LIST_MAX`). */
export const DATA_MODEL_QUESTION_LIST_MAX = 10_000;
const MAX_RELATIONS = 50;
const MAX_SORT = 10;
const MAX_LIMIT = 100_000;

// ── La pregunta ────────────────────────────────────────────────────────────────────────

const scalar = z.union([z.string().max(1000), z.number(), z.boolean()]);
const filterSchema = z.discriminatedUnion("op", [
  z.strictObject({ field: nameSchema, op: z.literal([...FILTER_SCALAR_OPS]), value: scalar }),
  z.strictObject({
    field: nameSchema,
    op: z.literal([...FILTER_LIST_OPS]),
    value: z.array(scalar).min(1).max(DATA_MODEL_QUESTION_LIST_MAX),
  }),
  z.strictObject({
    field: nameSchema,
    op: z.literal([...FILTER_RANGE_OPS]),
    value: z.array(scalar).min(2).max(2),
  }),
  z.strictObject({ field: nameSchema, op: z.literal([...FILTER_NULL_OPS]) }),
]);

export const dataModelQuestionSchema = z.strictObject({
  /** El id del modelo. Responde su versión publicada. */
  model: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  measures: z.array(nameSchema).min(1).max(DATA_MODEL_QUESTION_MAX_MEASURES),
  /** Por qué se corta. `level` va en una fecha: obligatorio en la común, opcional en otra. */
  by: z
    .array(z.strictObject({ dimension: nameSchema, level: nameSchema.optional() }))
    .max(DATA_MODEL_QUESTION_MAX_BY)
    .default([]),
  /** Se cumplen todos. Filtran las filas de cada tabla antes de calcular. */
  filters: z.array(filterSchema).max(DATA_MODEL_QUESTION_MAX_FILTERS).default([]),
  /** Relaciones y otras fechas que se usan en vez de la que vale por defecto. */
  relations: z.array(nameSchema).max(MAX_RELATIONS).default([]),
  /** En qué moneda se quiere ver. `null`: cada una en la suya, por separado. */
  currency: dataModelCurrencySchema.nullable().default(null),
  /** Contra qué período se compara: lo mismo que en un widget, incluida una regla del espacio. */
  compare: comparisonSchema.nullable().default(null),
  sort: z
    .array(z.strictObject({ field: nameSchema, direction: z.enum(["asc", "desc"]) }))
    .max(MAX_SORT)
    .default([]),
  /** Los N primeros; con `rest`, lo demás se calcula junto en una fila. */
  limit: z
    .strictObject({ count: z.number().int().min(1).max(MAX_LIMIT), rest: z.boolean() })
    .nullable()
    .default(null),
});
export type DataModelQuestion = z.output<typeof dataModelQuestionSchema>;

export const DATA_MODEL_QUESTION_REASONS = [
  /** El modelo no tiene una medida, dimensión, nivel o relación con ese nombre. `params.name`. */
  "unknown_name",
  /** La misma medida, dimensión, relación u orden, dos veces. */
  "repeated",
  /** La fecha común se corta siempre por un nivel. */
  "level_required",
  /** Un nivel de tiempo en una dimensión que no es una fecha. */
  "level_not_allowed",
  /** Un filtro sobre una medida: los filtros van antes de calcular. */
  "filter_on_measure",
  /** El orden nombra algo que la pregunta no pide. */
  "not_in_question",
  /** El orden es por una medida con un acumulado, y el acumulado depende del orden. */
  "sort_by_running",
  /** Dos relaciones pedidas para el mismo tramo, o dos fechas de una tabla. `params.relation`. */
  "conflicting_relations",
  /** Una comparación en un modelo sin `time`: no hay fecha que mover. */
  "time_required",
  /** Un texto con U+0000 o medio par sustituto: ninguna base lo guarda ni lo compara. */
  "unstorable_text",
] as const;
export type DataModelQuestionProblem = DocumentProblem<
  StructureProblemReason | (typeof DATA_MODEL_QUESTION_REASONS)[number]
>;

export type DataModelQuestionValidation =
  | { readonly ok: true; readonly question: DataModelQuestion }
  | { readonly ok: false; readonly problems: readonly DataModelQuestionProblem[] };

/**
 * Lee una pregunta y la revisa contra su modelo: que todo lo que nombra exista y se pueda pedir así.
 * Si las tablas alcanzan a responderla (el detalle, los caminos, los permisos) lo dice el
 * compilador, con `DATA_MODEL_ERROR_CODES` y los avisos.
 */
export function validateDataModelQuestion(
  raw: unknown,
  model: DataModel,
): DataModelQuestionValidation {
  const parsed = dataModelQuestionSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, problems: finishProblems(problemsFromZod(parsed.error.issues, raw)) };
  }
  const question = parsed.data;
  const out: DataModelQuestionProblem[] = [];
  const bad = (
    path: readonly PropertyKey[],
    reason: DataModelQuestionProblem["reason"],
    params: Record<string, ProblemParam> = {},
  ) => {
    out.push({ path: jsonPointer(path), reason, params });
  };
  const noRepeats = (names: readonly string[], at: string, inside: readonly string[] = []) => {
    const seen = new Set<string>();
    names.forEach((name, i) => {
      if (seen.has(name)) bad([at, i, ...inside], "repeated", { name });
      seen.add(name);
    });
  };
  // `Map` y no el objeto: `constructor` es un nombre válido.
  const measures = new Map(Object.entries(model.measures));
  const dimensions = new Map(Object.entries(model.dimensions));
  const common = model.time?.dimension;
  const levels = new Set(dataModelTimeLevels(model));

  noRepeats(question.measures, "measures");
  question.measures.forEach((name, i) => {
    if (!measures.has(name)) bad(["measures", i], "unknown_name", { name });
  });

  noRepeats(
    question.by.map((one) => one.dimension),
    "by",
    ["dimension"],
  );
  question.by.forEach(({ dimension: name, level }, i) => {
    const dimension = dimensions.get(name);
    if (!dimension && name !== common) {
      bad(["by", i, "dimension"], "unknown_name", { name });
      return;
    }
    if (level === undefined) {
      if (name === common) bad(["by", i, "level"], "level_required");
    } else if (dimension && !dimension.date) bad(["by", i, "level"], "level_not_allowed");
    else if (!levels.has(level)) bad(["by", i, "level"], "unknown_name", { name: level });
  });

  if (question.compare && !model.time) bad(["compare"], "time_required");

  question.filters.forEach((filter, i) => {
    if (!("value" in filter)) return;
    const { value } = filter;
    for (const [j, one] of Array.isArray(value) ? value.entries() : [[null, value] as const]) {
      if (typeof one !== "string" || isStorableText(one)) continue;
      bad(["filters", i, "value", ...(j === null ? [] : [j])], "unstorable_text");
    }
  });
  question.filters.forEach(({ field: name }, i) => {
    if (dimensions.has(name) || name === common) return;
    const reason = measures.has(name) ? "filter_on_measure" : "unknown_name";
    bad(["filters", i, "field"], reason, { name });
  });

  noRepeats(question.relations, "relations");
  /** Qué tramo ocupa cada relación pedida: de una tabla a otra, o la fecha de una tabla. */
  const spans = new Map(
    Object.entries(model.relations).map(([name, { from, to }]) => [name, `${from} ${to}`]),
  );
  for (const [name, table] of Object.entries(model.tables)) {
    if (table.kind !== "rows") continue;
    for (const other of Object.keys(table.otherDates ?? {})) spans.set(other, name);
  }
  const taken = new Map<string, string>();
  question.relations.forEach((name, i) => {
    const span = spans.get(name);
    if (span === undefined) {
      bad(["relations", i], "unknown_name", { name });
      return;
    }
    const other = taken.get(span);
    if (other !== undefined && other !== name) {
      bad(["relations", i], "conflicting_relations", { relation: other });
    }
    taken.set(span, name);
  });

  const asked = new Set([...question.measures, ...question.by.map((one) => one.dimension)]);
  noRepeats(
    question.sort.map((one) => one.field),
    "sort",
    ["field"],
  );
  question.sort.forEach(({ field: name }, i) => {
    if (!asked.has(name)) bad(["sort", i, "field"], "not_in_question", { name });
    else if (usesRunning(model, name)) bad(["sort", i, "field"], "sort_by_running", { name });
  });
  if (out.length > 0) return { ok: false, problems: finishProblems(out) };
  return { ok: true, question };
}

// ── La respuesta ───────────────────────────────────────────────────────────────────────

/** Por qué no se pudo responder. Códigos estables: la pantalla los traduce y un agente los lee. */
export const DATA_MODEL_ERROR_CODES = [
  "unknown_name",
  /** Se llega a una tabla por más de un camino y ninguno manda. */
  "ambiguous_path",
  "many_to_many",
  /** La llave de destino se repite en los datos, o dos vigencias se pisan. */
  "relation_key_not_unique",
  /**
   * La tabla no da para ese corte o ese filtro: es más fino que sus datos, parte sus períodos, o es
   * por una dimensión a la que no llega.
   */
  "grain_not_available",
  /** Un acumulado o una participación en el tiempo sobre fotos: sumaría días. */
  "not_additive_over_time",
  /** Los valores de una fecha traen zona y se declaró `local`, o no la traen y se declaró `instant`. */
  "date_type_mismatch",
  "mixed_units",
  /**
   * La fórmula usa algo que todavía no se calcula aquí, o que la fuente de sus datos no sabe hacer.
   * `name`: qué (ADR 0251).
   */
  "formula_not_available",
  /** Una fórmula, o todas las de la pregunta juntas, piden más de lo que se puede pedir de una vez. */
  "formula_too_large",
  /** La fórmula usa el período de comparación y la pregunta no compara con ninguno. */
  "comparison_required",
  /** Cruza conexiones y falta la copia de alguna tabla. */
  "needs_saved_copy",
  /** La política de un dataset no calza con lo que entrega (ADR 0032). */
  "access_policy_not_applicable",
] as const;
export type DataModelErrorCode = (typeof DATA_MODEL_ERROR_CODES)[number];

/** Un monto o una cantidad: exacto, como viaja un `decimal`. */
type Amount = string | null;

/** Un aviso sobre una medida. `compared`: habla de sus filas en el período con que se compara. */
type MeasureNotice =
  /** De qué día es la foto. `period`: el período del corte, si se cortó por tiempo. */
  | {
      readonly code: "photo_date";
      readonly measure: string;
      readonly period: string | null;
      readonly date: string;
    }
  /** Llaves que no están en la foto de ese día. */
  | {
      readonly code: "photo_missing";
      readonly measure: string;
      readonly date: string;
      readonly keys: number;
    }
  /** Cuánto quedó «sin dato» en ese corte. */
  | {
      readonly code: "unmatched_rows";
      readonly measure: string;
      readonly dimension: string;
      readonly rows: number;
      readonly amount: Amount;
    }
  /** Filas convertidas con la tasa de un día anterior. */
  | {
      readonly code: "rate_fallback";
      readonly measure: string;
      readonly currency: string;
      readonly rows: number;
    }
  /** Filas que quedaron fuera del total por falta de tasa, en su moneda. */
  | {
      readonly code: "rate_missing";
      readonly measure: string;
      readonly currency: string;
      readonly rows: number;
      readonly amount: Amount;
    }
  /** Filas que no dicen su moneda: no se suman, ni siquiera entre ellas. */
  | { readonly code: "currency_missing"; readonly measure: string; readonly rows: number }
  /**
   * Una cuenta de la fórmula quedó vacía porque le faltaba una de sus partes y otra no (ADR 0228, punto
   * 5.3). `rows`: por fila, antes de resumir, y en qué columnas faltaba el dato. `groups`: entre totales,
   * en cuántas filas de la respuesta.
   */
  | {
      readonly code: "empty_operands";
      readonly measure: string;
      readonly of: "rows";
      readonly count: number;
      readonly columns: readonly { readonly table: string; readonly column: string }[];
    }
  | {
      readonly code: "empty_operands";
      readonly measure: string;
      readonly of: "groups";
      readonly count: number;
    }
  /** La medida va vacía. */
  | {
      readonly code: "measure_not_available";
      readonly measure: string;
      readonly reason: DataModelErrorCode;
      /** La dimensión o el filtro que la tabla no alcanza, o lo que la fórmula usa y no se puede. */
      readonly name: string | null;
    }
  /** La persona no ve todo lo que hay detrás de esa medida, o no la ve. */
  | { readonly code: "restricted"; readonly measure: string };

/**
 * Lo que hay que saber para leer bien las cifras. Se calculan después de los permisos: ninguno
 * nombra una llave ni un monto que la persona no puede ver.
 */
export type DataModelNotice =
  | (MeasureNotice & { readonly compared?: true })
  /** Hay más filas de las que llegaron. */
  | { readonly code: "truncated" }
  /** De cuándo es el dato de una tabla. */
  | { readonly code: "source_freshness"; readonly table: string; readonly at: string };
export type DataModelNoticeCode = DataModelNotice["code"];

export interface DataModelAnswerColumn {
  /** El nombre de la medida o de la dimensión. */
  readonly name: string;
  readonly role: "dimension" | "measure";
  /**
   * Si la pregunta compara, cada medida trae tres columnas más, con su mismo nombre (ADR 0255): su cifra en el
   * otro período, la diferencia y la variación, `diferencia / |comparación|` (0,25 es 25 % más). Lo que no es un
   * número trae solo la primera.
   */
  readonly part?: "comparison" | "difference" | "change";
  readonly type: DatasetColumnType;
  /** El nivel con que se cortó una fecha. */
  readonly level?: string;
  /**
   * La moneda de **toda** la columna. Sin moneda elegida, una medida con varias llega en varias
   * columnas del mismo nombre, una por moneda: nunca hay dos monedas en una columna.
   */
  readonly currency?: string;
  /**
   * Una fórmula que usa montos y no es uno (una participación, unidades por pedido) también llega en varias
   * columnas sin moneda elegida. Esta es la de las filas de la columna, no la de la cifra.
   */
  readonly splitCurrency?: string;
  readonly unit?: string;
  /**
   * Cómo se escribe la cifra: lo que dice el modelo y, en lo que no dice, lo que dice la columna del
   * dataset de la que sale (ADR 0246). Sin ellos manda el tipo.
   */
  readonly format?: DatasetColumnFormat;
  readonly decimals?: number;
  /** Llega vacía porque la persona no puede ver ese dato (ADR 0032). */
  readonly masked?: true;
}

interface DateRange {
  /** Los dos incluidos. */
  readonly from: string;
  readonly to: string;
}

/** Contra qué se comparó la pregunta (ADR 0162 y 0255). */
export interface DataModelAnswerComparison {
  readonly current: DateRange;
  /** `null`: ninguna fecha tiene con qué compararse. */
  readonly compared: DateRange | null;
  /** El período de la pregunta todavía no termina: se compara contra uno entero. */
  readonly inProgress: boolean;
  /**
   * Las fechas de cada período que no se comparan con ninguna del otro: el 29 de febrero contra un año sin él.
   * Cuentan en el total, y no en una fila por día o por semana.
   */
  readonly unpaired: {
    readonly current: readonly string[];
    readonly compared: readonly string[];
  };
}

export interface DataModelAnswer {
  readonly columns: readonly DataModelAnswerColumn[];
  /** Por posición, como viaja cada tipo común. Un corte nulo es «sin dato». */
  readonly rows: readonly (readonly unknown[])[];
  /** Qué fila es la del resto, o `null`: sus cortes van nulos y no son «sin dato». */
  readonly restRow: number | null;
  /** `null` si la pregunta no compara. */
  readonly comparison: DataModelAnswerComparison | null;
  readonly notices: readonly DataModelNotice[];
}
