/**
 * Conjunto de datos (dataset): una consulta guardada que consumen las páginas y el agente. Este
 * archivo define lo que acompaña al texto de la consulta en cada versión: los parámetros
 * declarados y el esquema del resultado. Es un documento guardado, con su versión de esquema
 * (ADR 0005), y lo leen igual el editor, el motor de consultas y el agente.
 *
 * El texto de la consulta no va aquí: se guarda aparte, como texto, para poder buscarlo.
 *
 * Los esquemas son llanos, sin validaciones con funciones: la copia congelada de cada versión
 * los describe completos. Lo que un esquema llano no puede decir (nombres que no se repiten,
 * un valor por defecto que no calza con su tipo, un mínimo mayor que el máximo) lo revisa
 * `checkDatasetDefinition`, que se llama al guardar.
 */
import { z } from "zod";
import { defineDocument } from "./documents";
import { DATASET_COLUMN_MAX_DECIMALS } from "./format";
import { isKnownTimeZone, isZoneName } from "./zone-clock";

// ── Límites ────────────────────────────────────────────────────────────────────────────

export const DATASET_NAME_MAX_LENGTH = 120;
export const DATASET_DESCRIPTION_MAX_LENGTH = 1000;
export const DATASET_NOTE_MAX_LENGTH = 500;
/** Largo máximo del texto de una consulta. Más que esto no es una consulta, es un archivo. */
export const DATASET_QUERY_MAX_LENGTH = 100_000;
export const DATASET_FOLDER_MAX_DEPTH = 4;
export const DATASET_FOLDER_SEGMENT_MAX_LENGTH = 60;
export const DATASET_MAX_PARAMETERS = 50;
export const DATASET_MAX_COLUMNS = 1000;
export const DATASET_COLUMN_NAME_MAX_LENGTH = 300;
const MAX_OPTIONS = 200;
const MAX_LIST_ITEMS = 100;
const TEXT_MAX = 1000;

/** Los nombres con que el servidor llena las variables de contexto: no se declaran. */
export const RESERVED_PARAMETER_NAMES = ["user", "workspace", "now"] as const;

// ── Parámetros declarados ──────────────────────────────────────────────────────────────

export const DATASET_PARAMETER_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "date_range",
  "list",
  "choice",
] as const;
export type DatasetParameterType = (typeof DATASET_PARAMETER_TYPES)[number];

/** Se escribe `{{nombre}}` en la consulta: minúsculas, dígitos y guion bajo. */
const nameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "must be a plain lowercase name");
const labelSchema = z.string().min(1).max(80).nullable();
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD");
const nullableInt = z.number().int().min(0).max(1_000_000).nullable();
const nullableNumber = z.number().min(-1e15).max(1e15).nullable();

/** Una fecha por defecto: fija o relativa a hoy, en la zona horaria del espacio. */
export const DATE_PRESETS = ["today", "yesterday"] as const;
const dateDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: dateText }),
  z.strictObject({ kind: z.literal("relative"), preset: z.enum(DATE_PRESETS) }),
]);

/**
 * Un rango por defecto: fijo, o relativo a hoy. Los relativos se resuelven en la zona horaria
 * del espacio y llegan a la consulta como dos fechas concretas. `days` solo cuenta con
 * `last_days`, y va vacío en los demás.
 */
export const RANGE_PRESETS = [
  "today",
  "yesterday",
  "last_days",
  "this_week",
  "this_month",
  "this_year",
] as const;
const rangeDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), from: dateText, to: dateText }),
  z.strictObject({
    kind: z.literal("relative"),
    preset: z.enum(RANGE_PRESETS),
    days: z.number().int().min(1).max(3660).nullable(),
    /** `false`: el período en curso. `true`: el anterior de igual largo (semana pasada, ...). */
    previous: z.boolean(),
  }),
]);

const optionSchema = z.strictObject({
  value: z.string().min(1).max(200),
  label: z.string().min(1).max(100).nullable(),
});

const common = { name: nameSchema, label: labelSchema, required: z.boolean() };

const textParameter = z.strictObject({
  ...common,
  type: z.literal("text"),
  default: z.string().max(TEXT_MAX).nullable(),
  validation: z.strictObject({
    minLength: nullableInt,
    maxLength: nullableInt,
  }),
});
const numberParameter = z.strictObject({
  ...common,
  type: z.literal("number"),
  default: nullableNumber,
  validation: z.strictObject({
    min: nullableNumber,
    max: nullableNumber,
    integer: z.boolean(),
  }),
});
const booleanParameter = z.strictObject({
  ...common,
  type: z.literal("boolean"),
  default: z.boolean().nullable(),
});
const dateParameter = z.strictObject({
  ...common,
  type: z.literal("date"),
  default: dateDefaultSchema.nullable(),
  validation: z.strictObject({ min: dateText.nullable(), max: dateText.nullable() }),
});
const dateRangeFields = {
  ...common,
  type: z.literal("date_range"),
  default: rangeDefaultSchema.nullable(),
  validation: z.strictObject({ maxDays: z.number().int().min(1).max(36_600).nullable() }),
};
const listParameter = z.strictObject({
  ...common,
  type: z.literal("list"),
  itemType: z.enum(["text", "number"]),
  default: z
    .array(z.union([z.string().max(TEXT_MAX), z.number().min(-1e15).max(1e15)]))
    .max(MAX_LIST_ITEMS)
    .nullable(),
  validation: z.strictObject({
    maxItems: z.number().int().min(1).max(MAX_LIST_ITEMS).nullable(),
  }),
});
const choiceParameter = z.strictObject({
  ...common,
  type: z.literal("choice"),
  options: z.array(optionSchema).min(1).max(MAX_OPTIONS),
  default: z.string().max(200).nullable(),
});

/**
 * Un parámetro como lo lee el motor de consultas: nombre, tipo, valor por defecto y límites. Es
 * el parámetro de las versiones 1 y 2 de la definición, y el que guardan las consultas largas y
 * piden las consultas sueltas: nada de lo que el motor necesita cambió en la versión 3.
 */
export const queryParameterSchema = z.discriminatedUnion("type", [
  textParameter,
  numberParameter,
  booleanParameter,
  dateParameter,
  z.strictObject(dateRangeFields),
  listParameter,
  choiceParameter,
]);

export type QueryParameter = z.output<typeof queryParameterSchema>;

/**
 * Un parámetro de la definición del dataset, la versión 3 (ADR 0176). El rango de fechas
 * suma `column`: la columna del resultado que trae la fecha que el rango filtra, o el tramo que
 * sale de ella (la semana, el mes). `null`: no se sabe, y una comparación de período no se puede
 * hacer sobre una serie de fechas, solo sobre totales. Lo sabe quien escribe la consulta: por
 * eso va en el dataset y no en la página.
 */
export const datasetParameterSchema = z.discriminatedUnion("type", [
  textParameter,
  numberParameter,
  booleanParameter,
  dateParameter,
  z.strictObject({
    ...dateRangeFields,
    column: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH).nullable(),
  }),
  listParameter,
  choiceParameter,
]);

export type DatasetParameter = z.output<typeof datasetParameterSchema>;

/** Lo que el motor lee de un parámetro: el mismo, sin lo que solo dice la definición. */
export function queryParameterOf(parameter: DatasetParameter): QueryParameter {
  if (parameter.type !== "date_range") return parameter;
  const { column: _column, ...rest } = parameter;
  return rest;
}

// ── Esquema del resultado ──────────────────────────────────────────────────────────────

/**
 * Los tipos comunes del contrato de los conectores. Se repiten aquí porque `core` no importa a
 * nadie; una prueba de la app comprueba que sigan siendo los mismos.
 */
export const DATASET_COLUMN_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
  "json",
  "binary",
] as const;
export type DatasetColumnType = (typeof DATASET_COLUMN_TYPES)[number];

/**
 * Cómo se muestra el valor de una columna. Solo dice la forma: la moneda, el idioma y la zona
 * horaria salen de la configuración del espacio cuando se muestra (nada va fijo aquí).
 */
export const DATASET_COLUMN_FORMATS = [
  "number",
  "percent",
  "currency",
  "date",
  "datetime",
  /** Número sin separador de miles: un año, un código. */
  "plain",
] as const;
export type DatasetColumnFormat = (typeof DATASET_COLUMN_FORMATS)[number];

/** Una columna es dimensión (se agrupa, se filtra) o medida (se suma, se promedia). */
export const DATASET_COLUMN_ROLES = ["dimension", "measure"] as const;
export type DatasetColumnRole = (typeof DATASET_COLUMN_ROLES)[number];

export const DATASET_COLUMN_LABEL_MAX_LENGTH = 80;
export const DATASET_COLUMN_UNIT_MAX_LENGTH = 16;

/** La columna como la dio la fuente, la versión 1 del documento. */
const datasetColumnV1Schema = z.strictObject({
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
});

/** La columna de las versiones 2 y 3: sus formatos de entonces, sin moneda ni unidad. */
const datasetColumnV2Schema = z.strictObject({
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).nullable(),
  format: z.enum(["number", "percent", "currency", "date", "datetime"]).nullable(),
  decimals: z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).nullable(),
  role: z.enum(DATASET_COLUMN_ROLES),
});

export const datasetColumnSchema = z.strictObject({
  /** Nombre como lo da la fuente (ver `normalizeResultColumns` para vacíos y largos). */
  name: z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH),
  type: z.enum(DATASET_COLUMN_TYPES),
  /** Cómo se llama la columna para quien mira; vacío, se muestra el nombre. */
  label: z.string().min(1).max(DATASET_COLUMN_LABEL_MAX_LENGTH).nullable(),
  /** Vacío, se muestra según el tipo. */
  format: z.enum(DATASET_COLUMN_FORMATS).nullable(),
  /** Decimales con que se muestra un número; vacío, los que traiga. */
  decimals: z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).nullable(),
  /** La moneda de un monto (ISO 4217); vacío, la del espacio. Solo con el formato `currency`. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  /** En qué se mide un número (`kg`, `km`, `cajas`), escrito por quien edita. Solo con `number`. */
  unit: z.string().min(1).max(DATASET_COLUMN_UNIT_MAX_LENGTH).nullable(),
  role: z.enum(DATASET_COLUMN_ROLES),
});
export type DatasetColumn = z.output<typeof datasetColumnSchema>;

const NUMERIC_TYPES: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DATE_TYPES: readonly DatasetColumnType[] = ["date", "datetime"];

/** Los números son medidas por defecto; todo lo demás, dimensiones. */
export function defaultColumnRole(type: DatasetColumnType): DatasetColumnRole {
  return NUMERIC_TYPES.includes(type) ? "measure" : "dimension";
}

/** Una columna sin ajustes: lo que sale de medir un resultado. */
export function plainColumn(name: string, type: DatasetColumnType): DatasetColumn {
  return {
    name,
    type,
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: defaultColumnRole(type),
  };
}

/** ¿Este formato tiene sentido para este tipo? Un número no se muestra como fecha. */
export function formatFitsType(format: DatasetColumnFormat, type: DatasetColumnType): boolean {
  if (format === "date") return DATE_TYPES.includes(type);
  if (format === "datetime") return type === "datetime";
  return NUMERIC_TYPES.includes(type);
}

/** Los formatos de número: los únicos con los que valen los decimales. */
export function isNumberFormat(format: DatasetColumnFormat): boolean {
  return format === "number" || format === "percent" || format === "currency" || format === "plain";
}

// ── El documento ───────────────────────────────────────────────────────────────────────

const datasetDefinitionV1Schema = z.strictObject({
  parameters: z.array(queryParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columnas del último resultado medido. Vacío mientras no se haya medido ninguno. */
  columns: z.array(datasetColumnV1Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Versión 2 (tarea 14): cada columna lleva sus ajustes (etiqueta, formato, decimales y si es
 * dimensión o medida).
 */
const datasetDefinitionV2Schema = z.strictObject({
  parameters: z.array(queryParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columnas del último resultado medido. Vacío mientras no se haya medido ninguno. */
  columns: z.array(datasetColumnV2Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Versión 3 (ADR 0176): cada rango de fechas dice qué columna del resultado trae la fecha
 * que filtra (`column`).
 */
const datasetDefinitionV3Schema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columnas del último resultado medido. Vacío mientras no se haya medido ninguno. */
  columns: z.array(datasetColumnV2Schema).max(DATASET_MAX_COLUMNS),
});

/**
 * Versión 4 (ADR 0223): cada columna dice su moneda o su unidad, y suma el número sin separador de
 * miles.
 */
const datasetDefinitionV4Schema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columnas del último resultado medido. Vacío mientras no se haya medido ninguno. */
  columns: z.array(datasetColumnSchema).max(DATASET_MAX_COLUMNS),
});

// ── Datasets que leen de otros (F4 tarea 4, ADR 0275) ──────────────────────────────────

export const DATASET_MAX_REFERENCES = 50;
/** El largo de un nombre de tabla en el almacén, en bytes: es el de la base. */
export const DATASET_REFERENCE_NAME_MAX_BYTES = 63;

/**
 * El nombre con que la consulta lee otro dataset: se escribe como una tabla, sin comillas, con
 * las letras de cualquier idioma. Sin mayúsculas, porque la base las pasa a minúsculas. El
 * documento guardado admite lo que la base toma como nombre; lo que se puede elegir lo mira
 * `checkDatasetDefinition` al guardar (un documento no puede guardar reglas con marcas Unicode).
 */
export const DATASET_REFERENCE_NAME_PATTERN = /^[a-z_\u0080-\uFFFF][a-z0-9_\u0080-\uFFFF]{0,62}$/;
const REFERENCE_NAME_LETTERS = /^[\p{Ll}\p{Lm}\p{Lo}_][\p{Ll}\p{Lm}\p{Lo}\p{M}\p{Nd}_]*$/u;

const datasetIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const columnNameSchema = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);

export const datasetReferenceSchema = z.strictObject({
  name: z.string().regex(DATASET_REFERENCE_NAME_PATTERN, "must be a plain lowercase name"),
  datasetId: datasetIdSchema,
});
export type DatasetReference = z.output<typeof datasetReferenceSchema>;

/** La zona con que se cortó un instante, por su nombre; `null` si era una fecha o una hora de reloj. */
const cutZoneSchema = z.string().min(1).max(64).nullable();

/**
 * Cómo se cortó la fecha de una columna de un resumen: el nivel y el calendario con que se cortó.
 * Nada se da por supuesto, porque otra semana u otro año fiscal dan otras cifras. El valor de la
 * columna es el primer día del período (con `hour`, la hora).
 */
export const datasetSummaryCutSchema = z.discriminatedUnion("grain", [
  z.strictObject({ grain: z.literal("hour"), zone: cutZoneSchema }),
  z.strictObject({ grain: z.literal("day"), zone: cutZoneSchema }),
  z.strictObject({
    grain: z.literal("week"),
    /** 1 lunes ... 7 domingo. */
    weekStart: z.number().int().min(1).max(7),
    zone: cutZoneSchema,
  }),
  z.strictObject({ grain: z.literal("month"), zone: cutZoneSchema }),
  z.strictObject({
    grain: z.literal("quarter"),
    /** Mes en que parte el año, 1 a 12: de él salen los trimestres. */
    yearStartMonth: z.number().int().min(1).max(12),
    zone: cutZoneSchema,
  }),
  z.strictObject({
    grain: z.literal("year"),
    yearStartMonth: z.number().int().min(1).max(12),
    zone: cutZoneSchema,
  }),
]);
export type DatasetSummaryCut = z.output<typeof datasetSummaryCutSchema>;

/**
 * Qué trae una columna de un resumen. `group`: una columna del detalle por la que se agrupa (una
 * fecha, además, con cómo se cortó; `null`, tal cual). Lo demás es una cuenta sobre una columna
 * del detalle. El promedio no se guarda: se guardan la suma y el conteo. `count` sin columna del
 * detalle cuenta las filas de cada grupo.
 */
export const datasetSummaryColumnSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("group"),
    column: columnNameSchema,
    source: columnNameSchema,
    cut: datasetSummaryCutSchema.nullable(),
  }),
  z.strictObject({ kind: z.literal("sum"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({ kind: z.literal("min"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({ kind: z.literal("max"), column: columnNameSchema, source: columnNameSchema }),
  z.strictObject({
    kind: z.literal("count"),
    column: columnNameSchema,
    source: columnNameSchema.nullable(),
  }),
]);
export type DatasetSummaryColumn = z.output<typeof datasetSummaryColumnSchema>;

/** Qué dataset resume este, y qué trae cada columna. Las columnas que no se nombran no dicen nada. */
export const datasetSummaryOfSchema = z.strictObject({
  datasetId: datasetIdSchema,
  columns: z.array(datasetSummaryColumnSchema).min(1).max(DATASET_MAX_COLUMNS),
});
export type DatasetSummaryOf = z.output<typeof datasetSummaryOfSchema>;

/**
 * Versión 5 (F4 tarea 4, ADR 0275): el dataset puede leer de otros datasets guardados
 * (`references`, cada uno con el nombre de tabla con que se escribe en la consulta) y declararse
 * resumen de uno (`summaryOf`). Si más adelante suma un formato `duration` (ADR 0164), va en una
 * versión 6 con su conversión.
 */
export const datasetDefinitionSchema = z.strictObject({
  parameters: z.array(datasetParameterSchema).max(DATASET_MAX_PARAMETERS),
  /** Columnas del último resultado medido. Vacío mientras no se haya medido ninguno. */
  columns: z.array(datasetColumnSchema).max(DATASET_MAX_COLUMNS),
  /** Vacío en un dataset que consulta una conexión. */
  references: z.array(datasetReferenceSchema).max(DATASET_MAX_REFERENCES),
  summaryOf: datasetSummaryOfSchema.nullable(),
});

export type DatasetDefinition = z.output<typeof datasetDefinitionSchema>;

/** De la 1 a la 2: las columnas siguen igual y parten sin ajustes. */
function upgradeDefinitionV1(previous: unknown): unknown {
  const old = datasetDefinitionV1Schema.parse(previous);
  return {
    ...old,
    columns: old.columns.map((c) => {
      const { currency: _currency, unit: _unit, ...column } = plainColumn(c.name, c.type);
      return column;
    }),
  };
}

/**
 * De la 2 a la 3: todo rango de fechas parte sin columna (`column: null`). Nadie la dijo, y
 * adivinarla por el tipo o el nombre sería suponer justo lo que la versión 3 viene a no suponer.
 * Con `null` una comparación de período sigue comparando totales, y niega las series de fechas
 * (`date_dimension_unproven`) hasta que quien escribe la consulta elija la columna.
 */
function upgradeDefinitionV2(previous: unknown): unknown {
  const old = datasetDefinitionV2Schema.parse(previous);
  return {
    ...old,
    parameters: old.parameters.map((p) => (p.type === "date_range" ? { ...p, column: null } : p)),
  };
}

/** De la 3 a la 4: ninguna columna dice moneda ni unidad, así que se escriben como antes. */
function upgradeDefinitionV3(previous: unknown): unknown {
  const old = datasetDefinitionV3Schema.parse(previous);
  return { ...old, columns: old.columns.map((c) => ({ ...c, currency: null, unit: null })) };
}

/** De la 4 a la 5: todo dataset de antes consulta su conexión y no se declara resumen de nada. */
function upgradeDefinitionV4(previous: unknown): unknown {
  const old = datasetDefinitionV4Schema.parse(previous);
  return { ...old, references: [], summaryOf: null };
}

export const datasetDefinitionDocument = defineDocument({
  kind: "dataset-definition",
  versions: {
    1: datasetDefinitionV1Schema,
    2: datasetDefinitionV2Schema,
    3: datasetDefinitionV3Schema,
    4: datasetDefinitionV4Schema,
    5: datasetDefinitionSchema,
  },
  current: datasetDefinitionSchema,
  upgrades: {
    1: upgradeDefinitionV1,
    2: upgradeDefinitionV2,
    3: upgradeDefinitionV3,
    4: upgradeDefinitionV4,
  },
});

export function emptyDatasetDefinition(): DatasetDefinition {
  return { parameters: [], columns: [], references: [], summaryOf: null };
}

// ── Revisión de lo que el esquema no dice ──────────────────────────────────────────────

export interface DatasetProblem {
  /** Dónde: `parameters[2].default`, `columns`, ... */
  path: string;
  /** Qué pasa, en una clave corta. */
  problem: string;
}

function isRealDate(text: string): boolean {
  const [y, m, d] = text.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function orderedPair(a: number | null, b: number | null): boolean {
  return a === null || b === null || a <= b;
}

function checkParameter(p: QueryParameter, at: string, out: DatasetProblem[]): void {
  const bad = (path: string, problem: string) => out.push({ path: `${at}.${path}`, problem });
  switch (p.type) {
    case "text": {
      const { minLength, maxLength } = p.validation;
      if (!orderedPair(minLength, maxLength)) bad("validation", "min_above_max");
      if (p.default !== null) {
        if (minLength !== null && p.default.length < minLength) bad("default", "default_invalid");
        else if (maxLength !== null && p.default.length > maxLength)
          bad("default", "default_invalid");
      }
      return;
    }
    case "number": {
      const { min, max, integer } = p.validation;
      if (!orderedPair(min, max)) bad("validation", "min_above_max");
      const d = p.default;
      if (d !== null) {
        if (integer && !Number.isInteger(d)) bad("default", "default_invalid");
        else if ((min !== null && d < min) || (max !== null && d > max)) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "boolean":
      return;
    case "date": {
      const { min, max } = p.validation;
      for (const [key, value] of [
        ["validation.min", min],
        ["validation.max", max],
      ] as const) {
        if (value !== null && !isRealDate(value)) bad(key, "invalid_date");
      }
      if (min !== null && max !== null && min > max) bad("validation", "min_above_max");
      if (p.default?.kind === "fixed") {
        const value = p.default.value;
        if (!isRealDate(value)) bad("default", "invalid_date");
        else if ((min !== null && value < min) || (max !== null && value > max)) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "date_range": {
      const d = p.default;
      const { maxDays } = p.validation;
      if (d?.kind === "fixed") {
        if (!isRealDate(d.from) || !isRealDate(d.to)) bad("default", "invalid_date");
        else if (d.from > d.to) bad("default", "default_invalid");
        else if (maxDays !== null) {
          const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000 + 1;
          if (days > maxDays) bad("default", "default_invalid");
        }
      }
      if (d?.kind === "relative") {
        // `days` es obligatorio con `last_days` y no se usa con los demás.
        if ((d.preset === "last_days") !== (d.days !== null)) bad("default.days", "days_mismatch");
        // Un defecto de más días que el máximo fallaría cada vez que se use.
        else if (d.days !== null && maxDays !== null && d.days > maxDays) {
          bad("default", "default_invalid");
        }
      }
      return;
    }
    case "list": {
      const { maxItems } = p.validation;
      const d = p.default;
      if (d !== null) {
        const wrongType = d.some((item) =>
          p.itemType === "number" ? typeof item !== "number" : typeof item !== "string",
        );
        if (wrongType) bad("default", "default_invalid");
        else if (maxItems !== null && d.length > maxItems) bad("default", "default_invalid");
      }
      return;
    }
    case "choice": {
      const values = p.options.map((o) => o.value);
      if (new Set(values).size !== values.length) bad("options", "duplicate_option");
      if (p.default !== null && !values.includes(p.default)) bad("default", "default_invalid");
      return;
    }
  }
}

/**
 * Lo que un esquema llano no puede comprobar de los parámetros: nombres sin repetir ni
 * reservados, valores por defecto que calzan con su tipo y límites en orden. Es lo que revisa el
 * motor antes de correr una consulta, que no mira las columnas.
 */
export function checkQueryParameters(parameters: readonly QueryParameter[]): DatasetProblem[] {
  const out: DatasetProblem[] = [];
  const seen = new Set<string>();
  const reserved: readonly string[] = RESERVED_PARAMETER_NAMES;
  parameters.forEach((p, index) => {
    const at = `parameters[${index}]`;
    if (reserved.includes(p.name)) out.push({ path: `${at}.name`, problem: "reserved_name" });
    else if (seen.has(p.name)) out.push({ path: `${at}.name`, problem: "duplicate_name" });
    seen.add(p.name);
    checkParameter(p, at, out);
  });
  return out;
}

/**
 * La columna de un rango (ADR 0176) tiene que estar, una sola vez, entre las columnas medidas, y
 * ser una fecha o una fecha con hora. Sin columnas medidas no hay de dónde elegirla: también es
 * `range_column_missing`. Si después la consulta cambia y la columna se va, la versión guardada la
 * sigue nombrando; la comparación no la encuentra en el resultado y niega la serie.
 */
function checkRangeColumn(
  column: string | null,
  columns: readonly DatasetColumn[],
  index: number,
  out: DatasetProblem[],
): void {
  if (column === null) return;
  const path = `parameters[${index}].column`;
  const [found, again] = columns.filter((c) => c.name === column);
  if (found === undefined) out.push({ path, problem: "range_column_missing" });
  else if (again !== undefined) out.push({ path, problem: "range_column_ambiguous" });
  else if (!DATE_TYPES.includes(found.type)) out.push({ path, problem: "range_column_not_date" });
}

/** Los nombres de tabla no se repiten: con dos iguales la consulta no sabría cuál lee. */
function checkReferences(references: readonly DatasetReference[], out: DatasetProblem[]): void {
  const seen = new Set<string>();
  references.forEach((reference, index) => {
    const { name } = reference;
    const bytes = new TextEncoder().encode(name).length;
    if (!REFERENCE_NAME_LETTERS.test(name) || bytes > DATASET_REFERENCE_NAME_MAX_BYTES) {
      out.push({ path: `references[${index}].name`, problem: "bad_name" });
    }
    if (seen.has(reference.name)) {
      out.push({
        path: `references[${index}].name`,
        problem: "duplicate_name",
      });
    }
    seen.add(reference.name);
  });
}

const isNumeric = (type: DatasetColumnType) => NUMERIC_TYPES.includes(type);

/**
 * Lo que un resumen declara calza con sus propias columnas medidas: cada una existe una sola vez,
 * una vez nombrada no se repite, el nivel de fecha va sobre una fecha, una suma o un conteo es un
 * número y hay al menos un conteo de filas. Que las columnas del detalle existan lo comprueba
 * quien publica, que puede leerlas.
 */
function checkSummaryColumns(
  summary: DatasetSummaryOf,
  columns: readonly DatasetColumn[],
  out: DatasetProblem[],
): void {
  const named = new Set<string>();
  let countsRows = false;
  summary.columns.forEach((rule, index) => {
    const at = `summaryOf.columns[${index}]`;
    const bad = (field: string, problem: string) => out.push({ path: `${at}.${field}`, problem });
    const [own, again] = columns.filter((c) => c.name === rule.column);
    if (own === undefined) bad("column", "summary_column_missing");
    else if (again !== undefined) bad("column", "summary_column_ambiguous");
    if (named.has(rule.column)) bad("column", "duplicate_name");
    named.add(rule.column);
    if (rule.kind === "count") {
      if (rule.source === null) countsRows = true;
      if (own !== undefined && !isNumeric(own.type)) bad("column", "summary_not_a_number");
    }
    if (rule.kind === "sum" && own !== undefined && !isNumeric(own.type)) {
      bad("column", "summary_not_a_number");
    }
    if (rule.kind === "group" && rule.cut !== null) {
      if (own !== undefined && !DATE_TYPES.includes(own.type)) {
        bad("cut", "summary_grain_not_date");
      }
      const { zone } = rule.cut;
      if (zone !== null && !(isZoneName(zone) && isKnownTimeZone(zone))) {
        bad("cut.zone", "summary_zone_unknown");
      }
    }
  });
  if (!countsRows)
    out.push({
      path: "summaryOf.columns",
      problem: "summary_without_row_count",
    });
}

/**
 * Lo que un esquema llano no puede comprobar de la definición: lo de `checkQueryParameters`, la
 * columna de cada rango de fechas, los ajustes de cada columna, los nombres de tabla y lo que
 * declara un resumen. Devuelve todos los problemas, no solo el primero. Un parámetro obligatorio no
 * necesita valor por defecto.
 */
export function checkDatasetDefinition(definition: DatasetDefinition): DatasetProblem[] {
  const out = checkQueryParameters(definition.parameters);
  definition.parameters.forEach((p, index) => {
    if (p.type === "date_range") checkRangeColumn(p.column, definition.columns, index, out);
  });
  // Los ajustes de cada columna tienen que calzar con su tipo (ADR 0038): la pantalla no ofrece
  // otra cosa, pero la ruta recibe lo que le manden.
  definition.columns.forEach((c, index) => {
    const at = `columns[${index}]`;
    if (c.format !== null && !formatFitsType(c.format, c.type)) {
      out.push({ path: `${at}.format`, problem: "format_mismatch" });
    }
    if (c.decimals !== null && (c.format === null || !isNumberFormat(c.format))) {
      out.push({ path: `${at}.decimals`, problem: "decimals_without_number" });
    }
    if (c.currency !== null && c.format !== "currency") {
      out.push({ path: `${at}.currency`, problem: "currency_without_amount" });
    }
    if (c.unit !== null && (c.format !== "number" || hasControlCharacter(c.unit))) {
      out.push({ path: `${at}.unit`, problem: "unit_without_number" });
    }
  });
  checkReferences(definition.references, out);
  if (definition.summaryOf !== null) {
    checkSummaryColumns(definition.summaryOf, definition.columns, out);
  }
  return out;
}

// ── Carpetas ───────────────────────────────────────────────────────────────────────────

/** Caracteres de control de C0 y C1 y los separadores de línea y de párrafo de Unicode. */
function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * Normaliza una carpeta: segmentos separados por `/`, sin espacios de los extremos ni vacíos.
 * Devuelve `null` si no queda nada (sin carpeta) y `undefined` si no es válida (demasiado
 * profunda, un segmento largo o con caracteres de control).
 */
export function normalizeDatasetFolder(raw: string | null): string | null | undefined {
  if (raw === null) return null;
  const segments = raw
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (segments.length === 0) return null;
  if (segments.length > DATASET_FOLDER_MAX_DEPTH) return undefined;
  for (const segment of segments) {
    if (segment.length > DATASET_FOLDER_SEGMENT_MAX_LENGTH) return undefined;
    if (hasControlCharacter(segment)) return undefined;
  }
  return segments.join("/");
}
