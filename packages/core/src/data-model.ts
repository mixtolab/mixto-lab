/**
 * El modelo de datos, versión 2 (F5a tarea 1 y F3 tarea 23, ADR 0225, 0227 y 0250): dice una vez cómo se relacionan
 * las tablas y qué significa cada medida. Con él, una persona, el editor visual y un agente piden
 * lo mismo y reciben la misma cifra.
 *
 * Es un documento guardado. No trae nada puesto: ni moneda, ni zona, ni calendario, ni rubro. Quien
 * arma el modelo lo declara todo, y lo que el motor sugiera no está aquí hasta que lo acepte.
 *
 * Cada pieza se nombra por la clave de su mapa, así que la ruta de un problema dice cuál es
 * (`/relations/venta_tienda/on/0/to`). El esquema es llano (regla de `documents.contract.ts`); lo
 * que no puede decir lo revisan dos funciones:
 *
 * - `validateDataModel`: el documento solo (nombres que no existen, caminos que no hay).
 * - `checkDataModelDatasets`: el documento contra los datasets que nombra (columnas y sus tipos,
 *   parámetros). Se corre al guardar y otra vez antes de calcular, porque un dataset cambia sin
 *   que cambie el modelo.
 *
 * Lo que solo se sabe mirando los datos (que la llave de destino sea única, que las vigencias no se
 * pisen) es del compilador. Lo propio de una medida por fórmula se revisa en `data-model-formulas.ts`.
 */
import { z } from "zod";
import {
  checkModelFormulaKinds,
  checkModelFormulas,
  type DataModelAggregateMeasure,
  isFormulaMeasure,
  type ModelFormulaKinds,
} from "./data-model-formulas";
import {
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_COLUMN_TYPES,
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetDefinition,
  type DatasetParameter,
  plainColumn,
} from "./datasets";
import { defineDocument } from "./documents";
import {
  checkDocumentStructure,
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  type ProblemParam,
  type StructureProblemReason,
} from "./documents-problems";
import { DATASET_COLUMN_MAX_DECIMALS } from "./format";
import { formulaNodeSchema } from "./formula/node-schema";
import { FORMULA_MAX_NODES, type FormulaProblemReason, fitsFormulaLimits } from "./formula/nodes";
import {
  type FIELD_AGGREGATIONS,
  GRANULARITIES,
  hasControlCharacter,
  isStorableText,
  nameSchema,
} from "./page-document";
import { isKnownTimeZone } from "./zone-clock";

// ── Límites ────────────────────────────────────────────────────────────────────────────

/** Tamaño máximo del documento, en bytes de su JSON en UTF-8. */
export const DATA_MODEL_MAX_BYTES = 1_048_576;
export const DATA_MODEL_MAX_TABLES = 100;
export const DATA_MODEL_MAX_RELATIONS = 300;
export const DATA_MODEL_MAX_DIMENSIONS = 1000;
export const DATA_MODEL_MAX_HIERARCHIES = 100;
export const DATA_MODEL_MAX_MEASURES = 1000;
/** Columnas de una llave, o pares de columnas de una relación. */
export const DATA_MODEL_MAX_KEY_COLUMNS = 8;
/** Fechas de una tabla además de la suya. */
export const DATA_MODEL_MAX_OTHER_DATES = 20;
export const DATA_MODEL_UNIT_MAX_LENGTH = 16;
/** Días hacia atrás en que se puede buscar una tasa. Lo que se propone al crear es otra cosa. */
export const DATA_MODEL_RATE_MAX_AGE_DAYS = 366;
/** Lo que el editor propone para `rates.maxAgeDays` (el equipo, 26-dic-2026). No se aplica solo. */
export const DATA_MODEL_RATE_SUGGESTED_AGE_DAYS = 7;
const MAX_PARAMS = 50;
const MAX_LEVELS = 20;
const MAX_OPEN_TABLES = 1000;
/** Lugares donde buscar la moneda de una fila, en orden. */
const MAX_CURRENCY_COLUMNS = 3;

// ── Piezas comunes ─────────────────────────────────────────────────────────────────────

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Una columna del resultado del dataset, con el nombre de la fuente (ADR 0038). */
const column = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
/** Código ISO 4217. Que exista no se mira: hay empresas con monedas propias. */
export const dataModelCurrencySchema = z.string().regex(/^[A-Z]{3}$/);

const described = {
  /** Cómo se llama para la persona; sin ella, se muestra el nombre. */
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).optional(),
  /** Qué es, para quien elige y para un agente. */
  description: z.string().min(1).max(1000).optional(),
};

/** Una columna de una tabla: la propia, o una a la que se llega por las relaciones. */
const tableColumn = z.strictObject({ table: nameSchema, column });

// ── Tablas ─────────────────────────────────────────────────────────────────────────────

/**
 * Cómo se lee una columna de fecha:
 * - `local`: ya es el día o la hora del reloj del negocio. Se usa tal cual.
 * - `instant`: un momento. Se convierte con la zona del modelo antes de saber en qué día cae.
 */
export const DATA_MODEL_DATE_KINDS = ["local", "instant"] as const;
export type DataModelDateKind = (typeof DATA_MODEL_DATE_KINDS)[number];

const dateColumn = z.strictObject({
  column,
  kind: z.enum(DATA_MODEL_DATE_KINDS),
  /**
   * Cada cuánto hay un dato: una de `GRANULARITIES` o un nivel del calendario del modelo. La tabla
   * no se corta más fino que esto (un presupuesto mensual no se reparte por día).
   */
  grain: nameSchema,
});

const tableCommon = {
  ...described,
  datasetId: uuid,
  /** El valor fijo de cada parámetro del dataset. Un rango de fechas es el par `[desde, hasta]`. */
  params: z
    .record(
      nameSchema,
      z.union([
        z.string().max(1000),
        z.number(),
        z.boolean(),
        z.array(z.union([z.string().max(1000), z.number()])).max(100),
      ]),
    )
    .optional(),
};
const keyColumns = z.array(column).min(1).max(DATA_MODEL_MAX_KEY_COLUMNS);

const tableSchema = z.discriminatedUnion("kind", [
  /** Movimientos, o una lista (tiendas, productos): cada fila cuenta una vez. */
  z.strictObject({
    ...tableCommon,
    kind: z.literal("rows"),
    /** Lo que identifica una fila, si la tabla lo tiene. */
    key: keyColumns.optional(),
    /** La fecha de la tabla: por ella se corta en el tiempo si no se pide otra. */
    date: dateColumn.optional(),
    /** Otras fechas de la misma tabla (la de despacho). Se piden por nombre, como una relación. */
    otherDates: z
      .record(nameSchema, z.strictObject({ ...described, ...dateColumn.shape }))
      .optional(),
  }),
  /** Fotos: cada fecha trae el estado completo (inventario, dotación). No se suman entre fechas. */
  z.strictObject({
    ...tableCommon,
    kind: z.literal("snapshot"),
    /** Lo que identifica una fila **dentro de una fecha**: la columna de fecha no va. */
    key: keyColumns,
    date: dateColumn,
    /**
     * `none`: lo que no está en una foto no existe ese día. `carry`: solo se anota cuando cambia,
     * y entre medio vale lo último de cada llave.
     */
    gaps: z.enum(["none", "carry"]),
  }),
]);

// ── Relaciones ─────────────────────────────────────────────────────────────────────────

/** Muchos a muchos no está: se rechaza. */
export const DATA_MODEL_CARDINALITIES = ["many_to_one", "one_to_one"] as const;

const relationSchema = z.strictObject({
  ...described,
  from: nameSchema,
  to: nameSchema,
  /** Los pares de columnas que tienen que ser iguales, todos. */
  on: z
    .array(z.strictObject({ from: column, to: column }))
    .min(1)
    .max(DATA_MODEL_MAX_KEY_COLUMNS),
  /** Una relación `one_to_one` se recorre en los dos sentidos; `many_to_one`, solo hacia `to`. */
  cardinality: z.enum(DATA_MODEL_CARDINALITIES),
  /**
   * La que vale cuando entre dos tablas hay más de un camino. Con uno solo no hace falta la marca;
   * con varios y ninguna marcada, la pregunta tiene que nombrar una.
   */
  default: z.boolean(),
  /**
   * La fila de destino vale entre dos días, los dos incluidos; `until` nulo en los datos es «hasta
   * hoy y después». Se compara contra una fecha del origen.
   */
  validity: z
    .strictObject({
      since: column,
      until: column,
      /** Cómo se leen `since` y `until`. */
      kind: z.enum(DATA_MODEL_DATE_KINDS),
      at: z.strictObject({ column, kind: z.enum(DATA_MODEL_DATE_KINDS) }),
    })
    .optional(),
});

// ── Dimensiones y jerarquías ───────────────────────────────────────────────────────────

const dimensionSchema = z.strictObject({
  ...described,
  ...tableColumn.shape,
  /**
   * La columna es una fecha y se puede cortar por nivel (la apertura de una tienda, por mes). La
   * fecha común de todas las tablas no va aquí: es `time.dimension`.
   */
  date: z.enum(DATA_MODEL_DATE_KINDS).optional(),
});

const hierarchySchema = z.strictObject({
  ...described,
  /** Dimensiones, de la más general a la más detallada. */
  levels: z.array(nameSchema).min(2).max(MAX_LEVELS),
});

// ── Medidas ────────────────────────────────────────────────────────────────────────────

/** Las que se pueden hacer sobre una columna de otra tabla sin contar de más si se repite. */
const REPEATABLE_AGGREGATIONS = ["count_distinct", "min", "max"] as const;
/** Las demás cuentan cada fila: su columna es siempre de la tabla de la medida. */
const ROW_AGGREGATIONS = ["sum", "avg", "count"] as const;
type Missing = Exclude<
  (typeof FIELD_AGGREGATIONS)[number],
  (typeof REPEATABLE_AGGREGATIONS)[number] | (typeof ROW_AGGREGATIONS)[number]
>;
const everyAggregation: [Missing] extends [never] ? true : Missing = true;
void everyAggregation;

/**
 * Junta una columna: una agregación de la forma de un widget (ADR 0151), con los mismos nombres. Es
 * lo único que había en la versión 1.
 */
const measureValue = z.discriminatedUnion("agg", [
  z.strictObject({ kind: z.literal("aggregate"), agg: z.enum(ROW_AGGREGATIONS), column }),
  z.strictObject({
    kind: z.literal("aggregate"),
    agg: z.enum(REPEATABLE_AGGREGATIONS),
    column,
    /**
     * La tabla de la columna, si no es la de la medida (los clientes distintos de las líneas de
     * venta, que están en la venta).
     */
    columnTable: nameSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("aggregate"), agg: z.literal("count_rows") }),
]);

/** De dónde sale la moneda de cada fila. */
const currencySource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), currency: dataModelCurrencySchema }),
  z.strictObject({
    kind: z.literal("column"),
    /** Se toma la primera que no esté vacía: la de la fila y, si falta, la de su sucursal. */
    columns: z.array(tableColumn).min(1).max(MAX_CURRENCY_COLUMNS),
    /** Si todas están vacías. Sin esto, la fila queda sin moneda: no se suma y se avisa. */
    fallback: dataModelCurrencySchema.optional(),
  }),
  /** La del espacio, la que tenga al preguntar. */
  z.strictObject({ kind: z.literal("workspace") }),
]);

const decimals = z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).optional();
const measureFormat = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("number"),
    decimals,
    /** En qué se mide (`kg`, `cajas`). Unidades distintas no se suman ni se convierten. */
    unit: z.string().min(1).max(DATA_MODEL_UNIT_MAX_LENGTH).optional(),
  }),
  z.strictObject({ kind: z.literal("percent"), decimals }),
  z.strictObject({ kind: z.literal("currency"), decimals, currency: currencySource }),
]);

/** Cómo se junta una foto en el tiempo: primero se calcula cada fecha y después se elige o promedia. */
export const DATA_MODEL_OVER_TIME = ["last", "first", "average"] as const;

const measureSchema = z.strictObject({
  ...described,
  /** La tabla de hechos: sus filas son las que se cuentan. */
  table: nameSchema,
  value: measureValue,
  /** Sin él, el valor se muestra según su tipo. */
  format: measureFormat.optional(),
  /** Obligatorio en una tabla de fotos, y solo ahí. */
  overTime: z.enum(DATA_MODEL_OVER_TIME).optional(),
});

/**
 * Una medida por fórmula (ADR 0228, punto 7). No dice su tabla: puede juntar dos de hechos, y desde
 * cuál se ve cada resumen sale de las columnas que nombra.
 */
const formulaMeasureSchema = z.strictObject({
  ...described,
  value: z.strictObject({
    kind: z.literal("formula"),
    formula: formulaNodeSchema,
    /**
     * En qué moneda están las columnas de montos que no nombran la suya. Sin ella, en la del espacio.
     * Una columna que sí la nombra se queda con la propia.
     */
    currency: currencySource.optional(),
  }),
  /**
   * Cómo se muestra. La moneda y la unidad salen de la fórmula; `unit` le pone nombre a lo que ella no
   * lo tiene (`kg` por caja).
   */
  format: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("number"),
        decimals,
        unit: z.string().min(1).max(DATA_MODEL_UNIT_MAX_LENGTH).optional(),
      }),
      z.strictObject({ kind: z.literal("percent"), decimals }),
      z.strictObject({ kind: z.literal("currency"), decimals }),
    ])
    .optional(),
  /**
   * Cómo se juntan en el tiempo los resúmenes que ella misma hace sobre fotos: obligatorio si hace
   * alguno, y solo entonces. Los de las medidas que usa van como cada una lo dice.
   */
  overTime: z.enum(DATA_MODEL_OVER_TIME).optional(),
});

// ── Tiempo, tasas y tablas abiertas ────────────────────────────────────────────────────

const timeSchema = z.strictObject({
  ...described,
  /** El nombre con que se corta por la fecha de cada tabla, la que cada una declara en `date`. */
  dimension: nameSchema,
  /** Zona IANA, por su nombre, con que se lee un `instant` y se resuelve «hoy». */
  zone: z.string().min(1).max(64),
  /** 1 lunes ... 7 domingo, como en el espacio. */
  weekStart: z.number().int().min(1).max(7),
  /** Mes en que parte el año, 1 a 12: de él salen también los trimestres. */
  yearStartMonth: z.number().int().min(1).max(12),
  /**
   * El calendario del negocio: una tabla del modelo con una fila por día. Se llega a ella por la
   * fecha de cada tabla, no por una relación.
   */
  calendar: z
    .strictObject({
      table: nameSchema,
      dayColumn: column,
      /** Niveles propios, del más general al más detallado: cada uno se compone de los de abajo. */
      levels: z.array(z.strictObject({ ...described, name: nameSchema, column })).max(MAX_LEVELS),
    })
    .optional(),
});

const ratesSchema = z.strictObject({
  table: nameSchema,
  dateColumn: column,
  dateKind: z.enum(DATA_MODEL_DATE_KINDS),
  currencyColumn: column,
  /** Cuánto vale una unidad de la moneda, en `baseCurrency`. */
  valueColumn: column,
  baseCurrency: dataModelCurrencySchema,
  /** Si falta la tasa de una fecha, vale la anterior de hasta tantos días. 0: solo la exacta. */
  maxAgeDays: z.number().int().min(0).max(DATA_MODEL_RATE_MAX_AGE_DAYS),
});

/** Con qué fecha de cada fila se busca su tasa. */
export const DATA_MODEL_RATE_DATES = ["default", "asked"] as const;

const ratesV2Schema = z.strictObject({
  ...ratesSchema.shape,
  /**
   * Con qué fecha de cada fila se busca su tasa: `default`, la de su tabla (lo que vale si no se
   * dice); `asked`, la que pide la pregunta en `relations`, si pide otra.
   */
  dateUsed: z.enum(DATA_MODEL_RATE_DATES).optional(),
});

/** Una tabla que alguien declaró sin restricción para un atributo de usuario (ADR 0032). */
const openTableSchema = z.strictObject({ table: nameSchema, attribute: nameSchema });

// ── El documento ───────────────────────────────────────────────────────────────────────

export const dataModelV1Schema = z.strictObject({
  tables: z.record(nameSchema, tableSchema),
  relations: z.record(nameSchema, relationSchema),
  dimensions: z.record(nameSchema, dimensionSchema),
  hierarchies: z.record(nameSchema, hierarchySchema),
  measures: z.record(nameSchema, measureSchema),
  /** Sin él no se corta ni se filtra por fecha común, y ninguna columna es un `instant`. */
  time: timeSchema.optional(),
  /** Sin ellas no se convierte entre monedas. */
  rates: ratesSchema.optional(),
  openTables: z.array(openTableSchema).max(MAX_OPEN_TABLES),
});

/** La versión 2 suma las medidas por fórmula y `rates.dateUsed`. */
export const dataModelV2Schema = z.strictObject({
  ...dataModelV1Schema.shape,
  measures: z.record(nameSchema, z.union([measureSchema, formulaMeasureSchema])),
  rates: ratesV2Schema.optional(),
});

/** La forma de hoy: la que devuelve `dataModelDocument.parse` y la que viaja a las pantallas. */
export const dataModelSchema = dataModelV2Schema;

export type DataModel = z.output<typeof dataModelSchema>;
export type DataModelTable = DataModel["tables"][string];
export type DataModelRelation = DataModel["relations"][string];
export type DataModelDimension = DataModel["dimensions"][string];
export type DataModelMeasure = DataModel["measures"][string];

export const dataModelDocument = defineDocument({
  kind: "data-model",
  versions: { 1: dataModelV1Schema, 2: dataModelV2Schema },
  current: dataModelSchema,
  // Lo nuevo es optativo: un modelo de la 1 dice en la 2 exactamente lo mismo.
  upgrades: { 1: (previous) => previous },
});

/** Un modelo recién creado: nada declarado. */
export function emptyDataModel(): DataModel {
  return {
    tables: {},
    relations: {},
    dimensions: {},
    hierarchies: {},
    measures: {},
    openTables: [],
  };
}

// ── Problemas ──────────────────────────────────────────────────────────────────────────

export const DATA_MODEL_PROBLEM_REASONS = [
  /** El documento pasa de `DATA_MODEL_MAX_BYTES`. */
  "document_too_large",
  /** Lo recibido no se puede escribir como JSON. */
  "not_json",
  /** Un texto con U+0000 o medio par sustituto: no se puede guardar. */
  "unstorable_text",
  /** Un texto de una línea con un salto u otro carácter de control. */
  "control_character",
  /** La tabla, la dimensión o el nivel de tiempo no está en el modelo. `params.name`. */
  "unknown_table",
  "unknown_dimension",
  "unknown_level",
  /**
   * El nombre ya es de otra pieza que se pide en el mismo lugar: medidas, dimensiones y la
   * dimensión de tiempo comparten nombres; relaciones y otras fechas, también.
   */
  "duplicate_name",
  /** La misma columna, dimensión, par o tabla abierta, dos veces en una lista. */
  "repeated",
  /** Un nivel del calendario con el nombre de uno de `GRANULARITIES`. */
  "reserved_name",
  /** El equipo no conoce esa zona horaria, o viene como desfase (`+05:30`) y no por su nombre. */
  "unknown_time_zone",
  /** Un `instant` en un modelo sin `time`: no hay zona con que leerlo. */
  "time_required",
  /** Una relación de una tabla consigo misma: va el mismo dataset como otra tabla. */
  "self_relation",
  /** Una relación con la tabla de calendario: a ella se llega por la fecha. */
  "relation_with_calendar",
  /**
   * Una relación que llega a una tabla de fotos y no usa su fecha: cada llave está una vez por foto.
   * Una `one_to_one` llega a las dos.
   */
  "snapshot_date_missing",
  /**
   * La misma columna declarada `local` en un lugar e `instant` en otro, o una relación que une una
   * de cada una: no calzaría casi ninguna fila. `params.column`, `params.kind`.
   */
  "date_kinds_differ",
  /** Dos relaciones marcadas `default` entre las mismas tablas. `params.relation`: la otra. */
  "two_defaults",
  /** La fecha de una foto dentro de su llave. */
  "date_in_key",
  /** Una tabla de fotos como calendario o como tasas. */
  "wrong_table_kind",
  /** Una medida sobre fotos que no dice cómo se junta en el tiempo, o una de movimientos que sí. */
  "over_time_required",
  "over_time_not_allowed",
  /** Contar no da un monto. */
  "currency_on_count",
  /** Desde la tabla no se llega a la otra por ninguna relación. `params.from`, `params.to`. */
  "unreachable_table",
  /** Se llega por más de un camino y las marcas no dejan uno solo. `params.paths`: dos de ellos. */
  "ambiguous_path",
  // De una medida por fórmula. Las demás razones son las del lenguaje (`FORMULA_PROBLEM_REASONS`).
  /** Ninguna tabla llega a todas las que un resumen nombra. `params.tables`. */
  "many_to_many",
  /** `COUNTROWS()` sin decir de qué tabla. */
  "table_not_named",
  /** La medida que usa tiene un problema propio, que sale aparte. `params.name`. */
  "broken_measure",
  /**
   * La fórmula dice de dónde sale la moneda y ninguna de sus columnas la toma: no están marcadas como monto en
   * su dataset, o ya nombran otra. Se sumarían montos de varias monedas como si fueran un número.
   */
  "currency_not_used",
  // Contra los datasets (`checkDataModelDatasets`).
  /** El dataset no está, no tiene versión publicada o quien revisa no lo ve. */
  "unknown_dataset",
  /** El dataset no entrega esa columna. `params.table`, `params.column`. */
  "unknown_column",
  /** El dataset entrega dos columnas con ese nombre. */
  "ambiguous_column",
  /** El tipo de la columna no sirve ahí. `params.expected`, `params.actual`. */
  "wrong_column_type",
  /** Las dos columnas de una relación no se pueden comparar. `params.left`, `params.right`. */
  "join_types_differ",
  /** Una columna `datetime` se usa como fecha y nadie declaró si es `local` o `instant`. */
  "date_kind_required",
  "unknown_parameter",
  "wrong_parameter_type",
  /** El dataset pide un valor que el modelo no fija, o lo saca de la fecha de hoy. */
  "parameter_needs_value",
  /** Aviso: la columna es un monto y la medida no dice en qué moneda está. */
  "currency_not_declared",
] as const;
export type DataModelProblemReason =
  | StructureProblemReason
  | FormulaProblemReason
  | (typeof DATA_MODEL_PROBLEM_REASONS)[number];
export type DataModelProblem = DocumentProblem<DataModelProblemReason>;

type Path = readonly PropertyKey[];
type Report = (
  path: Path,
  reason: DataModelProblemReason,
  params?: Record<string, ProblemParam>,
) => void;

const reporter =
  (out: DataModelProblem[]): Report =>
  (path, reason, params = {}) => {
    out.push({ path: jsonPointer(path), reason, params });
  };

/** El valor de un mapa, solo si es suyo: `constructor` es un nombre válido y no está en todos. */
function own<T>(map: Readonly<Record<string, T>> | undefined, name: string): T | undefined {
  return map !== undefined && Object.hasOwn(map, name) ? map[name] : undefined;
}

// ── Caminos ────────────────────────────────────────────────────────────────────────────

/** Un paso de una tabla a otra. `reverse`: una relación `one_to_one` recorrida al revés. */
export interface DataModelStep {
  readonly relation: string;
  readonly from: string;
  readonly to: string;
  readonly reverse: boolean;
}

/** Los pasos que dan las relaciones: todas, o solo las marcadas `default`. */
function stepsOf(model: DataModel, onlyMarked: boolean): DataModelStep[] {
  const steps: DataModelStep[] = [];
  for (const [relation, { from, to, ...rest }] of Object.entries(model.relations)) {
    if (onlyMarked && !rest.default) continue;
    steps.push({ relation, from, to, reverse: false });
    if (rest.cardinality === "one_to_one") {
      steps.push({ relation, from: to, to: from, reverse: true });
    }
  }
  return steps;
}

export type DataModelPath =
  | { readonly kind: "one"; readonly steps: readonly DataModelStep[] }
  | { readonly kind: "none" }
  /** Dos de los caminos posibles, para nombrarlos. */
  | {
      readonly kind: "ambiguous";
      readonly paths: readonly [readonly DataModelStep[], readonly DataModelStep[]];
    };

type StepsByOrigin = ReadonlyMap<string, readonly DataModelStep[]>;

/** El camino más corto entre dos tablas con los pasos que `allowed` deja dar, o `null`. */
function shortestPath(
  byOrigin: StepsByOrigin,
  from: string,
  to: string,
  allowed: (step: DataModelStep) => boolean,
): DataModelStep[] | null {
  const arrived = new Map<string, DataModelStep | null>([[from, null]]);
  const queue = [from];
  for (let i = 0; i < queue.length && !arrived.has(to); i += 1) {
    for (const step of byOrigin.get(queue[i] ?? "") ?? []) {
      if (arrived.has(step.to) || !allowed(step)) continue;
      arrived.set(step.to, step);
      queue.push(step.to);
    }
  }
  if (!arrived.has(to)) return null;
  const path: DataModelStep[] = [];
  for (let step = arrived.get(to); step; step = arrived.get(step.from)) path.unshift(step);
  return path;
}

/**
 * Los pasos de un camino que están en todos los caminos entre sus puntas. Avanza por el camino sin
 * usar sus pasos: hasta donde llegue así, hay cómo rodearlos. Donde ya no puede seguir, el paso que
 * viene es obligado. Mira cada paso del modelo una vez, sin enumerar caminos (podrían ser millones).
 */
function forcedSteps(
  byOrigin: StepsByOrigin,
  path: readonly DataModelStep[],
  allowed: (step: DataModelStep) => boolean,
): Set<DataModelStep> {
  const inPath = new Set(path);
  const position = new Map(path.map((step, i) => [step.to, i + 1]));
  const forced = new Set<DataModelStep>();
  const seen = new Set<string>();
  const queue: string[] = [];
  const visit = (table: string) => {
    if (seen.has(table)) return;
    seen.add(table);
    queue.push(table);
  };
  let next = 0;
  /** Hasta qué tabla del camino se llega sin usar el paso que se mira. */
  let reached = 0;
  path.forEach((step, i) => {
    visit(step.from);
    for (; next < queue.length; next += 1) {
      for (const other of byOrigin.get(queue[next] ?? "") ?? []) {
        if (inPath.has(other) || !allowed(other)) continue;
        reached = Math.max(reached, position.get(other.to) ?? 0);
        visit(other.to);
      }
    }
    if (reached <= i) forced.add(step);
  });
  return forced;
}

/** El camino más corto, otro distinto si lo hay, y los pasos que están en todos. */
function comparePaths(
  byOrigin: StepsByOrigin,
  from: string,
  to: string,
  allowed: (step: DataModelStep) => boolean,
) {
  const first = shortestPath(byOrigin, from, to, allowed);
  const inAll = forcedSteps(byOrigin, first ?? [], allowed);
  // Otro camino tiene que saltarse alguno de los que no son obligados: basta buscar sin el primero.
  const avoidable = first?.find((step) => !inAll.has(step));
  const second = avoidable
    ? shortestPath(byOrigin, from, to, (step) => step !== avoidable && allowed(step))
    : null;
  return { first, second, inAll };
}

/**
 * Cómo se llega de una tabla a otra sin pedir ninguna relación por nombre (ADR 0225, regla 3). Con un
 * solo camino, ese, con marca o sin ella. Con varios, el que va por relaciones marcadas `default`;
 * un paso que está en todos los caminos no necesita marca, porque ahí no hay nada que elegir. Si con
 * eso no queda uno solo, no se adivina: `ambiguous`.
 */
export function dataModelPaths(model: DataModel): (from: string, to: string) => DataModelPath {
  const byOrigin = new Map<string, DataModelStep[]>();
  for (const step of stepsOf(model, false)) {
    const list = byOrigin.get(step.from);
    if (list) list.push(step);
    else byOrigin.set(step.from, [step]);
  }
  const marked = new Set(
    Object.entries(model.relations).flatMap(([name, relation]) => (relation.default ? [name] : [])),
  );
  const find = (from: string, to: string): DataModelPath => {
    if (from === to) return { kind: "one", steps: [] };
    const all = comparePaths(byOrigin, from, to, () => true);
    if (!all.first) return { kind: "none" };
    if (!all.second) return { kind: "one", steps: all.first };
    const chosen = comparePaths(
      byOrigin,
      from,
      to,
      (step) => marked.has(step.relation) || all.inAll.has(step),
    );
    if (!chosen.first) return { kind: "ambiguous", paths: [all.first, all.second] };
    if (chosen.second) return { kind: "ambiguous", paths: [chosen.first, chosen.second] };
    return { kind: "one", steps: chosen.first };
  };
  const known = new Map<string, DataModelPath>();
  return (from, to) => {
    // Los nombres no llevan espacios.
    const key = `${from} ${to}`;
    let path = known.get(key);
    if (!path) {
      path = find(from, to);
      known.set(key, path);
    }
    return path;
  };
}

// ── Reglas cruzadas ────────────────────────────────────────────────────────────────────

const SIDES = ["from", "to"] as const;
const isGranularity = (level: string) => (GRANULARITIES as readonly string[]).includes(level);

/** Los niveles de tiempo del modelo: los de siempre y los de su calendario. */
export function dataModelTimeLevels(model: DataModel): string[] {
  return [...GRANULARITIES, ...(model.time?.calendar?.levels.map((level) => level.name) ?? [])];
}

/**
 * Qué se declaró de cada columna de fecha, y las declaraciones que se contradicen. Va por dataset y
 * no por tabla: el mismo dataset puede entrar dos veces, y su columna es la misma.
 */
function declaredDateKinds(model: DataModel) {
  const kinds = new Map<string, DataModelDateKind>();
  const clashes: { path: Path; column: string; kind: DataModelDateKind }[] = [];
  const key = (table: string, name: string) => {
    const id = own(model.tables, table)?.datasetId;
    return id === undefined ? undefined : `${id} ${name}`;
  };
  const declare = (table: string, name: string, kind: DataModelDateKind, path: Path) => {
    const at = key(table, name);
    if (at === undefined) return;
    const known = kinds.get(at);
    if (known === undefined) kinds.set(at, kind);
    else if (known !== kind) clashes.push({ path, column: name, kind: known });
  };
  for (const [name, table] of Object.entries(model.tables)) {
    const at = ["tables", name];
    if (table.date) declare(name, table.date.column, table.date.kind, [...at, "date", "kind"]);
    if (table.kind !== "rows") continue;
    for (const [other, date] of Object.entries(table.otherDates ?? {})) {
      declare(name, date.column, date.kind, [...at, "otherDates", other, "kind"]);
    }
  }
  for (const [name, { table, column: day, date }] of Object.entries(model.dimensions)) {
    if (date) declare(table, day, date, ["dimensions", name, "date"]);
  }
  for (const [name, { from, to, validity }] of Object.entries(model.relations)) {
    if (!validity) continue;
    const at = ["relations", name, "validity"];
    declare(to, validity.since, validity.kind, [...at, "kind"]);
    declare(to, validity.until, validity.kind, [...at, "kind"]);
    declare(from, validity.at.column, validity.at.kind, [...at, "at", "kind"]);
  }
  if (model.rates) {
    const { table, dateColumn: day, dateKind } = model.rates;
    declare(table, day, dateKind, ["rates", "dateKind"]);
  }
  const kindOf = (table: string, name: string): DataModelDateKind | undefined => {
    const at = key(table, name);
    return at === undefined ? undefined : kinds.get(at);
  };
  return { kindOf, clashes };
}

/** Cómo se lee cada columna `datetime` de un modelo, o `undefined` si nadie lo declaró. */
export const dataModelDateKinds = (
  model: DataModel,
): ((table: string, column: string) => DataModelDateKind | undefined) =>
  declaredDateKinds(model).kindOf;

/** Si de una tabla se llega a otra, y el problema de cada vez que no, o que hay más de un camino. */
function routesOf(model: DataModel, bad: Report) {
  const pathBetween = dataModelPaths(model);
  // Al calendario se llega por la fecha propia.
  const byDate = (from: string, to: string) =>
    model.time?.calendar?.table === to && own(model.tables, from)?.date !== undefined;
  const reaches = (from: string, to: string) =>
    from === to || byDate(from, to) || pathBetween(from, to).kind !== "none";
  /** Una columna que una medida toma siempre: tiene que haber un camino, y sin dudas. */
  const reach = (from: string, to: string, path: Path) => {
    if (!Object.hasOwn(model.tables, from) || !Object.hasOwn(model.tables, to)) return;
    if (from === to || byDate(from, to)) return;
    const found = pathBetween(from, to);
    if (found.kind === "none") bad(path, "unreachable_table", { from, to });
    if (found.kind === "ambiguous") {
      const paths = found.paths.map((steps) => steps.map((step) => step.relation).join(" > "));
      bad(path, "ambiguous_path", { from, to, paths });
    }
  };
  return { reaches, reach };
}

/** Lo que un esquema llano no puede decir, mirando solo el documento. */
export function checkDataModel(model: DataModel): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const { tables, relations, dimensions, measures, time, rates } = model;
  const calendar = time?.calendar;
  const levels = new Set(dataModelTimeLevels(model));

  const useTable = (name: string, path: Path): DataModelTable | undefined => {
    const table = own(tables, name);
    if (!table) bad(path, "unknown_table", { name });
    return table;
  };
  const noRepeats = (items: readonly string[], path: Path, inside: Path = []) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      if (seen.has(item)) bad([...path, i, ...inside], "repeated", { name: item });
      seen.add(item);
    });
  };
  const readable = (kind: DataModelDateKind | undefined, path: Path) => {
    if (kind === "instant" && !time) bad(path, "time_required");
  };

  // Tablas.
  for (const [name, table] of Object.entries(tables)) {
    const at = ["tables", name];
    if (table.key) noRepeats(table.key, [...at, "key"]);
    const dates: [Path, z.output<typeof dateColumn>][] = table.date
      ? [[[...at, "date"], table.date]]
      : [];
    if (table.kind === "rows") {
      for (const [other, date] of Object.entries(table.otherDates ?? {})) {
        dates.push([[...at, "otherDates", other], date]);
        if (Object.hasOwn(relations, other)) {
          bad([...at, "otherDates", other], "duplicate_name", { name: other });
        }
      }
    } else {
      const i = table.key.indexOf(table.date.column);
      if (i >= 0) bad([...at, "key", i], "date_in_key", { column: table.date.column });
    }
    for (const [path, date] of dates) {
      readable(date.kind, [...path, "kind"]);
      if (!levels.has(date.grain)) bad([...path, "grain"], "unknown_level", { name: date.grain });
    }
  }
  // Una fecha con nombre se pide sin decir su tabla: el nombre es de una sola.
  const otherDates = new Set<string>();
  for (const [name, table] of Object.entries(tables)) {
    if (table.kind !== "rows") continue;
    for (const other of Object.keys(table.otherDates ?? {})) {
      if (otherDates.has(other)) {
        bad(["tables", name, "otherDates", other], "duplicate_name", { name: other });
      }
      otherDates.add(other);
    }
  }

  // Relaciones.
  const { kindOf, clashes } = declaredDateKinds(model);
  const defaults = new Map<string, string>();
  for (const [name, relation] of Object.entries(relations)) {
    const at = ["relations", name];
    useTable(relation.from, [...at, "from"]);
    useTable(relation.to, [...at, "to"]);
    if (relation.from === relation.to) bad([...at, "to"], "self_relation", { name: relation.to });
    for (const side of SIDES) {
      if (calendar && relation[side] === calendar.table) {
        bad([...at, side], "relation_with_calendar", { name: relation[side] });
      }
    }
    noRepeats(
      relation.on.map((pair) => pair.to),
      [...at, "on"],
      ["to"],
    );
    // A las que se llega: una fila tiene que encontrar una sola.
    for (const side of relation.cardinality === "one_to_one" ? SIDES : (["to"] as const)) {
      const target = own(tables, relation[side]);
      if (target?.kind !== "snapshot") continue;
      const { column: day } = target.date;
      if (!relation.on.some((pair) => pair[side] === day)) {
        bad([...at, "on"], "snapshot_date_missing", { table: relation[side], column: day });
      }
    }
    readable(relation.validity?.kind, [...at, "validity", "kind"]);
    readable(relation.validity?.at.kind, [...at, "validity", "at", "kind"]);
    relation.on.forEach((pair, i) => {
      const left = kindOf(relation.from, pair.from);
      const right = kindOf(relation.to, pair.to);
      if (left && right && left !== right) {
        bad([...at, "on", i], "date_kinds_differ", { column: pair.to, kind: right });
      }
    });
  }
  for (const { path, ...params } of clashes) bad(path, "date_kinds_differ", params);
  for (const step of stepsOf(model, true)) {
    const key = `${step.from} ${step.to}`;
    const other = defaults.get(key);
    if (other !== undefined && other !== step.relation) {
      bad(["relations", step.relation, "default"], "two_defaults", { relation: other });
    } else defaults.set(key, step.relation);
  }

  // Dimensiones, jerarquías y medidas.
  const routes = routesOf(model, bad);
  const reach = (from: string, to: string, path: Path) => {
    if (useTable(to, path)) routes.reach(from, to, path);
  };
  for (const [name, dimension] of Object.entries(dimensions)) {
    useTable(dimension.table, ["dimensions", name, "table"]);
    readable(dimension.date, ["dimensions", name, "date"]);
    if (time?.dimension === name) bad(["dimensions", name], "duplicate_name", { name });
  }
  for (const [name, hierarchy] of Object.entries(model.hierarchies)) {
    const at = ["hierarchies", name, "levels"];
    noRepeats(hierarchy.levels, at);
    hierarchy.levels.forEach((level, i) => {
      if (!Object.hasOwn(dimensions, level)) {
        bad([...at, i], "unknown_dimension", { name: level });
      }
    });
  }
  for (const [name, measure] of Object.entries(measures)) {
    const at = ["measures", name];
    if (Object.hasOwn(dimensions, name) || time?.dimension === name) {
      bad(at, "duplicate_name", { name });
    }
    if (isFormulaMeasure(measure)) continue;
    const table = useTable(measure.table, [...at, "table"]);
    const { value, format } = measure;
    if ("columnTable" in value && value.columnTable !== undefined) {
      reach(measure.table, value.columnTable, [...at, "value", "columnTable"]);
    }
    if (table?.kind === "snapshot" && !measure.overTime) {
      bad([...at, "overTime"], "over_time_required");
    }
    if (table?.kind === "rows" && measure.overTime) {
      bad([...at, "overTime"], "over_time_not_allowed");
    }
    if (format?.kind === "currency") {
      if (isCount(value.agg)) bad([...at, "format", "kind"], "currency_on_count");
      if (format.currency.kind === "column") {
        format.currency.columns.forEach((source, i) => {
          reach(measure.table, source.table, [...at, "format", "currency", "columns", i, "table"]);
        });
      }
    }
  }

  checkModelFormulas(model, { bad, ...routes });

  // Tiempo, tasas y tablas abiertas.
  // Un desfase no: hay motores que leen su signo al revés, y no sabe de cambios de hora.
  if (time && (!/^[A-Za-z]/.test(time.zone) || !isKnownTimeZone(time.zone))) {
    bad(["time", "zone"], "unknown_time_zone", { name: time.zone });
  }
  if (calendar) {
    const at = ["time", "calendar"];
    if (useTable(calendar.table, [...at, "table"])?.kind === "snapshot") {
      bad([...at, "table"], "wrong_table_kind", { name: calendar.table });
    }
    noRepeats(
      calendar.levels.map((level) => level.name),
      [...at, "levels"],
      ["name"],
    );
    calendar.levels.forEach((level, i) => {
      if (isGranularity(level.name)) {
        bad([...at, "levels", i, "name"], "reserved_name", { name: level.name });
      }
    });
  }
  readable(rates?.dateKind, ["rates", "dateKind"]);
  if (rates && useTable(rates.table, ["rates", "table"])?.kind === "snapshot") {
    bad(["rates", "table"], "wrong_table_kind", { name: rates.table });
  }
  model.openTables.forEach((open, i) => {
    useTable(open.table, ["openTables", i, "table"]);
  });
  noRepeats(
    model.openTables.map((open) => `${open.table} ${open.attribute}`),
    ["openTables"],
  );
  return out;
}

// ── Validación del documento ───────────────────────────────────────────────────────────

export type DataModelValidation =
  | { readonly ok: true; readonly model: DataModel; readonly upgradedFrom: number | null }
  | { readonly ok: false; readonly problems: readonly DataModelProblem[] };

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * El tope de claves de cada mapa, antes del esquema: un mapa no puede decir cuántas admite, y el
 * esquema las revisaría todas.
 */
function mapSizeProblems(raw: unknown): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const cap = (value: unknown, path: Path, maximum: number): [string, unknown][] => {
    if (!isMap(value)) return [];
    const entries = Object.entries(value);
    if (entries.length <= maximum) return entries;
    bad(path, "too_many", { maximum });
    return [];
  };
  if (!isMap(raw)) return out;
  for (const [name, table] of cap(raw.tables, ["tables"], DATA_MODEL_MAX_TABLES)) {
    if (!isMap(table)) continue;
    cap(table.params, ["tables", name, "params"], MAX_PARAMS);
    cap(table.otherDates, ["tables", name, "otherDates"], DATA_MODEL_MAX_OTHER_DATES);
  }
  cap(raw.relations, ["relations"], DATA_MODEL_MAX_RELATIONS);
  cap(raw.dimensions, ["dimensions"], DATA_MODEL_MAX_DIMENSIONS);
  cap(raw.hierarchies, ["hierarchies"], DATA_MODEL_MAX_HIERARCHIES);
  for (const [name, measure] of cap(raw.measures, ["measures"], DATA_MODEL_MAX_MEASURES)) {
    const formula = isMap(measure) && isMap(measure.value) ? measure.value.formula : undefined;
    if (!fitsFormulaLimits(formula)) {
      bad(["measures", name, "value", "formula"], "too_large", { maximum: FORMULA_MAX_NODES });
    }
  }
  return out;
}

/**
 * Lo que ningún campo puede traer: un texto que no se puede guardar, y la clave `__proto__`, que
 * los mapas del esquema descartan sin avisar. Recorre el documento como llegó, ya aceptado por el
 * esquema: no anida más de lo que el esquema dice.
 */
function textProblems(raw: unknown): DataModelProblem[] {
  const out: DataModelProblem[] = [];
  const bad = reporter(out);
  const visit = (node: unknown, path: Path): void => {
    if (typeof node === "string") {
      if (!isStorableText(node)) bad(path, "unstorable_text");
      // Una descripción puede tener párrafos. El nombre de una columna es de la fuente.
      else if ((path.at(-1) === "label" || path.at(-1) === "unit") && hasControlCharacter(node)) {
        bad(path, "control_character");
      }
    } else if (Array.isArray(node)) {
      node.forEach((item: unknown, i) => {
        visit(item, [...path, i]);
      });
    } else if (isMap(node)) {
      for (const [key, value] of Object.entries(node)) {
        if (key === "__proto__") bad([...path, key], "unknown_key");
        else visit(value, [...path, key]);
      }
    }
  };
  visit(raw, []);
  return out;
}

/**
 * Valida un modelo de cualquier versión, sin mirar sus datasets. Responde con todos los problemas,
 * cada uno con su ruta y su razón, o con el modelo en la versión actual. Es lo que llama quien
 * guarda, antes de `checkDataModelDatasets`.
 */
export function validateDataModel(raw: unknown): DataModelValidation {
  const refuse = (problems: readonly DataModelProblem[]): DataModelValidation => ({
    ok: false,
    problems: finishProblems(problems),
  });
  const whole = (reason: DataModelProblemReason, params: Record<string, ProblemParam> = {}) =>
    refuse([{ path: "", reason, params }]);
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    // Un ciclo, un BigInt o más anidación de la que cabe.
    return whole("not_json");
  }
  if (new TextEncoder().encode(text ?? "").length > DATA_MODEL_MAX_BYTES) {
    return whole("document_too_large", { maximum: DATA_MODEL_MAX_BYTES });
  }
  const sizes = mapSizeProblems(raw);
  if (sizes.length > 0) return refuse(sizes);
  const structure = checkDocumentStructure(dataModelDocument, raw);
  if (!structure.ok) return refuse(structure.problems);
  // Con la estructura rota, las reglas cruzadas tendrían que adivinar.
  const problems = [...textProblems(raw), ...checkDataModel(structure.value)];
  if (problems.length > 0) return refuse(problems);
  return { ok: true, model: structure.value, upgradedFrom: structure.upgradedFrom };
}

// ── Contra los datasets ────────────────────────────────────────────────────────────────

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DAYS: readonly DatasetColumnType[] = ["date", "datetime"];
const ORDERED: readonly DatasetColumnType[] = [...NUMBERS, ...DAYS, "text", "boolean", "time"];
/**
 * Los que se pueden comparar por igualdad sin duda. Un `float` no: dos cuentas de lo mismo difieren
 * en el último dígito, y la fila quedaría sin pareja.
 */
const COMPARABLE: readonly DatasetColumnType[] = [
  "text",
  "integer",
  "decimal",
  "boolean",
  "date",
  "datetime",
  "time",
];
/** Los que se pueden agrupar, y contar sin repetir. */
const GROUPABLE: readonly DatasetColumnType[] = [...COMPARABLE, "float"];

type ColumnAggregation = (typeof FIELD_AGGREGATIONS)[number];

const isCount = (agg: string) =>
  agg === "count" || agg === "count_distinct" || agg === "count_rows";

/** Los tipos sobre los que vale una agregación. Con formato de número, el resultado tiene que serlo. */
function aggregable(agg: ColumnAggregation, asNumber: boolean): readonly DatasetColumnType[] {
  if (agg === "count") return DATASET_COLUMN_TYPES;
  if (agg === "count_distinct") return GROUPABLE;
  if (agg === "sum" || agg === "avg" || asNumber) return NUMBERS;
  return ORDERED;
}

/** Lo que se puede nombrar en una fórmula. Que el tipo sirva para esa cuenta lo dice la fórmula. */
const IN_FORMULA: readonly DatasetColumnType[] = DATASET_COLUMN_TYPES.filter(
  (type) => type !== "binary",
);

/** La tabla de la columna que junta una medida. */
export const dataModelColumnTable = (measure: DataModelAggregateMeasure): string =>
  ("columnTable" in measure.value ? measure.value.columnTable : undefined) ?? measure.table;

/**
 * Lo que entrega una medida que junta una columna: su tipo, y en qué está según la columna. `null` si la
 * columna no se conoce, porque su dataset no está.
 */
function aggregateResult(
  measure: DataModelAggregateMeasure,
  columnOf: (table: string, name: string) => DatasetColumn | undefined,
): DatasetColumn | null {
  const { value } = measure;
  if (isCount(value.agg) || !("column" in value)) return plainColumn("", "integer");
  const column = columnOf(dataModelColumnTable(measure), value.column);
  if (!column) return null;
  // El promedio de enteros tiene decimales.
  return value.agg === "avg" && column.type === "integer" ? { ...column, type: "decimal" } : column;
}

/** Los datasets del modelo, sin repetir y en orden: los que hay que traer para revisarlo. */
export function dataModelDatasetIds(model: DataModel): string[] {
  return [...new Set(Object.values(model.tables).map((table) => table.datasetId))].sort();
}

function parameterValueFits(parameter: DatasetParameter, value: unknown): boolean {
  const isDay = (item: unknown) => typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item);
  switch (parameter.type) {
    case "text":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return isDay(value);
    case "date_range":
      return Array.isArray(value) && value.length === 2 && value.every(isDay);
    case "list": {
      const item = parameter.itemType === "text" ? "string" : "number";
      return Array.isArray(value) && value.every((one) => typeof one === item);
    }
    case "choice":
      return parameter.options.some((option) => option.value === value);
  }
}

/** Si el parámetro ya tiene un valor que no cambia con el día en que se pregunta. */
function hasFixedDefault(parameter: DatasetParameter): boolean {
  if (parameter.default === null) return !parameter.required;
  if (parameter.type === "date" || parameter.type === "date_range") {
    return parameter.default.kind === "fixed";
  }
  return true;
}

export interface DataModelDatasetCheck {
  /** Lo que depende de cada uno no se entrega. */
  readonly problems: readonly DataModelProblem[];
  /** No impiden guardar ni calcular. */
  readonly warnings: readonly DataModelProblem[];
  /** De cada medida por fórmula sin problemas, qué es cada parte: lo necesita quien la calcula. */
  readonly formulas: ModelFormulaKinds;
}

/**
 * Revisa un modelo ya válido contra los datasets que nombra: que cada columna siga ahí y sirva para
 * lo que se usa, y que ningún parámetro quede suelto. `datasets` va por id; uno que falta es un
 * problema de cada tabla que lo usa, no un error.
 *
 * Que un dataset use variables de la persona no se ve aquí: está en el texto de su consulta, y lo
 * mira quien la tiene.
 */
export function checkDataModelDatasets(
  model: DataModel,
  datasets: ReadonlyMap<string, Pick<DatasetDefinition, "columns" | "parameters">>,
  /** La moneda del espacio: la de un monto que nadie nombra (ADR 0223). */
  workspaceCurrency: string | null = null,
): DataModelDatasetCheck {
  const problems: DataModelProblem[] = [];
  const warnings: DataModelProblem[] = [];
  const bad = reporter(problems);

  const columnsOf = new Map<string, Map<string, DatasetColumn | "twice">>();
  for (const [name, table] of Object.entries(model.tables)) {
    const dataset = datasets.get(table.datasetId);
    if (!dataset) {
      bad(["tables", name, "datasetId"], "unknown_dataset", { id: table.datasetId });
      continue;
    }
    const byName = new Map<string, DatasetColumn | "twice">();
    for (const one of dataset.columns) byName.set(one.name, byName.has(one.name) ? "twice" : one);
    columnsOf.set(name, byName);
    const parameters = new Map(dataset.parameters.map((one) => [one.name, one]));
    for (const [key, value] of Object.entries(table.params ?? {})) {
      const parameter = parameters.get(key);
      const path = ["tables", name, "params", key];
      if (!parameter) bad(path, "unknown_parameter", { name: key });
      else if (!parameterValueFits(parameter, value)) {
        bad(path, "wrong_parameter_type", { expected: parameter.type });
      }
    }
    for (const parameter of dataset.parameters) {
      if (own(table.params, parameter.name) === undefined && !hasFixedDefault(parameter)) {
        bad(["tables", name, "params", parameter.name], "parameter_needs_value", {
          name: parameter.name,
        });
      }
    }
  }

  /** La columna, si está una sola vez y su tipo sirve. La tabla que falta ya se dijo. */
  const use = (
    table: string,
    name: string,
    path: Path,
    expected: readonly DatasetColumnType[],
  ): DatasetColumn | undefined => {
    const columns = columnsOf.get(table);
    if (!columns) return undefined;
    const found = columns.get(name);
    if (!found) bad(path, "unknown_column", { table, column: name });
    else if (found === "twice") bad(path, "ambiguous_column", { table, column: name });
    else if (!expected.includes(found.type)) {
      bad(path, "wrong_column_type", { table, column: name, expected, actual: found.type });
    } else return found;
    return undefined;
  };
  /** Un `instant` es un momento con su hora; con detalle de horas, la columna tiene que traerlas. */
  const dayTypes = (kind: DataModelDateKind, grain = "day"): readonly DatasetColumnType[] =>
    kind === "instant" || grain === "hour" ? ["datetime"] : DAYS;
  const { kindOf } = declaredDateKinds(model);
  /** Un `datetime` puede ser la hora del negocio o un momento: lo dice una persona, no se supone. */
  const declared = (table: string, found: DatasetColumn | undefined, path: Path) => {
    if (found?.type === "datetime" && !kindOf(table, found.name)) {
      bad(path, "date_kind_required", { table, column: found.name });
    }
  };

  for (const [name, table] of Object.entries(model.tables)) {
    const at = ["tables", name];
    table.key?.forEach((one, i) => {
      use(name, one, [...at, "key", i], COMPARABLE);
    });
    if (table.date) {
      const { column: day, kind, grain } = table.date;
      use(name, day, [...at, "date", "column"], dayTypes(kind, grain));
    }
    if (table.kind !== "rows") continue;
    for (const [other, date] of Object.entries(table.otherDates ?? {})) {
      const path = [...at, "otherDates", other, "column"];
      use(name, date.column, path, dayTypes(date.kind, date.grain));
    }
  }
  for (const [name, relation] of Object.entries(model.relations)) {
    const at = ["relations", name];
    relation.on.forEach((pair, i) => {
      const left = use(relation.from, pair.from, [...at, "on", i, "from"], COMPARABLE);
      const right = use(relation.to, pair.to, [...at, "on", i, "to"], COMPARABLE);
      // Entero y decimal se comparan por su valor. Un texto con dígitos no es un número.
      const family = (type: DatasetColumnType) => (NUMBERS.includes(type) ? "number" : type);
      if (left && right && family(left.type) !== family(right.type)) {
        bad([...at, "on", i], "join_types_differ", { left: left.type, right: right.type });
      }
      // Sin declarar ninguna, se comparan tal cual. Con una sola, no se sabe si son lo mismo.
      if (kindOf(relation.to, pair.to)) declared(relation.from, left, [...at, "on", i, "from"]);
      if (kindOf(relation.from, pair.from)) declared(relation.to, right, [...at, "on", i, "to"]);
    });
    if (relation.validity) {
      const { since, until, kind, at: moment } = relation.validity;
      use(relation.to, since, [...at, "validity", "since"], dayTypes(kind));
      use(relation.to, until, [...at, "validity", "until"], dayTypes(kind));
      const path = [...at, "validity", "at", "column"];
      use(relation.from, moment.column, path, dayTypes(moment.kind));
    }
  }
  for (const [name, dimension] of Object.entries(model.dimensions)) {
    const expected = dimension.date ? dayTypes(dimension.date) : GROUPABLE;
    const at = ["dimensions", name];
    const found = use(dimension.table, dimension.column, [...at, "column"], expected);
    declared(dimension.table, found, [...at, "date"]);
  }
  for (const [name, measure] of Object.entries(model.measures)) {
    if (isFormulaMeasure(measure)) continue;
    const at = ["measures", name];
    const { value, format } = measure;
    if (value.agg !== "count_rows") {
      const table = dataModelColumnTable(measure);
      const expected = aggregable(value.agg, format !== undefined);
      const found = use(table, value.column, [...at, "value", "column"], expected);
      // El primero o el último se muestra como fecha: hay que saber leerlo.
      if (value.agg === "min" || value.agg === "max") {
        declared(table, found, [...at, "value", "column"]);
      }
      if (found?.format === "currency" && !isCount(value.agg) && format?.kind !== "currency") {
        reporter(warnings)([...at, "format"], "currency_not_declared", {
          table,
          column: value.column,
        });
      }
    }
    if (format?.kind === "currency" && format.currency.kind === "column") {
      format.currency.columns.forEach((source, i) => {
        const path = [...at, "format", "currency", "columns", i, "column"];
        use(source.table, source.column, path, ["text"]);
      });
    }
  }
  const failed = new Set(problems.map((one) => one.path.split("/").slice(0, 3).join("/")));
  const formulas = checkModelFormulaKinds(model, {
    bad,
    warn: reporter(warnings),
    ...routesOf(model, bad),
    column: (table, name, path, types = IN_FORMULA) => {
      const found = use(table, name, path, types);
      declared(table, found, path);
      return found;
    },
    aggregate: (name, measure) => {
      // Los suyos ya se revisaron arriba.
      if (failed.has(jsonPointer(["measures", name]))) return null;
      return aggregateResult(measure, (table, column) => {
        const found = columnsOf.get(table)?.get(column);
        return found === "twice" ? undefined : found;
      });
    },
    workspaceCurrency,
  });
  const calendar = model.time?.calendar;
  if (calendar) {
    const at = ["time", "calendar"];
    use(calendar.table, calendar.dayColumn, [...at, "dayColumn"], ["date"]);
    calendar.levels.forEach((level, i) => {
      const path = [...at, "levels", i, "column"];
      declared(calendar.table, use(calendar.table, level.column, path, COMPARABLE), path);
    });
  }
  if (model.rates) {
    const { table, dateColumn: day, dateKind, currencyColumn, valueColumn } = model.rates;
    use(table, day, ["rates", "dateColumn"], dayTypes(dateKind));
    use(table, currencyColumn, ["rates", "currencyColumn"], ["text"]);
    use(table, valueColumn, ["rates", "valueColumn"], NUMBERS);
  }
  return {
    problems: finishProblems(problems),
    warnings: finishProblems(warnings),
    formulas,
  };
}

/** Le pone la versión a un modelo. Lanza si no calza con el esquema; lo demás es de `validateDataModel`. */
export const serializeDataModel = (model: DataModel) => dataModelDocument.serialize(model);
