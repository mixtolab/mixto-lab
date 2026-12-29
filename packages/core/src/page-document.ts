/**
 * El documento de página, versión 3 (ADR 0151, 0246 y 0274). La 2 deja que un widget pregunte por las
 * medidas de un modelo de datos, y la 3, que calcule una fórmula. Las anteriores se convierten sin
 * cambiar nada. Una página es un documento JSON y es la única
 * fuente de verdad: el visor la dibuja tal cual, el constructor de F3 la edita y el agente de F5
 * la escribe.
 *
 * Partes: cabecera (título, descripción, icono, ajustes), datasets (alias local → id del
 * dataset), modelos (alias local → id del modelo), variables, y widgets (cada uno con su
 * disposición por punto de quiebre, su enlace de datos, sus opciones, su visibilidad y sus
 * interacciones).
 *
 * Lo que no puede contener: código ni SQL. Ningún campo se ejecuta ni se interpreta como código:
 * los objetos son estrictos, las operaciones sobre los datos son una lista cerrada y las
 * referencias son nombres. Esa es la garantía. `scanForCode` solo avisa de los textos con forma
 * de SQL, de script o de marcado: es una heurística, y una heurística no decide qué página es
 * válida (ADR 0151, «Cambios de la revisión»).
 *
 * Los esquemas son llanos (regla de `documents.contract.ts`): lo que no se puede decir sin
 * funciones (nombres que se repiten, referencias, la grilla) lo revisa `checkPage`.
 *
 * `validatePage` junta todo y responde con la ruta y la razón de cada problema
 * (`documents-problems.ts`).
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH, DATE_PRESETS, RANGE_PRESETS } from "./datasets";
import { defineDocument } from "./documents";
import {
  checkDocumentStructure,
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  jsonTypeName,
  MAX_DOCUMENT_PROBLEMS,
  type ProblemParam,
  type StructureProblemReason,
} from "./documents-problems";
import { formulaNodeSchema } from "./formula/node-schema";
import {
  FORMULA_MAX_DEPTH,
  FORMULA_MAX_NODES,
  type FormulaNode,
  fitsFormulaLimits,
} from "./formula/nodes";

// ── Límites ────────────────────────────────────────────────────────────────────────────

/** Columnas de la grilla, en todos los puntos de quiebre. */
export const PAGE_GRID_COLUMNS = 12;
export const PAGE_BREAKPOINTS = ["phone", "tablet", "desktop"] as const;
export type PageBreakpoint = (typeof PAGE_BREAKPOINTS)[number];
export const PAGE_MAX_WIDGETS = 200;
export const PAGE_MAX_VARIABLES = 50;
export const PAGE_MAX_DATASETS = 50;
export const PAGE_MAX_MODELS = 20;
/** Tamaño máximo del documento, en bytes de su JSON en UTF-8. */
export const PAGE_MAX_BYTES = 1_048_576;
/**
 * Profundidad máxima del documento, fuera de sus fórmulas. Ninguna página válida llega a la mitad. Una
 * fórmula tiene su propio tope (`FORMULA_MAX_DEPTH`): una suma de cuarenta partes ya anida ochenta.
 */
export const PAGE_MAX_DEPTH = 32;
/** Cada pieza de una fórmula son dos niveles de JSON: ella y la lista de sus partes. */
const FORMULA_MAX_LEVELS = 2 * FORMULA_MAX_DEPTH;
/** Lo más hondo que puede llegar un documento, con la fórmula de una forma adicional. */
export const PAGE_MAX_LEVELS = PAGE_MAX_DEPTH + FORMULA_MAX_LEVELS;
/**
 * Niveles de anidación dentro de `options` (objetos y listas; `options` mismo es el primero). Un
 * gráfico declarativo con capas o una tabla con formato condicional llegan a nueve o diez. Lo dicen
 * el esquema (un nivel por definición, en `$defs`) y `scanDocument` (`too_deep`, una vez por causa).
 */
export const PAGE_OPTIONS_MAX_DEPTH = 16;
export const PAGE_OPTION_TEXT_MAX = 20_000;
/** Elementos de una lista dentro de `options`. */
export const PAGE_OPTION_LIST_MAX = 500;
const MAX_PARAMS = 50;
/** Ranuras de un resultado: las de `slots`, en la forma principal y en cada adicional. */
export const PAGE_MAX_SLOTS = 20;
const MAX_INTERACTIONS = 20;
/** Formas adicionales del mismo dataset en un widget (`data.extra`). */
/** Formas adicionales (`data.extra`) de un widget. */
export const PAGE_MAX_EXTRA_RESULTS = 10;
/** Candidatos de una variable de campo. */
const MAX_FIELD_CHOICES = 50;
/** Elementos del valor por defecto de una variable de lista: como la lista de un filtro. */
const MAX_LIST_DEFAULT = 100;
const MAX_OPTION_KEYS = 100;
const MAX_ROW = 999;
const MAX_HEIGHT = 100;

// ── Nombres ────────────────────────────────────────────────────────────────────────────

/**
 * Un nombre local: alias de dataset, variable, parámetro, ranura, identificador de widget,
 * medida, área de un contenedor, evento, regla de comparación. Igual que los parámetros de un
 * dataset, para que una variable y un parámetro se escriban igual.
 */
export const PAGE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const nameSchema = z.string().regex(PAGE_NAME_PATTERN);
/** Tipo de widget: el identificador de su manifiesto (tarea 4), por ejemplo `kpi-card`. */
export const WIDGET_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** Clave de una opción de widget: la nombra el esquema de opciones de su tipo. */
const OPTION_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ICON_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidSchema = z.string().regex(UUID_PATTERN);
/** Una columna del resultado o una medida: el nombre viene de la fuente, puede ser cualquiera. */
const fieldSchema = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
/** Texto de una línea. Que no traiga caracteres de control lo revisa `checkPage`. */
const lineText = (max: number) => z.string().min(1).max(max);
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ── Variables ──────────────────────────────────────────────────────────────────────────

export const PAGE_VARIABLE_TYPES = [
  "date_range",
  "date",
  "text",
  "number",
  "boolean",
  "choice",
  "list",
  "comparison",
  "granularity",
  "field",
] as const;
export type PageVariableType = (typeof PAGE_VARIABLE_TYPES)[number];

export const GRANULARITIES = ["hour", "day", "week", "month", "quarter", "year"] as const;
export const SHIFT_UNITS = ["day", "week", "month", "year"] as const;

export const dateDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: dateText }),
  z.strictObject({ kind: z.literal("relative"), preset: z.enum(DATE_PRESETS) }),
]);

/** Igual que el rango por defecto de un parámetro de dataset: `days` solo con `last_days`. */
export const rangeDefaultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), from: dateText, to: dateText }),
  z.strictObject({
    kind: z.literal("relative"),
    preset: z.enum(RANGE_PRESETS),
    days: z.number().int().min(1).max(3660).nullable(),
    previous: z.boolean(),
  }),
]);

/** Contra qué se compara un período. `rule` nombra una regla guardada del espacio. */
const periodComparisons = [
  z.strictObject({ kind: z.literal("previous_period") }),
  z.strictObject({ kind: z.literal("previous_year") }),
  z.strictObject({
    kind: z.literal("shift"),
    amount: z.number().int().min(1).max(1000),
    unit: z.enum(SHIFT_UNITS),
  }),
  z.strictObject({ kind: z.literal("rule"), name: nameSchema }),
] as const;
export const comparisonSchema = z.discriminatedUnion("kind", [...periodComparisons]);

const variableCommon = {
  /** Etiqueta para la persona; sin ella, el control usa el nombre. */
  label: lineText(80).optional(),
  /** Recordar el último valor por persona (preferencia por usuario). */
  remember: z.boolean().optional(),
};
const choiceValue = z.string().min(1).max(200);

/**
 * Un campo que puede ocupar una variable de tipo `field` (el selector de métrica). La lista es
 * cerrada y está en el documento: el valor de la variable llega por la dirección web y no pasa por
 * esta revisión, así que quien la resuelve (tareas 6 y 8) rechaza un valor que no esté aquí y usa
 * el valor por defecto.
 */
const fieldChoiceSchema = z.strictObject({
  field: fieldSchema,
  /** Etiqueta para la persona; sin ella, el control usa la del campo. */
  label: lineText(80).optional(),
});

export const pageVariableSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...variableCommon,
    type: z.literal("date_range"),
    default: rangeDefaultSchema.nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("date"),
    default: dateDefaultSchema.nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("text"),
    default: z.string().max(1000).nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("number"),
    default: z.number().min(-1e15).max(1e15).nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("boolean"),
    default: z.boolean().nullable(),
  }),
  z.strictObject({ ...variableCommon, type: z.literal("choice"), default: choiceValue.nullable() }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("list"),
    itemType: z.enum(["text", "number"]),
    // Una sola lista: con dos ramas, el error de un elemento caía en otro. Que cada elemento
    // calce con `itemType` lo revisa `checkVariable`, con la ruta del elemento.
    default: z
      .array(z.union([choiceValue, z.number()]))
      .max(MAX_LIST_DEFAULT)
      .nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("comparison"),
    default: comparisonSchema.nullable(),
  }),
  z.strictObject({
    ...variableCommon,
    type: z.literal("granularity"),
    default: z.enum(GRANULARITIES).nullable(),
  }),
  /**
   * Qué campo de la forma ocupa un lugar: el selector de métrica. Siempre tiene valor, porque un
   * widget sin campo no se puede dibujar; el valor por defecto es uno de los candidatos.
   */
  z.strictObject({
    ...variableCommon,
    type: z.literal("field"),
    choices: z.array(fieldChoiceSchema).min(1).max(MAX_FIELD_CHOICES),
    default: fieldSchema,
  }),
]);
export type PageVariable = z.output<typeof pageVariableSchema>;

// ── Valores: un literal o una variable ─────────────────────────────────────────────────

const literalSchema = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const variableValue = z.strictObject({ kind: z.literal("variable"), name: nameSchema });
const fixedValue = z.strictObject({
  kind: z.literal("value"),
  value: z.union([literalSchema, z.array(literalSchema).max(100)]),
});
/** Un valor que entra a un parámetro de dataset. */
const valueSchema = z.discriminatedUnion("kind", [variableValue, fixedValue]);
/**
 * Un campo del punto elegido: la fila del resultado principal del widget sobre la que la persona
 * hizo clic. Lo usan `set_variable.from` y `open_page.pass`. Qué eventos traen un punto lo dice el
 * tipo (tarea 4).
 */
const pointValue = z.strictObject({ kind: z.literal("point"), field: fieldSchema });
/** Un valor que pasa a otra página: una variable, un valor fijo o un campo del punto elegido. */
const passValueSchema = z.discriminatedUnion("kind", [variableValue, fixedValue, pointValue]);

// ── Enlace de datos ────────────────────────────────────────────────────────────────────

/**
 * Agregaciones sobre una columna. `count` cuenta los valores no nulos de esa columna, y
 * `count_distinct` los distintos. Contar filas, sin columna, es `count_rows`.
 */
export const FIELD_AGGREGATIONS = ["sum", "avg", "count", "count_distinct", "min", "max"] as const;
export const AGGREGATIONS = [...FIELD_AGGREGATIONS, "count_rows"] as const;

const variableRefSchema = variableValue;
/**
 * Un campo de salida de la forma, o una variable de tipo `field` que dice cuál (el selector de
 * métrica). Vale en `slots` y en `sort`, que leen la salida de la forma. No vale en las columnas
 * de entrada (`groupBy`, `measures[].field`, `filters[].field`): ahí cambiaría qué se agrupa o se
 * filtra, y eso es el cambio de desglose de la tercera tanda.
 */
const outputFieldSchema = z.union([fieldSchema, variableRefSchema]);
/** Un valor suelto de un filtro. Sin null: para eso están `is_null` y `not_null`. */
const scalarSchema = z.union([z.string().max(1000), z.number(), z.boolean()]);
const filterValue = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("kind", [
    variableRefSchema,
    z.strictObject({ kind: z.literal("value"), value }),
  ]);

export const FILTER_SCALAR_OPS = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;
export const FILTER_LIST_OPS = ["in", "not_in"] as const;
/** Las que piden un par `[desde, hasta]`. */
export const FILTER_RANGE_OPS = ["between"] as const;
/** Las que no piden valor. */
export const FILTER_NULL_OPS = ["is_null", "not_null"] as const;
/** Todas las operaciones de un filtro: las cuatro clases de arriba. */
export const FILTER_OPS = [
  ...FILTER_SCALAR_OPS,
  ...FILTER_LIST_OPS,
  ...FILTER_RANGE_OPS,
  ...FILTER_NULL_OPS,
] as const;

/**
 * Cada operación pide su valor: las de comparar, uno suelto; `in` y `not_in`, una lista; y
 * `between`, un par `[desde, hasta]`. Con una variable, su tipo tiene que calzar
 * (`FILTER_VARIABLE_TYPES`). Si la variable vale null (nada elegido), el filtro no se aplica.
 */
const filterSchema = z.discriminatedUnion("op", [
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_SCALAR_OPS]),
    value: filterValue(scalarSchema),
  }),
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_LIST_OPS]),
    value: filterValue(z.array(scalarSchema).min(1).max(100)),
  }),
  z.strictObject({
    field: fieldSchema,
    op: z.literal([...FILTER_RANGE_OPS]),
    value: filterValue(z.array(scalarSchema).min(2).max(2)),
  }),
  z.strictObject({ field: fieldSchema, op: z.literal([...FILTER_NULL_OPS]) }),
]);

/** Qué tipos de variable sirven de valor a cada clase de filtro. */
export const FILTER_VARIABLE_TYPES = {
  scalar: ["text", "number", "boolean", "choice", "date", "granularity"],
  list: ["list"],
  between: ["date_range", "list"],
} as const satisfies Record<string, readonly PageVariableType[]>;

/** Las variables que puede nombrar una fórmula, las de un solo valor, y de qué tipo es ese valor. */
export const FORMULA_VARIABLE_TYPES = {
  text: "text",
  choice: "text",
  granularity: "text",
  number: "decimal",
  boolean: "boolean",
  date: "date",
} as const satisfies Partial<Record<PageVariableType, string>>;

const measureSchema = z.discriminatedUnion("agg", [
  z.strictObject({ name: nameSchema, agg: z.literal([...FIELD_AGGREGATIONS]), field: fieldSchema }),
  /** Cuántas filas hay en cada grupo (o en todo el resultado, sin `groupBy`). */
  z.strictObject({ name: nameSchema, agg: z.literal("count_rows") }),
]);

/** Campos calculados de una forma. */
const MAX_CALCULATED = 50;
/** Lo que ve el esquema en lugar de una fórmula que pasó los topes. */
const EMPTY_FORMULA: FormulaNode = { kind: "value", type: "boolean", value: false };

/** Las cuentas fijas entre campos. */
const simpleCalculations = [
  z.strictObject({
    name: nameSchema,
    op: z.literal("ratio"),
    numerator: fieldSchema,
    denominator: fieldSchema,
  }),
  z.strictObject({ name: nameSchema, op: z.literal("share"), field: fieldSchema }),
  z.strictObject({ name: nameSchema, op: z.literal("cumulative"), field: fieldSchema }),
] as const;
const calculatedV1Schema = z.discriminatedUnion("op", [...simpleCalculations]);
const calculatedSchema = z.discriminatedUnion("op", [
  ...simpleCalculations,
  /**
   * Una fórmula (ADR 0274): su estructura, nunca su texto (ADR 0228). Nombra columnas del dataset, y
   * medidas y calculados de esta misma forma.
   */
  z.strictObject({
    name: nameSchema,
    op: z.literal("formula"),
    formula: formulaNodeSchema,
    /** Si quien mira el widget ve la fórmula. Sin esto, la ve. No es un permiso. */
    showFormula: z.boolean().optional(),
  }),
]);

type CalculatedOp = z.infer<typeof calculatedSchema>["op"];
/**
 * Las operaciones de un calculado, en una lista. Va atada al esquema por los tipos: una operación
 * del esquema que falte aquí (o una de aquí que el esquema no tenga) no compila. Cada una lleva su
 * propio objeto en el esquema para que el motor distinga sus campos.
 */
export const CALCULATED_OPS = [
  "ratio",
  "share",
  "cumulative",
  "formula",
] as const satisfies readonly CalculatedOp[];
type MissingCalculatedOp = Exclude<CalculatedOp, (typeof CALCULATED_OPS)[number]>;
const everyCalculatedOp: [MissingCalculatedOp] extends [never] ? true : MissingCalculatedOp = true;
void everyCalculatedOp;

/** La forma: qué se hace con el resultado en caché antes de dárselo al widget (tarea 6). */
const shapeWith = <T extends z.ZodType>(calculated: T) =>
  z.strictObject({
    filters: z.array(filterSchema).max(50).optional(),
    groupBy: z.array(fieldSchema).min(1).max(10).optional(),
    measures: z.array(measureSchema).min(1).max(50).optional(),
    calculated: z.array(calculated).min(1).max(MAX_CALCULATED).optional(),
    sort: z
      .array(z.strictObject({ field: outputFieldSchema, direction: z.enum(["asc", "desc"]) }))
      .min(1)
      .max(10)
      .optional(),
    /** Los N primeros; con `rest`, lo demás se junta en una fila. */
    limit: z
      .strictObject({ count: z.number().int().min(1).max(100_000), rest: z.boolean() })
      .optional(),
  });
const shapeV1Schema = shapeWith(calculatedV1Schema);
const shapeSchema = shapeWith(calculatedSchema);

const compareSchema = z.strictObject({
  against: z.discriminatedUnion("kind", [
    ...periodComparisons,
    /** Otra medida del mismo resultado: una meta, un presupuesto. */
    z.strictObject({ kind: z.literal("measure"), field: fieldSchema }),
    /** Lo que diga una variable de tipo `comparison` (el alternador de comparación). */
    z.strictObject({ kind: z.literal("variable"), name: nameSchema }),
  ]),
  /** El parámetro de rango de fechas que se desplaza, si el dataset tiene más de uno. */
  rangeParam: nameSchema.optional(),
});

/** Qué campos van a cada ranura del widget. Las ranuras las declara su tipo (tarea 4). */
/** Campos de una ranura: siempre al menos uno. */
export const PAGE_SLOT_MAX_FIELDS = 50;
const slotsSchema = z.record(
  nameSchema,
  z.array(outputFieldSchema).min(1).max(PAGE_SLOT_MAX_FIELDS),
);

/**
 * Otra forma del mismo dataset, con los mismos parámetros: el total de una tarjeta con
 * minigráfico, o la fila de totales de una tabla cuando la medida no se suma (un promedio, un
 * conteo distinto, una razón). Es completa y no hereda nada de la principal: una fila de totales
 * repite sus filtros. Qué nombres acepta cada tipo, y con qué ranuras, lo dice su manifiesto
 * (tarea 4).
 */
const extraResultWith = <T extends z.ZodType>(shape: T) =>
  z.strictObject({
    shape,
    slots: slotsSchema,
    compare: compareSchema.optional(),
  });

const dataWith = <T extends z.ZodType>(shape: T) =>
  z.strictObject({
    /** Alias declarado en `datasets`. */
    dataset: nameSchema,
    params: z.record(nameSchema, valueSchema),
    shape: shape.optional(),
    slots: slotsSchema,
    compare: compareSchema.optional(),
    /** Nombre → otra forma del mismo dataset. Se calcula sobre el mismo resultado en caché. */
    extra: z.record(nameSchema, extraResultWith(shape)).optional(),
  });

/**
 * El enlace de un widget con las medidas de un modelo de datos (ADR 0246): la pregunta del ADR 0225
 * escrita como la escribe una página. Los filtros nombran dimensiones y pueden tomar su valor de una
 * variable; si la variable no tiene nada elegido, el filtro no se aplica. El resultado trae una
 * columna por cada dimensión de `by` y por cada medida, con esos nombres.
 */
const modelDataSchema = z.strictObject({
  /** Alias declarado en `models`. */
  model: nameSchema,
  measures: z.array(nameSchema).min(1).max(50),
  by: z
    .array(z.strictObject({ dimension: nameSchema, level: nameSchema.optional() }))
    .min(1)
    .max(10)
    .optional(),
  filters: z.array(filterSchema).min(1).max(50).optional(),
  /** Relaciones y otras fechas que se usan en vez de la que vale por defecto. */
  relations: z.array(nameSchema).min(1).max(50).optional(),
  /** En qué moneda se quiere ver. Sin ella, cada medida va en la suya. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  sort: z
    .array(z.strictObject({ field: nameSchema, direction: z.enum(["asc", "desc"]) }))
    .min(1)
    .max(10)
    .optional(),
  /** Los N primeros; con `rest`, lo demás se calcula junto en una fila. */
  limit: z
    .strictObject({ count: z.number().int().min(1).max(100_000), rest: z.boolean() })
    .optional(),
  slots: z.record(nameSchema, z.array(nameSchema).min(1).max(PAGE_SLOT_MAX_FIELDS)),
});
export type PageModelData = z.output<typeof modelDataSchema>;

// ── Disposición ────────────────────────────────────────────────────────────────────────

const boxSchema = z.strictObject({
  x: z
    .number()
    .int()
    .min(0)
    .max(PAGE_GRID_COLUMNS - 1),
  y: z.number().int().min(0).max(MAX_ROW),
  w: z.number().int().min(1).max(PAGE_GRID_COLUMNS),
  h: z.number().int().min(1).max(MAX_HEIGHT),
});

const layoutSchema = z.strictObject({
  /** Dentro de qué widget contenedor (sección, pestañas, panel) y en cuál de sus áreas. */
  parent: z.strictObject({ widget: nameSchema, area: nameSchema }).optional(),
  phone: boxSchema,
  tablet: boxSchema,
  desktop: boxSchema,
});

// ── Visibilidad e interacción ──────────────────────────────────────────────────────────

const conditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal(["variable_in", "variable_not_in"]),
    name: nameSchema,
    values: z.array(literalSchema).min(1).max(100),
  }),
  z.strictObject({ kind: z.literal(["variable_set", "variable_empty"]), name: nameSchema }),
  /** La persona está en alguno de estos grupos. */
  z.strictObject({ kind: z.literal("group"), groups: z.array(uuidSchema).min(1).max(50) }),
]);

const interactionSchema = z.discriminatedUnion("action", [
  /** Escribe una variable: un control al cambiar, o una selección cruzada. */
  z.strictObject({
    on: nameSchema,
    action: z.literal("set_variable"),
    variable: nameSchema,
    /** Un campo del punto elegido (selección cruzada); sin él, el valor del control. */
    from: pointValue.optional(),
  }),
  z.strictObject({
    on: nameSchema,
    action: z.literal("clear_variables"),
    variables: z.array(nameSchema).min(1).max(PAGE_MAX_VARIABLES),
  }),
  /** Navegación con contexto: abre otra página pasándole variables. */
  z.strictObject({
    on: nameSchema,
    action: z.literal("open_page"),
    page: uuidSchema,
    pass: z.record(nameSchema, passValueSchema),
  }),
]);

// ── Opciones: JSON llano y acotado ─────────────────────────────────────────────────────

/**
 * El valor de una opción: JSON llano, con a lo más `levels` niveles de objetos y listas. Cada nivel
 * es una definición con nombre, así que la copia congelada crece con los niveles y no con su
 * potencia (escrito en línea, cada nivel repetía dos veces el de abajo). Se construye una sola vez:
 * dos esquemas con el mismo nombre en un mismo árbol romperían la copia congelada.
 *
 * Las listas y los objetos van primero: un valor válido pasa en la primera rama que calza. Con el
 * valor suelto primero, cada lista creaba cuatro problemas antes de calzar: un documento de 1 MiB
 * con cadenas de 16 niveles tardaba 2,3 s, y ahora la validación entera tarda unos 0,36 s (ADR
 * 0151, «Costo, medido»). El mismo esquema, regla por regla, lo revisa antes `optionProblems`, que
 * es barato: Zod solo ve las opciones que ya pasaron.
 */
function boundedJson(levels: number): z.ZodType {
  const leaves = [z.string().max(PAGE_OPTION_TEXT_MAX), z.number(), z.boolean(), z.null()] as const;
  let value: z.ZodType = z.union(leaves).meta({ id: "pageOptionLevel0" });
  for (let level = 1; level <= levels; level += 1) {
    value = z
      .union([
        z.array(value).max(PAGE_OPTION_LIST_MAX),
        z.record(z.string().regex(OPTION_KEY_PATTERN), value),
        ...leaves,
      ])
      .meta({ id: `pageOptionLevel${level}` });
  }
  return value;
}
const optionValueSchema = boundedJson(PAGE_OPTIONS_MAX_DEPTH - 1);

// ── Widget y página ────────────────────────────────────────────────────────────────────

const pageWidgetV1Schema = z.strictObject({
  id: nameSchema,
  /** Tipo y versión del tipo: los resuelve el registro de widgets (tarea 4). */
  type: z.string().regex(WIDGET_TYPE_PATTERN),
  typeVersion: z.number().int().min(1).max(1000),
  title: lineText(200).optional(),
  layout: layoutSchema,
  data: dataWith(shapeV1Schema).optional(),
  /** Las valida el esquema de opciones del tipo (tarea 4). Aquí solo se exige JSON llano. */
  options: z.record(z.string().regex(OPTION_KEY_PATTERN), optionValueSchema),
  /** Se muestra solo si se cumplen todas. */
  visibleWhen: z.array(conditionSchema).min(1).max(10).optional(),
  interactions: z.array(interactionSchema).min(1).max(MAX_INTERACTIONS).optional(),
});
const pageWidgetV2Schema = pageWidgetV1Schema.extend({
  /** Los datos salen de un modelo en vez de un dataset: un widget usa `data` o esto, no los dos. */
  modelData: modelDataSchema.optional(),
});
export const pageWidgetSchema = pageWidgetV2Schema.extend({
  /** Desde la 3, un campo calculado puede ser una fórmula. */
  data: dataWith(shapeSchema).optional(),
});
export type PageWidget = z.output<typeof pageWidgetSchema>;

export const pageV1Schema = z.strictObject({
  title: lineText(200),
  description: z.string().min(1).max(2000).optional(),
  icon: z.string().regex(ICON_PATTERN).optional(),
  settings: z
    .strictObject({
      /** Refresco automático, en segundos. */
      refreshSeconds: z.number().int().min(60).max(86_400).optional(),
      /** Ancho máximo: un tamaño del tema, nunca una medida fija. */
      maxWidth: z.enum(["narrow", "medium", "wide", "full"]).optional(),
    })
    .optional(),
  /** Alias local → dataset. Los widgets nombran el alias; importar cambia solo esta lista. */
  datasets: z.record(nameSchema, z.strictObject({ id: uuidSchema })),
  variables: z.record(nameSchema, pageVariableSchema),
  widgets: z.array(pageWidgetV1Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV2Schema = pageV1Schema.extend({
  /** Alias local → modelo de datos publicado, como `datasets`. Sin ninguno, vacío. */
  models: z.record(nameSchema, z.strictObject({ id: uuidSchema })),
  widgets: z.array(pageWidgetV2Schema).max(PAGE_MAX_WIDGETS),
});
export const pageV3Schema = pageV2Schema.extend({
  widgets: z.array(pageWidgetSchema).max(PAGE_MAX_WIDGETS),
});
export type Page = z.output<typeof pageV3Schema>;

export const pageDocument = defineDocument({
  kind: "page",
  versions: { 1: pageV1Schema, 2: pageV2Schema, 3: pageV3Schema },
  current: pageV3Schema,
  // Una página de la 1 no nombra modelos. Lo demás nuevo de la 2 es opcional.
  // La 3 solo suma una clase de campo calculado: la de la 2 vale tal cual.
  upgrades: {
    1: (previous) => ({ ...(previous as z.output<typeof pageV1Schema>), models: {} }),
    2: (previous) => previous,
  },
});

// ── Razones propias de la página ───────────────────────────────────────────────────────

export const PAGE_PROBLEM_REASONS = [
  /** El documento pasa de `PAGE_MAX_BYTES`. */
  "document_too_large",
  /**
   * El documento anida más de `PAGE_MAX_DEPTH` niveles, o un `options` más de
   * `PAGE_OPTIONS_MAX_DEPTH`. `params.maximum` dice cuál. Lo que el esquema diga dentro de esa
   * parte no se repite: la causa es una.
   */
  "too_deep",
  /** Lo recibido no se puede escribir como JSON (un ciclo, un número grande de JS). */
  "not_json",
  /**
   * Texto con forma de SQL, de script o de marcado. `params.kind`: sql, script o markup. Es un
   * aviso (`warnings`): nunca rechaza el documento.
   */
  "code_not_allowed",
  /** Un texto con U+0000 o con medio par sustituto: no se puede guardar. En cualquier campo. */
  "unstorable_text",
  /** Dos widgets con el mismo identificador. */
  "duplicate_id",
  /**
   * Dos campos de salida (medidas, calculados) o dos columnas de agrupación iguales. También, sin
   * `groupBy` ni `measures`, un calculado con el nombre del campo de un filtro de la misma forma:
   * ese campo es una columna del dataset, y el calculado la repetiría.
   */
  "duplicate_name",
  /** El alias no está en `datasets`. */
  "unknown_dataset",
  /** El alias no está en `models`. */
  "unknown_model",
  /** Un widget toma sus datos de un dataset o de un modelo, no de los dos. */
  "two_data_sources",
  /** La variable no está en `variables`. */
  "unknown_variable",
  /** La variable existe pero es de otro tipo. `params.expected` (los que sirven), `params.actual`. */
  "wrong_variable_type",
  /** El widget contenedor no existe. */
  "unknown_widget",
  /** Un widget queda dentro de sí mismo, directo o a través de otros. */
  "parent_cycle",
  /** La caja se sale de la grilla: `x + w` pasa de `params.columns`. */
  "outside_grid",
  /** La caja se cruza con la de otro widget del mismo lugar. `params.widget`, `params.breakpoint`. */
  "overlap",
  /**
   * El campo no sale de la forma: no está en `groupBy`, `measures` ni `calculated`. También un
   * calculado que nombra a otro declarado después, o a sí mismo: ahí todavía no existe.
   */
  "unknown_field",
  /**
   * `limit.rest` sin `groupBy` ni `measures`: sin medidas no hay cómo juntar las filas del resto.
   * El nombre es el del motor de forma (ADR 0160), que rechaza lo mismo.
   */
  "rest_needs_measures",
  /**
   * Orden por un acumulado, o por un calculado que sale de uno: el acumulado se calcula sobre las
   * filas ya ordenadas. `params.name` es el campo; con una variable de campo, `params.variable`.
   */
  "sort_by_cumulative",
  /**
   * La fórmula de un campo calculado pasa los topes de tamaño (`FORMULA_MAX_NODES`,
   * `FORMULA_MAX_DEPTH`). `params.maximum`: cuántas piezas admite.
   */
  "formula_too_large",
  /**
   * La fórmula usa algo que un widget no tiene. `params.what`: `table` (la tabla de un modelo) o
   * `comparison` (`COMPARED` y `CHANGE` en un widget que no se compara con otro período, ADR 0283).
   */
  "formula_not_in_widget",
  /** El rango empieza después de terminar. */
  "range_reversed",
  /** `days` va solo con `last_days`, y ahí es obligatorio. */
  "days_mismatch",
  /** La fecha no existe en el calendario. */
  "invalid_date",
  /** El valor por defecto no calza con `itemType`. */
  "item_type_mismatch",
  /** Un texto de una línea (título, etiqueta) con un salto de línea u otro carácter de control. */
  "control_character",
] as const;
export type PageProblemReason = StructureProblemReason | (typeof PAGE_PROBLEM_REASONS)[number];
export type PageProblem = DocumentProblem<PageProblemReason>;

const problem = (
  path: readonly PropertyKey[],
  reason: PageProblemReason,
  params: Record<string, ProblemParam> = {},
): PageProblem => ({ path: jsonPointer(path), reason, params });

// ── Código y SQL ───────────────────────────────────────────────────────────────────────

export type CodeKind = "sql" | "script" | "markup";

// Un identificador de SQL: nombre, con esquema, entre comillas o corchetes.
const ID = String.raw`[\w."\`\[\]$]{1,200}`;
// Lo que sigue a la tabla en una consulta: el fin, `;`, `)` o una cláusula, con o sin alias.
// Un alias al final o una coma no cuentan: "Select a store from the list" sería SQL.
const AFTER_TABLE = String.raw`(?:\s*(?:$|[;)])|\s+(?:where|join|inner|left|right|full|cross|group|order|limit|having|union)\b|\s+\w{1,60}\s+(?:where|join|inner|left|right|full|cross|group|order|limit|having|union)\b)`;

/**
 * Formas que delatan código. Se comparan con el texto ya con los espacios juntados (`codeKindOf`),
 * y cada cuantificador que avanza sobre texto libre tiene tope (a lo más 400 caracteres, el de la
 * consulta y el de los atributos de una etiqueta; los demás, 200 o menos): por cada
 * posición del texto se prueban a lo más unos cientos de pasos. Están hechas para no confundir prosa
 * común ("Select a store from the list", "Ventas => Margen", "Margen < 5 % y > 2 %").
 */
const CODE_PATTERNS: readonly (readonly [CodeKind, RegExp])[] = [
  ["sql", new RegExp(String.raw`\bselect\s+[\s\S]{1,400}?\s+from\s+${ID}${AFTER_TABLE}`, "i")],
  ["sql", new RegExp(String.raw`\binsert\s+into\s+${ID}\s*(?:\(|values\b|select\b)`, "i")],
  ["sql", new RegExp(String.raw`\bupdate\s+${ID}\s+set\s+${ID}\s*=`, "i")],
  ["sql", new RegExp(String.raw`\bdelete\s+from\s+${ID}${AFTER_TABLE}`, "i")],
  [
    "sql",
    new RegExp(
      String.raw`\b(?:drop|truncate)\s+(?:table|view|schema|database|index|function|role|user)\s+(?:if\s+exists\s+)?${ID}\s*(?:$|;|cascade\b)`,
      "i",
    ),
  ],
  [
    "sql",
    new RegExp(
      String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function|procedure|trigger|schema|database|index|role|user)\s+(?:if\s+not\s+exists\s+)?${ID}\s*(?:\(|as\b)`,
      "i",
    ),
  ],
  [
    "sql",
    new RegExp(
      String.raw`\balter\s+(?:table|view|schema|database|role|user)\s+${ID}\s+(?:add|drop|alter|rename|owner|set)\b`,
      "i",
    ),
  ],
  [
    "sql",
    /\b(?:grant|revoke)\s+(?:select|insert|update|delete|all(?:\s+privileges)?|usage|execute)(?:\s*,\s*(?:select|insert|update|delete|usage|execute))*\s+on\s+(?:table\s+|schema\s+)?[\w."`[\]$]{1,200}\s+(?:to|from)\s/i,
  ],
  ["sql", /\bwith\s+(?:recursive\s+)?\w{1,60}\s+as\s*\(/i],
  ["sql", /\bunion\s+(?:all\s+)?select\b/i],
  ["script", /\bfunction\b\s*\*?\s*[\w$]{0,60}\s*\([^()]{0,200}\)\s*\{/i],
  [
    "script",
    /\([^()]{0,200}\)\s*=>|=>\s*\{|\b[\w$]{1,60}\s*=>\s*[\w$]{1,60}\s*(?:[.([]|[-+*/%]\s*[\w$])/,
  ],
  ["script", /\b(?:eval|settimeout|setinterval|fetch)\s*\(|\bnew\s+function\s*\(/i],
  ["script", /\b(?:require|import)\s*\(\s*['"`]|\bimport\s+[\w{}*,\s]{1,200}?\s+from\s+['"`]/i],
  [
    "script",
    /\b(?:document\s*\.\s*(?:cookie|write|location)|window\s*\.\s*(?:location|open)|process\s*\.\s*env|globalthis\s*\.)/i,
  ],
  ["script", /\$\{[^}]{1,200}\}/],
  ["script", /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html/i],
  ["markup", /<\/?[a-z][a-z0-9-]{0,40}(?:\s[^<>]{0,400})?\/?>/i],
];

/** Si un texto tiene forma de código, de qué tipo; si no, null. */
export function codeKindOf(text: string): CodeKind | null {
  if (text.length > PAGE_OPTION_TEXT_MAX) return null;
  // Cada tira de espacios queda en uno solo. Sin esto, dos cuantificadores vecinos que aceptan
  // espacios vuelven atrás sobre la tira entera: "function" seguido de 5.000 espacios tardaba 22 s.
  const flat = text.replace(/\s+/g, " ");
  for (const [kind, pattern] of CODE_PATTERNS) if (pattern.test(flat)) return kind;
  return null;
}

interface DepthLimit {
  /** Desde cuántos tramos de ruta ya es demasiado. */
  readonly pathLength: number;
  readonly maximum: number;
  /** La ruta de la fórmula donde está, si está en una. */
  readonly formula?: readonly PropertyKey[];
}
/**
 * Hasta qué largo de ruta puede haber un objeto o una lista, y cuántos niveles es eso. Dentro de
 * `/widgets/<i>/options`, `options` es el primer nivel; en el resto, la raíz.
 */
function depthLimit(path: readonly PropertyKey[]): DepthLimit {
  const inWidget = path[0] === "widgets" && typeof path[1] === "number";
  if (inWidget && path[2] === "options") {
    return { pathLength: 3 + PAGE_OPTIONS_MAX_DEPTH, maximum: PAGE_OPTIONS_MAX_DEPTH };
  }
  // widgets/N/data[/extra/<nombre>]/shape/calculated/N/formula
  const shapeAt = path[3] === "extra" ? 5 : 3;
  if (
    inWidget &&
    path[2] === "data" &&
    path[shapeAt] === "shape" &&
    path[shapeAt + 1] === "calculated" &&
    path[shapeAt + 3] === "formula"
  ) {
    const formula = path.slice(0, shapeAt + 4);
    return {
      pathLength: formula.length + FORMULA_MAX_LEVELS,
      maximum: FORMULA_MAX_LEVELS,
      formula,
    };
  }
  return { pathLength: PAGE_MAX_DEPTH, maximum: PAGE_MAX_DEPTH };
}

/**
 * Recorre el documento como llegó, hasta la profundidad máxima de cada parte, y entrega cada texto
 * y cada clave. No baja por lo que pasa del tope: lo de adentro no se mira.
 */
function walk(
  raw: unknown,
  on: {
    text?: (text: string, path: PropertyKey[]) => void;
    key?: (key: string, path: PropertyKey[]) => void;
    tooDeep?: (path: PropertyKey[], limit: DepthLimit) => void;
  },
): void {
  const visit = (node: unknown, path: PropertyKey[]): void => {
    if (typeof node === "string") {
      on.text?.(node, path);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const limit = depthLimit(path);
    if (path.length >= limit.pathLength) {
      on.tooDeep?.(path, limit);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        visit(item, [...path, i]);
      });
    } else {
      for (const [key, value] of Object.entries(node)) {
        on.key?.(key, [...path, key]);
        visit(value, [...path, key]);
      }
    }
  };
  visit(raw, []);
}

/** U+0000 o medio par sustituto: Postgres no lo guarda en un `jsonb`. */
export function isStorableText(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

/**
 * Lo que ningún campo puede traer, lo conozca o no el esquema: más anidación que la máxima, un
 * texto que no se puede guardar, y la clave `__proto__`, que los mapas del esquema descartan sin
 * avisar (aquí sale como `unknown_key`, con su ruta).
 */
export function scanDocument(raw: unknown): PageProblem[] {
  const out: PageProblem[] = [];
  walk(raw, {
    text: (text, path) => {
      if (!isStorableText(text)) out.push(problem(path, "unstorable_text"));
    },
    key: (key, path) => {
      if (key === "__proto__") out.push(problem(path, "unknown_key"));
      else if (!isStorableText(key)) out.push(problem(path, "unstorable_text"));
    },
    // De una fórmula es el mismo problema que dicen sus topes (`mapProblems`), en el mismo lugar.
    tooDeep: (path, { formula, maximum }) =>
      out.push(
        formula
          ? problem(formula, "formula_too_large", { maximum: FORMULA_MAX_NODES })
          : problem(path, "too_deep", { maximum }),
      ),
  });
  return out;
}

/**
 * Avisos: los textos del documento con forma de código, en cualquier campo. No rechaza nada. La
 * garantía contra el código es la estructura (ningún campo se ejecuta); esto le dice a quien
 * escribe, persona o agente, que ese texto no va a correr. Es una heurística: marca prosa común
 * («Ventas => Margen (%)», «<Todas las tiendas>») y deja pasar código, así que no puede decidir
 * qué página es válida. Un texto más largo que el máximo del esquema no se revisa.
 */
export function scanForCode(raw: unknown): PageProblem[] {
  const out: PageProblem[] = [];
  walk(raw, {
    text: (text, path) => {
      const kind = codeKindOf(text);
      if (kind) out.push(problem(path, "code_not_allowed", { kind }));
    },
  });
  return out;
}

// ── Opciones, antes del esquema ────────────────────────────────────────────────────────

/** Lo que vale una opción, en el orden en que lo dice el esquema. */
const OPTION_VALUE_TYPES = ["array", "object", "string", "number", "boolean", "null"];

/**
 * Las reglas del esquema para `options`, revisadas a mano y en una sola pasada: nombre de cada
 * clave, tipo de cada valor, largo de un texto y de una lista, y niveles. Es lo mismo que dice
 * `boundedJson`, y una prueba lo compara con el esquema valor por valor
 * («las opciones se revisan igual que el esquema»).
 *
 * Existe por el costo. Cuando un valor falla en el fondo, Zod junta los problemas de todas las
 * ramas de cada nivel de arriba: un documento de 1 MiB con un problema al fondo de cada cadena de
 * 16 niveles tardaba 4 s, y uno con 125.000 claves inválidas podía hacer caer la validación con
 * `RangeError` (`problemsFromZod` los agregaba con `push(...lista)`). `validatePage`
 * corre esto primero y le entrega a Zod las opciones de un widget solo si aquí pasaron.
 *
 * Todo widget apartado lleva al menos un problema dicho aquí: la profundidad y `__proto__` también
 * los dice `scanDocument`, con la misma ruta y razón, y la lista final no repite. Para de juntar al
 * pasar el tope de problemas del documento, y aparta los widgets que no alcanzó a revisar.
 */
export function optionProblems(raw: unknown): {
  problems: PageProblem[];
  /** Los widgets cuyas opciones no pasaron, o no se alcanzaron a revisar. */
  rejected: ReadonlySet<number>;
} {
  const problems: PageProblem[] = [];
  const rejected = new Set<number>();
  if (raw === null || typeof raw !== "object" || !("widgets" in raw)) {
    return { problems, rejected };
  }
  const widgets = raw.widgets;
  if (!Array.isArray(widgets)) return { problems, rejected };

  const visit = (node: unknown, path: PropertyKey[]): boolean => {
    if (problems.length > MAX_DOCUMENT_PROBLEMS) return false;
    if (typeof node === "string") {
      if (node.length <= PAGE_OPTION_TEXT_MAX) return true;
      problems.push(problem(path, "too_long", { maximum: PAGE_OPTION_TEXT_MAX, inclusive: true }));
      return false;
    }
    if (typeof node === "number" ? Number.isFinite(node) : typeof node === "boolean") return true;
    if (node === null) return true;
    // Un objeto que no es llano (una fecha, un mapa) no es JSON: el esquema tampoco lo acepta.
    const proto = typeof node === "object" ? Object.getPrototypeOf(node) : undefined;
    const plain = Array.isArray(node) || proto === Object.prototype || proto === null;
    if (typeof node !== "object" || !plain) {
      problems.push(
        problem(path, "wrong_type", { expected: OPTION_VALUE_TYPES, received: jsonTypeName(node) }),
      );
      return false;
    }
    const limit = depthLimit(path);
    if (path.length >= limit.pathLength) {
      problems.push(problem(path, "too_deep", { maximum: limit.maximum }));
      return false;
    }
    let ok = true;
    if (Array.isArray(node)) {
      if (node.length > PAGE_OPTION_LIST_MAX) {
        problems.push(
          problem(path, "too_many", { maximum: PAGE_OPTION_LIST_MAX, inclusive: true }),
        );
        return false;
      }
      node.forEach((item, i) => {
        ok = visit(item, [...path, i]) && ok;
      });
      return ok;
    }
    for (const [key, value] of Object.entries(node)) {
      // Zod descarta `__proto__` sin avisar.
      if (key === "__proto__") {
        problems.push(problem([...path, key], "unknown_key"));
        ok = false;
      } else if (!OPTION_KEY_PATTERN.test(key)) {
        problems.push(problem([...path, key], "bad_name", { pattern: OPTION_KEY_PATTERN.source }));
        ok = false;
      } else ok = visit(value, [...path, key]) && ok;
    }
    return ok;
  };

  widgets.forEach((widget: unknown, i) => {
    if (widget === null || typeof widget !== "object" || !("options" in widget)) return;
    const options = widget.options;
    // Si no es un objeto, lo dice el esquema: es un solo problema y es barato.
    if (options === null || typeof options !== "object" || Array.isArray(options)) return;
    if (problems.length > MAX_DOCUMENT_PROBLEMS || !visit(options, ["widgets", i, "options"])) {
      rejected.add(i);
    }
  });
  return { problems, rejected };
}

// ── Mapas, antes del esquema ───────────────────────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * El tope de claves de cada mapa del documento, revisado antes del esquema. Un mapa del esquema no
 * puede decir cuántas claves admite, y el esquema revisa todas las que lleguen: con 9.000 ranuras
 * en un widget juntaba un problema por cada campo, y al pasar de unos 125.000 la validación caía
 * con `RangeError` (Zod los agrega con `push(...lista)`). Una lista con tope no tiene ese problema:
 * el esquema la rechaza por su largo sin mirar sus elementos.
 *
 * Lo mismo con una fórmula: cuántas piezas y cuántos niveles tiene se mira aquí, sin recursión.
 *
 * El mapa que pasa de su tope da `too_many` en su ruta y llega vacío al esquema, con las mismas
 * rutas para lo demás. Con todos los mapas y las listas dentro de su tope, lo que un widget puede
 * juntar queda acotado por el esquema y no por el tamaño del documento. Las opciones tienen su
 * propia revisión (`optionProblems`).
 *
 * Lee el documento con las rutas de la v1, como `optionProblems` y `checkPage`.
 */
export function mapProblems(raw: unknown): { problems: PageProblem[]; forSchema: unknown } {
  const problems: PageProblem[] = [];
  const cap = (value: unknown, path: PropertyKey[], maximum: number): unknown => {
    if (!isPlainRecord(value) || Object.keys(value).length <= maximum) return value;
    problems.push(problem(path, "too_many", { maximum }));
    return {};
  };
  /** `node` con `key` cambiada por `change`; el mismo objeto si nada cambió. */
  const at = (node: unknown, key: string, change: (value: unknown) => unknown): unknown => {
    if (!isPlainRecord(node) || !Object.hasOwn(node, key)) return node;
    const before = node[key];
    const after = change(before);
    return after === before ? node : { ...node, [key]: after };
  };
  /** Cada elemento de una lista o cada valor de un mapa, cambiado por `change`. */
  const each = (node: unknown, change: (value: unknown, key: PropertyKey) => unknown): unknown => {
    if (Array.isArray(node)) {
      const out = node.map((value: unknown, i) => change(value, i));
      return out.some((value, i) => value !== node[i]) ? out : node;
    }
    if (!isPlainRecord(node)) return node;
    const entries = Object.entries(node);
    const out = entries.map(([key, value]) => [key, change(value, key)] as const);
    return out.some(([, value], i) => value !== entries[i]?.[1]) ? Object.fromEntries(out) : node;
  };
  /**
   * Una fórmula que pasa los topes no llega al esquema, que la leería entera: entra una cualquiera en su
   * lugar, y su problema ya quedó dicho.
   */
  const formulas = (node: unknown, path: PropertyKey[]) =>
    at(node, "shape", (shape) =>
      at(shape, "calculated", (list) => {
        if (!Array.isArray(list) || list.length > MAX_CALCULATED) return list;
        return each(list, (entry, i) =>
          at(entry, "formula", (formula) => {
            if (fitsFormulaLimits(formula)) return formula;
            const formulaAt = [...path, "shape", "calculated", i, "formula"];
            problems.push(problem(formulaAt, "formula_too_large", { maximum: FORMULA_MAX_NODES }));
            return EMPTY_FORMULA;
          }),
        );
      }),
    );
  const result = (node: unknown, path: PropertyKey[]) =>
    formulas(
      at(node, "slots", (slots) => cap(slots, [...path, "slots"], PAGE_MAX_SLOTS)),
      path,
    );

  let doc = at(raw, "datasets", (v) => cap(v, ["datasets"], PAGE_MAX_DATASETS));
  doc = at(doc, "models", (v) => cap(v, ["models"], PAGE_MAX_MODELS));
  doc = at(doc, "variables", (v) => cap(v, ["variables"], PAGE_MAX_VARIABLES));
  doc = at(doc, "widgets", (widgets) => {
    // Con más widgets que el tope, el esquema rechaza la lista sin mirar adentro.
    if (!Array.isArray(widgets) || widgets.length > PAGE_MAX_WIDGETS) return widgets;
    return each(widgets, (widget, i) => {
      const path: PropertyKey[] = ["widgets", i];
      const withData = at(widget, "data", (data) => {
        const dataAt = [...path, "data"];
        let next = at(data, "params", (v) => cap(v, [...dataAt, "params"], MAX_PARAMS));
        next = result(next, dataAt);
        return at(next, "extra", (extra) =>
          each(cap(extra, [...dataAt, "extra"], PAGE_MAX_EXTRA_RESULTS), (one, name) =>
            result(one, [...dataAt, "extra", name]),
          ),
        );
      });
      const withModel = at(withData, "modelData", (data) =>
        at(data, "slots", (v) => cap(v, [...path, "modelData", "slots"], PAGE_MAX_SLOTS)),
      );
      return at(withModel, "interactions", (list) => {
        if (!Array.isArray(list) || list.length > MAX_INTERACTIONS) return list;
        return each(list, (action, j) =>
          at(action, "pass", (v) =>
            cap(v, [...path, "interactions", j, "pass"], PAGE_MAX_VARIABLES),
          ),
        );
      });
    });
  });
  return { problems, forSchema: doc };
}

// ── Reglas cruzadas ────────────────────────────────────────────────────────────────────

/** Caracteres de control de C0 y C1 y los separadores de línea y de párrafo de Unicode. */
export function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * Una fecha `AAAA-MM-DD` del calendario gregoriano, del año 1 al 9999. Sin `Date`: `Date.UTC` lee
 * los años menores que 100 como 19xx. El año 0 no existe en Postgres, que es adonde llega la fecha
 * como parámetro.
 */
function isCalendarDate(text: string): boolean {
  const [y, m, d] = text.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 0;
  return d <= days;
}

export function checkVariable(name: string, v: PageVariable, out: PageProblem[]): void {
  const at = ["variables", name, "default"];
  if (v.type === "date" && v.default?.kind === "fixed" && !isCalendarDate(v.default.value)) {
    out.push(problem([...at, "value"], "invalid_date"));
  }
  if (v.type === "date_range" && v.default) {
    const d = v.default;
    if (d.kind === "fixed") {
      const fromOk = isCalendarDate(d.from);
      const toOk = isCalendarDate(d.to);
      if (!fromOk) out.push(problem([...at, "from"], "invalid_date"));
      if (!toOk) out.push(problem([...at, "to"], "invalid_date"));
      if (fromOk && toOk && d.from > d.to) out.push(problem([...at, "to"], "range_reversed"));
    } else if ((d.preset === "last_days") !== (d.days !== null)) {
      out.push(problem([...at, "days"], "days_mismatch"));
    }
  }
  if (v.type === "list" && v.default) {
    const want = v.itemType === "text" ? "string" : "number";
    v.default.forEach((item, i) => {
      if (typeof item !== want)
        out.push(problem([...at, i], "item_type_mismatch", { expected: want }));
    });
  }
  if (v.type === "field") {
    const choices = new Set<string>();
    v.choices.forEach((c, i) => {
      if (choices.has(c.field)) {
        out.push(
          problem(["variables", name, "choices", i, "field"], "duplicate_name", { name: c.field }),
        );
      }
      choices.add(c.field);
    });
    if (!choices.has(v.default)) out.push(problem(at, "not_allowed", { allowed: [...choices] }));
  }
}

export type PageShape = z.output<typeof shapeSchema>;
type Shape = PageShape;
const formulaVariables = PAGE_VARIABLE_TYPES.filter((type) =>
  Object.hasOwn(FORMULA_VARIABLE_TYPES, type),
);

type Result = {
  readonly shape?: Shape | undefined;
  readonly slots: z.output<typeof slotsSchema>;
  readonly compare?: z.output<typeof compareSchema> | undefined;
};

/**
 * Los campos que entrega una forma. Con `groupBy` o `measures` son esos más los calculados. Sin
 * ellos, la forma trabaja sobre las columnas del dataset, que el documento no conoce: devuelve
 * null y nada se compara contra ellas (eso va al guardar, con el registro).
 *
 * Un calculado usa medidas o calculados anteriores, nunca una columna de agrupación. Tampoco uno
 * declarado después, ni a sí mismo. Eso se sabe aunque la forma no conozca sus campos: el motor
 * busca ese nombre entre las columnas del dataset, y si lo encuentra, el calculado de más abajo
 * repite un nombre; si no, el campo no existe. Con cualquier dataset la forma no se puede aplicar
 * (ADR 0163).
 *
 * Por lo mismo, sin `groupBy` ni `measures` un calculado no puede llamarse como el campo de un
 * filtro de la forma, ni como una columna que nombra una fórmula: con esa columna repite su nombre.
 *
 * Cada campo lleva su papel: `dimension` si sale de `groupBy`, `measure` si es una medida o un
 * calculado. Lo lee el contrato de widget (ADR 0157) para las ranuras.
 */
function shapeOutputs(
  shape: Shape | undefined,
  at: PropertyKey[],
  out: PageProblem[],
): ReadonlyMap<string, PageFieldRole> | null {
  if (!shape) return null;
  const known = shape.groupBy !== undefined || shape.measures !== undefined;
  const fields = new Map<string, PageFieldRole>();
  // Sin `groupBy` ni `measures`, las columnas del dataset que la forma misma dice usar: los campos
  // de sus filtros y las columnas de sus fórmulas. La salida las trae todas, así que un calculado no
  // puede repetir su nombre.
  const columns = new Set(
    known
      ? []
      : [
          ...(shape.filters?.map((f) => f.field) ?? []),
          ...(shape.calculated?.flatMap(formulaColumns) ?? []),
        ],
  );
  const add = (name: string, path: PropertyKey[], role: PageFieldRole) => {
    if (fields.has(name) || columns.has(name)) {
      out.push(problem(path, "duplicate_name", { name }));
    }
    // Con un nombre repetido vale el primero: el documento ya no es válido.
    if (!fields.has(name)) fields.set(name, role);
  };
  shape.groupBy?.forEach((f, i) => {
    add(f, [...at, "groupBy", i], "dimension");
  });
  const usable = new Set<string>();
  shape.measures?.forEach((m, i) => {
    add(m.name, [...at, "measures", i, "name"], "measure");
    usable.add(m.name);
  });
  const calculatedNames = new Set(shape.calculated?.map((c) => c.name));
  shape.calculated?.forEach((c, i) => {
    const path = [...at, "calculated", i];
    for (const [key, ref] of calculatedRefs(c)) {
      // Sin `groupBy` ni `measures`, un nombre que no es de un calculado es una columna del
      // dataset. Uno que sí lo es tiene que estar declarado antes. Una fórmula distingue los dos: lo
      // que nombra como medida o calculado tiene que serlo.
      if (!usable.has(ref) && (known || c.op === "formula" || calculatedNames.has(ref))) {
        out.push(problem([...path, ...key], "unknown_field", { name: ref }));
      }
    }
    add(c.name, [...path, "name"], "measure");
    usable.add(c.name);
  });
  return known ? fields : null;
}

/** Cada pieza de una fórmula, con su ruta dentro de ella. */
export function* formulaPieces(
  node: FormulaNode,
  path: readonly PropertyKey[] = [],
): Generator<{ readonly node: FormulaNode; readonly path: readonly PropertyKey[] }> {
  yield { node, path };
  if (node.kind !== "call") return;
  for (const [i, arg] of node.args.entries()) yield* formulaPieces(arg, [...path, "args", i]);
}

/**
 * Los campos de la forma que usa un calculado, con la ruta donde los nombra. De una fórmula, las
 * medidas y los calculados; las columnas del dataset que ella nombra son sus nodos `column`.
 */
function calculatedRefs(
  c: z.output<typeof calculatedSchema>,
): readonly (readonly [path: readonly PropertyKey[], name: string])[] {
  if (c.op === "ratio") {
    return [
      [["numerator"], c.numerator],
      [["denominator"], c.denominator],
    ];
  }
  if (c.op !== "formula") return [[["field"], c.field]];
  return [...formulaPieces(c.formula)].flatMap(({ node, path }) =>
    node.kind === "measure" ? [[["formula", ...path], node.name] as const] : [],
  );
}
/** Las columnas del dataset que nombra una fórmula. */
const formulaColumns = (c: z.output<typeof calculatedSchema>): readonly string[] =>
  c.op !== "formula"
    ? []
    : [...formulaPieces(c.formula)].flatMap(({ node }) =>
        node.kind === "column" ? [node.name] : [],
      );
/** Los campos de la forma que usa un calculado, cada uno una vez. */
export const calculatedInputs = (c: z.output<typeof calculatedSchema>): readonly string[] => [
  ...new Set(calculatedRefs(c).map(([, name]) => name)),
];

/** Lo que mira otro período: va solo en un widget que se compara con uno (ADR 0274 y 0283). */
const PERIOD_FUNCTIONS: readonly string[] = ["compared", "change"];

/** Si el calculado mira las filas ya ordenadas por sí mismo, sin contar lo que usa. */
const accumulates = (c: z.output<typeof calculatedSchema>): boolean =>
  c.op === "cumulative" ||
  (c.op === "formula" &&
    [...formulaPieces(c.formula)].some(
      ({ node }) => node.kind === "call" && node.fn === "running",
    ));

/**
 * Los calculados que miran un acumulado, directo o a través de otro. El motor los calcula después
 * de ordenar, así que no se puede ordenar por ellos. Lo usan el documento y el motor de forma.
 */
export function orderDependentFields(shape: Shape | undefined): ReadonlySet<string> {
  const late = new Set<string>();
  for (const c of shape?.calculated ?? []) {
    if (accumulates(c) || calculatedInputs(c).some((ref) => late.has(ref))) late.add(c.name);
  }
  return late;
}

/** El papel de un campo que entrega una forma: una columna de agrupación o una medida. */
export const PAGE_FIELD_ROLES = ["dimension", "measure"] as const;
export type PageFieldRole = (typeof PAGE_FIELD_ROLES)[number];

/**
 * Los campos que entrega la forma de una página ya validada, con su papel, o null si la forma no
 * conoce sus campos (sin `groupBy` ni `measures`). Es la misma cuenta que usan las reglas
 * cruzadas: una sola fuente para el documento y para el contrato de widget.
 */
export function shapeFieldRoles(
  shape: z.output<typeof shapeSchema> | undefined,
): ReadonlyMap<string, PageFieldRole> | null {
  return shapeOutputs(shape, [], []);
}

/**
 * Los campos que entrega el enlace con un modelo, con su papel: cada dimensión de `by` y cada
 * medida.
 */
export function modelDataFieldRoles(data: PageModelData): ReadonlyMap<string, PageFieldRole> {
  return new Map<string, PageFieldRole>([
    ...(data.by ?? []).map((one) => [one.dimension, "dimension"] as const),
    ...data.measures.map((name) => [name, "measure"] as const),
  ]);
}

function boxesCross(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Un literal de `values`, como clave: mismo tipo JSON y mismo valor. */
const literalKey = (value: string | number | boolean | null) => `${typeof value}:${String(value)}`;

/** Lo que las condiciones de un widget piden de una variable, juntas. */
interface VariableDemand {
  set: boolean;
  empty: boolean;
  /** Cada `variable_in`, como claves. */
  inSets: Set<string>[];
  /** Algún `variable_in` sin null ni texto vacío: con él, la variable no puede estar vacía. */
  inWithoutEmpty: boolean;
  /** Todos los `variable_not_in`, juntos. */
  notIn: Set<string>;
  /** Los valores comunes a todos los `variable_in`, o null si no hay ninguno. */
  allIn: Set<string> | null;
}

/** Las condiciones de un widget, por variable. Los grupos no cuentan: nunca se sabe. */
function visibilityDemands(widget: PageWidget): Map<string, VariableDemand> {
  const demands = new Map<string, VariableDemand>();
  for (const c of widget.visibleWhen ?? []) {
    if (c.kind === "group") continue;
    let d = demands.get(c.name);
    if (!d) {
      d = {
        set: false,
        empty: false,
        inSets: [],
        inWithoutEmpty: false,
        notIn: new Set(),
        allIn: null,
      };
      demands.set(c.name, d);
    }
    if (!("values" in c)) {
      if (c.kind === "variable_set") d.set = true;
      else d.empty = true;
    } else {
      const keys = new Set<string>(c.values.map(literalKey));
      if (c.kind === "variable_not_in") {
        for (const k of keys) d.notIn.add(k);
      } else {
        d.inSets.push(keys);
        if (!c.values.some((v) => v === null || v === "")) d.inWithoutEmpty = true;
        const before: Set<string> | null = d.allIn;
        d.allIn = before === null ? keys : new Set([...before].filter((k) => keys.has(k)));
      }
    }
  }
  return demands;
}

/**
 * Si dos widgets no pueden verse a la vez con ningún valor de las variables, también uno mal tipado
 * que llegue por la dirección web. Con la semántica de `visibleWhen` (ADR 0151):
 *
 * - vacío es null, la lista vacía o el texto vacío; `variable_set` es lo contrario de
 *   `variable_empty`;
 * - `variable_in` se cumple si el valor es igual a uno de `values` (mismo tipo JSON y mismo valor)
 *   o, con una variable de tipo `list`, si alguno de sus elementos lo es; `variable_not_in` es lo
 *   contrario de `variable_in`.
 *
 * Se sabe cuando, sobre una misma variable, lo que pide uno y lo que pide el otro chocan:
 *
 * 1. uno pide `variable_set` y el otro `variable_empty`;
 * 2. uno pide `variable_empty` y el otro un `variable_in` sin null ni texto vacío;
 * 3. uno pide un `variable_in` cuyos valores están todos en los `variable_not_in` del otro;
 * 4. la variable no es una lista y no hay un valor común a todos los `variable_in` de los dos.
 *
 * Lo demás (grupos, variables distintas, dos `variable_not_in`, una lista en dos `variable_in`) no
 * se sabe sin evaluar, y se trata como si pudieran verse juntos. Cuesta, por par, a lo más los
 * valores de sus condiciones: cada widget se resume una vez (`visibilityDemands`).
 */
function demandsExclude(
  a: ReadonlyMap<string, VariableDemand>,
  b: ReadonlyMap<string, VariableDemand>,
  variables: ReadonlyMap<string, PageVariable>,
): boolean {
  const covered = (sets: readonly Set<string>[], by: ReadonlySet<string>) =>
    by.size > 0 && sets.some((s) => [...s].every((k) => by.has(k)));
  for (const [name, x] of a) {
    const y = b.get(name);
    const variable = variables.get(name);
    if (!y || !variable) continue;
    if ((x.set && y.empty) || (x.empty && y.set)) return true;
    if ((x.empty && y.inWithoutEmpty) || (y.empty && x.inWithoutEmpty)) return true;
    if (covered(x.inSets, y.notIn) || covered(y.inSets, x.notIn)) return true;
    if (variable.type !== "list" && x.allIn && y.allIn) {
      const [small, large] = x.allIn.size <= y.allIn.size ? [x.allIn, y.allIn] : [y.allIn, x.allIn];
      if (![...small].some((k) => large.has(k))) return true;
    }
  }
  return false;
}

/**
 * Lo que un esquema llano no puede decir. Corre solo sobre una página que ya pasó la estructura:
 * sobre una rota tendría que adivinar, y un problema inventado es peor que una segunda vuelta.
 *
 * Tampoco mira cuántas claves tiene cada mapa (datasets, variables, parámetros, ranuras, formas
 * adicionales, `pass`): eso lo dice `mapProblems`, antes del esquema.
 *
 * No mira lo que vive fuera del documento: que el dataset, sus columnas, sus parámetros, los
 * grupos, la otra página y la regla de comparación existan; ni lo que sabe el tipo de widget
 * (ranuras, formas adicionales, opciones, eventos, áreas). Eso va al guardar, con el registro
 * (ADR 0151).
 */
export function checkPage(page: Page): PageProblem[] {
  const out: PageProblem[] = [];
  const variables = new Map(Object.entries(page.variables));
  for (const [name, v] of variables) checkVariable(name, v, out);

  const oneLine = (text: string | undefined, path: PropertyKey[]) => {
    if (text !== undefined && hasControlCharacter(text))
      out.push(problem(path, "control_character"));
  };
  oneLine(page.title, ["title"]);
  for (const [name, v] of variables) {
    oneLine(v.label, ["variables", name, "label"]);
    if (v.type === "field") {
      v.choices.forEach((c, i) => {
        oneLine(c.label, ["variables", name, "choices", i, "label"]);
      });
    }
  }
  page.widgets.forEach((w, i) => {
    oneLine(w.title, ["widgets", i, "title"]);
  });

  /** La variable, si existe y es de uno de los tipos que se esperan. */
  const useVariable = (
    name: string,
    path: PropertyKey[],
    expected?: readonly PageVariableType[],
  ): PageVariable | undefined => {
    const found = variables.get(name);
    if (!found) out.push(problem(path, "unknown_variable", { name }));
    else if (expected && !expected.includes(found.type)) {
      out.push(problem(path, "wrong_variable_type", { name, expected, actual: found.type }));
    } else return found;
    return undefined;
  };

  /** El enlace con un modelo: sus variables, y que ranuras y orden nombren lo que pregunta. */
  const checkModelData = (
    data: PageModelData,
    at: PropertyKey[],
  ): ReadonlyMap<string, PageFieldRole> => {
    const outputs = modelDataFieldRoles(data);
    const seen = new Set<string>();
    const once = (name: string, path: PropertyKey[]) => {
      if (seen.has(name)) out.push(problem(path, "duplicate_name", { name }));
      seen.add(name);
    };
    data.by?.forEach((one, j) => {
      once(one.dimension, [...at, "by", j, "dimension"]);
    });
    data.measures.forEach((name, j) => {
      once(name, [...at, "measures", j]);
    });
    data.filters?.forEach((f, j) => {
      if (!("value" in f) || f.value.kind !== "variable") return;
      const kind =
        f.op === "between" ? "between" : f.op === "in" || f.op === "not_in" ? "list" : "scalar";
      useVariable(
        f.value.name,
        [...at, "filters", j, "value", "name"],
        FILTER_VARIABLE_TYPES[kind],
      );
    });
    const use = (name: string, path: PropertyKey[]) => {
      if (!outputs.has(name)) out.push(problem(path, "unknown_field", { name }));
    };
    data.sort?.forEach((one, j) => {
      use(one.field, [...at, "sort", j, "field"]);
    });
    for (const [slot, fields] of Object.entries(data.slots)) {
      fields.forEach((field, j) => {
        use(field, [...at, "slots", slot, j]);
      });
    }
    return outputs;
  };

  /**
   * Un resultado: la forma principal o una de `extra`. Revisa sus filtros, su comparación, y que
   * las ranuras y el orden nombren campos que la forma entrega. Devuelve esos campos, o null si la
   * forma no los conoce.
   */
  const checkResult = (
    result: Result,
    at: PropertyKey[],
  ): ReadonlyMap<string, PageFieldRole> | null => {
    result.shape?.filters?.forEach((f, j) => {
      if (!("value" in f) || f.value.kind !== "variable") return;
      const kind =
        f.op === "between" ? "between" : f.op === "in" || f.op === "not_in" ? "list" : "scalar";
      useVariable(
        f.value.name,
        [...at, "shape", "filters", j, "value", "name"],
        FILTER_VARIABLE_TYPES[kind],
      );
    });
    const against = result.compare?.against;
    if (against?.kind === "variable") {
      useVariable(against.name, [...at, "compare", "against", "name"], ["comparison"]);
    }
    const outputs = shapeOutputs(result.shape, [...at, "shape"], out);
    const comparesPeriods = against !== undefined && against.kind !== "measure";
    result.shape?.calculated?.forEach((c, j) => {
      if (c.op !== "formula") return;
      for (const { node, path } of formulaPieces(c.formula)) {
        const here = [...at, "shape", "calculated", j, "formula", ...path];
        if (node.kind === "variable") useVariable(node.name, here, formulaVariables);
        if (node.kind === "table" || (node.kind === "column" && node.table !== undefined)) {
          out.push(problem(here, "formula_not_in_widget", { what: "table" }));
        }
        // Sin un período con que comparar, la cifra nunca saldría (ADR 0283). Con el alternador,
        // quien mira puede elegir no comparar: ahí llega vacía y lo dice.
        if (node.kind === "call" && PERIOD_FUNCTIONS.includes(node.fn) && !comparesPeriods) {
          out.push(problem(here, "formula_not_in_widget", { what: "comparison" }));
        }
      }
    });
    // Un campo de salida, o una variable de campo cuyos candidatos tienen que salir todos.
    // Devuelve los campos que puede nombrar: el escrito, o los candidatos de la variable.
    const useOutput = (
      ref: z.output<typeof outputFieldSchema>,
      path: PropertyKey[],
    ): readonly string[] => {
      if (typeof ref === "string") {
        if (outputs && !outputs.has(ref)) out.push(problem(path, "unknown_field", { name: ref }));
        return [ref];
      }
      const variable = useVariable(ref.name, [...path, "name"], ["field"]);
      if (variable?.type !== "field") return [];
      const candidates = variable.choices.map((c) => c.field);
      const missing = outputs ? candidates.find((field) => !outputs.has(field)) : undefined;
      if (missing !== undefined) {
        out.push(problem(path, "unknown_field", { name: missing, variable: ref.name }));
      }
      return candidates;
    };
    // Las dos se saben sin conocer las columnas del dataset, así que valen también cuando la
    // forma no conoce sus campos (ADR 0163).
    const limit = result.shape?.limit;
    const aggregated = result.shape?.groupBy !== undefined || result.shape?.measures !== undefined;
    if (limit?.rest === true && !aggregated) {
      out.push(problem([...at, "shape", "limit", "rest"], "rest_needs_measures"));
    }
    const orderDependent = orderDependentFields(result.shape);
    result.shape?.sort?.forEach((s, j) => {
      const path = [...at, "shape", "sort", j, "field"];
      const late = useOutput(s.field, path).find((field) => orderDependent.has(field));
      // Con una variable de campo basta un candidato: la persona puede elegirlo.
      if (late !== undefined) {
        out.push(
          problem(path, "sort_by_cumulative", {
            name: late,
            ...(typeof s.field === "string" ? {} : { variable: s.field.name }),
          }),
        );
      }
    });
    for (const [slot, fields] of Object.entries(result.slots)) {
      fields.forEach((f, j) => {
        useOutput(f, [...at, "slots", slot, j]);
      });
    }
    if (against?.kind === "measure" && outputs && !outputs.has(against.field)) {
      out.push(
        problem([...at, "compare", "against", "field"], "unknown_field", { name: against.field }),
      );
    }
    return outputs;
  };

  const ids = new Map<string, number>();
  page.widgets.forEach((w, i) => {
    if (ids.has(w.id)) out.push(problem(["widgets", i, "id"], "duplicate_id", { id: w.id }));
    else ids.set(w.id, i);
  });

  page.widgets.forEach((w, i) => {
    const at: PropertyKey[] = ["widgets", i];
    if (Object.keys(w.options).length > MAX_OPTION_KEYS) {
      out.push(problem([...at, "options"], "too_many", { maximum: MAX_OPTION_KEYS }));
    }
    for (const bp of PAGE_BREAKPOINTS) {
      const box = w.layout[bp];
      if (box.x + box.w > PAGE_GRID_COLUMNS) {
        out.push(problem([...at, "layout", bp], "outside_grid", { columns: PAGE_GRID_COLUMNS }));
      }
    }
    w.visibleWhen?.forEach((c, j) => {
      if (c.kind !== "group") useVariable(c.name, [...at, "visibleWhen", j, "name"]);
    });

    // Los campos del resultado principal: de ahí sale el punto elegido.
    let outputs: ReadonlyMap<string, PageFieldRole> | null = null;
    const data = w.data;
    if (data) {
      const dataAt = [...at, "data"];
      if (!Object.hasOwn(page.datasets, data.dataset)) {
        out.push(problem([...dataAt, "dataset"], "unknown_dataset", { name: data.dataset }));
      }
      for (const [key, value] of Object.entries(data.params)) {
        if (value.kind === "variable") useVariable(value.name, [...dataAt, "params", key, "name"]);
      }
      outputs = checkResult(data, dataAt);
      for (const [name, result] of Object.entries(data.extra ?? {})) {
        checkResult(result, [...dataAt, "extra", name]);
      }
    }

    const modelData = w.modelData;
    if (modelData) {
      const dataAt = [...at, "modelData"];
      if (data) out.push(problem(dataAt, "two_data_sources"));
      if (!Object.hasOwn(page.models, modelData.model)) {
        out.push(problem([...dataAt, "model"], "unknown_model", { name: modelData.model }));
      }
      outputs = checkModelData(modelData, dataAt);
    }

    // Un campo del punto elegido: el widget tiene que tener datos, y la forma, ese campo.
    const usePoint = (field: string, path: PropertyKey[]) => {
      if ((!data && !modelData) || (outputs && !outputs.has(field))) {
        out.push(problem(path, "unknown_field", { name: field }));
      }
    };
    w.interactions?.forEach((action, j) => {
      const path = [...at, "interactions", j];
      if (action.action === "set_variable") {
        useVariable(action.variable, [...path, "variable"]);
        if (action.from) usePoint(action.from.field, [...path, "from", "field"]);
      }
      if (action.action === "clear_variables") {
        action.variables.forEach((name, k) => {
          useVariable(name, [...path, "variables", k]);
        });
      }
      if (action.action === "open_page") {
        for (const [key, value] of Object.entries(action.pass)) {
          if (value.kind === "variable") useVariable(value.name, [...path, "pass", key, "name"]);
          if (value.kind === "point") usePoint(value.field, [...path, "pass", key, "field"]);
        }
      }
    });
  });

  // Contenedores: que existan y que nadie quede dentro de sí mismo.
  const parentOf = (index: number): number | undefined => {
    const parent = page.widgets[index]?.layout.parent;
    return parent ? ids.get(parent.widget) : undefined;
  };
  page.widgets.forEach((w, i) => {
    const parent = w.layout.parent;
    if (!parent) return;
    const path = ["widgets", i, "layout", "parent", "widget"];
    if (!ids.has(parent.widget)) {
      out.push(problem(path, "unknown_widget", { id: parent.widget }));
      return;
    }
    // Sube por los padres; si vuelve a este widget hay ciclo. A lo más tantos pasos como widgets.
    let step = parentOf(i);
    for (let n = 0; step !== undefined && n < page.widgets.length; n += 1) {
      if (step === i) {
        out.push(problem(path, "parent_cycle", { id: parent.widget }));
        break;
      }
      step = parentOf(step);
    }
  });

  // Cruces: entre widgets del mismo lugar (mismo contenedor y área), en cada punto de quiebre.
  // Dos que nunca se ven a la vez (`demandsExclude`) pueden ocupar la misma caja. Cada widget se
  // resume una vez, y cada par se decide una vez para los tres puntos de quiebre.
  const demands = new Map<number, Map<string, VariableDemand>>();
  const demandsOf = (i: number, w: PageWidget) => {
    let found = demands.get(i);
    if (!found) {
      found = visibilityDemands(w);
      demands.set(i, found);
    }
    return found;
  };
  const exclusive = new Map<string, boolean>();
  const neverTogether = (k: number, earlier: PageWidget, j: number, later: PageWidget) => {
    if (!earlier.visibleWhen || !later.visibleWhen) return false;
    const key = `${k},${j}`;
    let found = exclusive.get(key);
    if (found === undefined) {
      found = demandsExclude(demandsOf(k, earlier), demandsOf(j, later), variables);
      exclusive.set(key, found);
    }
    return found;
  };
  const places = new Map<string, number[]>();
  page.widgets.forEach((w, i) => {
    const p = w.layout.parent;
    const key = p ? `${p.widget}\u0000${p.area}` : "";
    places.set(key, [...(places.get(key) ?? []), i]);
  });
  for (const members of places.values()) {
    for (const bp of PAGE_BREAKPOINTS) {
      members.forEach((j, n) => {
        const later = page.widgets[j];
        if (!later) return;
        for (const k of members.slice(0, n)) {
          const earlier = page.widgets[k];
          if (
            earlier &&
            boxesCross(earlier.layout[bp], later.layout[bp]) &&
            !neverTogether(k, earlier, j, later)
          ) {
            out.push(
              problem(["widgets", j, "layout", bp], "overlap", {
                widget: earlier.id,
                breakpoint: bp,
              }),
            );
            break;
          }
        }
      });
    }
  }
  return out;
}

// ── Validación completa ────────────────────────────────────────────────────────────────

export type PageValidation =
  | {
      readonly ok: true;
      readonly page: Page;
      readonly upgradedFrom: number | null;
      /** Textos con forma de código (`code_not_allowed`). Avisan; no rechazan. */
      readonly warnings: readonly PageProblem[];
    }
  | { readonly ok: false; readonly problems: readonly PageProblem[] };

/** Bytes del JSON del documento, o el motivo por el que no se puede escribir como JSON. */
function measure(raw: unknown): number | "too_deep" | "not_json" {
  try {
    return new TextEncoder().encode(JSON.stringify(raw) ?? "").length;
  } catch (error) {
    // Sin espacio en la pila: anida demasiado. Lo demás (un ciclo, un BigInt) no es JSON.
    return error instanceof RangeError ? "too_deep" : "not_json";
  }
}

/**
 * Valida un documento de página de cualquier versión. Responde con todos los problemas, cada uno
 * con su ruta (JSON Pointer) y su razón, o con la página en la versión actual.
 *
 * En orden: tamaño; versión (una más nueva que la app no se acepta, y se dice); los topes de los
 * mapas (`mapProblems`), las opciones (`optionProblems`), la estructura y lo que ningún campo
 * puede traer (`scanDocument`), juntos; y, si la estructura pasó, las reglas
 * cruzadas de `checkPage`. Una página válida trae además los avisos de `scanForCode`.
 */
export function validatePage(raw: unknown): PageValidation {
  const size = measure(raw);
  if (size === "too_deep") {
    return { ok: false, problems: [problem([], "too_deep", { maximum: PAGE_MAX_DEPTH })] };
  }
  if (size === "not_json") return { ok: false, problems: [problem([], "not_json")] };
  if (size > PAGE_MAX_BYTES) {
    return {
      ok: false,
      problems: [problem([], "document_too_large", { maximum: PAGE_MAX_BYTES })],
    };
  }
  return validateBody(raw, optionProblems(raw));
}

/**
 * Lo que sigue al tamaño. `options` dice qué widgets apartar: sus opciones no pasaron la revisión a
 * mano y llegan vacías al esquema, con las mismas rutas para lo demás.
 */
function validateBody(raw: unknown, options: ReturnType<typeof optionProblems>): PageValidation {
  const maps = mapProblems(raw);
  const trimmed = maps.forSchema;
  const forSchema =
    options.rejected.size === 0 || !isPlainRecord(trimmed) || !Array.isArray(trimmed.widgets)
      ? trimmed
      : {
          ...trimmed,
          widgets: trimmed.widgets.map((w: unknown, i) =>
            options.rejected.has(i) && isPlainRecord(w) ? { ...w, options: {} } : w,
          ),
        };
  const structure = checkDocumentStructure(pageDocument, forSchema);
  if (!structure.ok) {
    const reasons = structure.problems.map((p) => p.reason);
    // Sin versión conocida no hay forma contra la cual mirar: se dice solo eso.
    if (
      reasons.some((r) => r === "not_an_object" || r === "missing_version" || r === "newer_version")
    ) {
      return { ok: false, problems: structure.problems };
    }
  }
  const problems: PageProblem[] = [
    ...(structure.ok ? [] : structure.problems),
    ...maps.problems,
    ...options.problems,
    ...scanDocument(raw),
  ];
  // Las reglas cruzadas, solo sobre una estructura que pasó entera, mapas y opciones incluidos.
  if (structure.ok && options.rejected.size === 0 && maps.problems.length === 0) {
    for (const found of checkPage(structure.value)) problems.push(found);
  }
  if (problems.length > 0) return { ok: false, problems: finishProblems(problems) };
  if (!structure.ok) return { ok: false, problems: structure.problems };
  // Una página válida sale solo de un esquema que vio el documento tal como llegó. Si se apartaron
  // opciones y nadie dijo por qué (la revisión a mano y el esquema dirían cosas distintas), se
  // valida de nuevo sin apartar nada: nunca se devuelve una página con las opciones vaciadas. Un
  // mapa vaciado siempre trae su problema, así que aquí `trimmed` es el documento como llegó.
  if (forSchema !== raw) return validateBody(raw, { problems: [], rejected: new Set() });
  return {
    ok: true,
    page: structure.value,
    upgradedFrom: structure.upgradedFrom,
    warnings: finishProblems(scanForCode(raw)),
  };
}

/**
 * Le pone la versión a una página. Lanza si no calza con el esquema, y nada más: las reglas
 * cruzadas y `scanDocument` las corre `validatePage`, que es lo que llama quien guarda.
 */
export const serializePage = (page: Page) => pageDocument.serialize(page);
