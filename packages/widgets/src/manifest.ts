/**
 * El contrato de widget (ADR 0157). Un tipo de widget se declara como un conector de F1: con un
 * manifiesto y una declaración por cada versión del tipo. Nada en el visor ni en el constructor
 * conoce un widget por su nombre: todo sale de aquí.
 *
 * Una definición tiene cuatro partes:
 * - `manifest`: la identidad, en datos llanos (tipo, versión actual, nombre, icono, categoría y
 *   qué exporta). Sale por la API tal cual.
 * - `versions`: lo que el documento de página puede nombrar en cada versión del tipo, desde la 1
 *   y sin huecos: tamaño, ranuras, formas adicionales (`extra`), eventos, áreas de un contenedor y
 *   el esquema de opciones (Zod, llano, con valores por defecto).
 * - `upgrades`: la conversión de la versión N a la N+1 de lo que el tipo controla en un widget
 *   (`options`, `data` e `interactions`).
 * - `load`: carga el componente. Solo se llama cuando una página lo dibuja: ni registrar ni
 *   validar lo llaman.
 *
 * Un tipo no puede declarar código, expresiones ni fórmulas en sus opciones. Eso no se puede
 * comprobar solo (una heurística no decide qué es código): lo cuida la revisión del widget.
 */
import {
  DATASET_COLUMN_TYPES,
  type DatasetColumnType,
  type DocumentProblem,
  jsonPointer,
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

/** Versión de este contrato. Un tipo dice para cuál fue escrito. */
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

/** Lo que un widget sabe exportar (tarea 20). */
export const WIDGET_EXPORTS = ["csv", "xlsx", "image"] as const;
export type WidgetExport = (typeof WIDGET_EXPORTS)[number];

/** Tope de eventos, de áreas fijas y de etiquetas de opciones por versión. */
export const WIDGET_MAX_EVENTS = 20;
export const WIDGET_MAX_AREAS = 50;
export const WIDGET_MAX_OPTION_LABELS = 500;
/** Tope de valores con etiqueta por cada lista cerrada. */
export const WIDGET_MAX_VALUE_LABELS = 500;
/** Tope de versiones de un tipo: el mismo de `typeVersion` en el documento. */
export const WIDGET_MAX_VERSION = 1000;
/** Cuántas opciones de imagen puede declarar una versión (ADR 0212). */
export const WIDGET_MAX_IMAGES = 20;

/** Un texto visible, en cada idioma de la app. */
export interface LocalizedText {
  readonly es: string;
  readonly en: string;
}

export interface WidgetManifest {
  readonly contract: number;
  /** El `type` que nombra el documento. */
  readonly type: string;
  /** La versión actual del tipo: la más alta de `versions`. */
  readonly version: number;
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly icon: string;
  readonly category: WidgetCategory;
  readonly exports: readonly WidgetExport[];
}

/** Una ranura de datos: qué campos espera, cuántos y de qué papel y tipo. */
export interface SlotDeclaration {
  readonly label: LocalizedText;
  /** 0: la ranura puede faltar. Desde 1, es obligatoria y pide al menos esos campos. */
  readonly min: number;
  readonly max: number;
  /** Qué papel puede tener cada campo en la forma: columna de agrupación o medida. */
  readonly roles: readonly PageFieldRole[];
  /** Qué tipos de columna acepta. El documento no los conoce: los revisa el guardado (tarea 5). */
  readonly types: readonly DatasetColumnType[];
}

/** Una forma adicional del mismo dataset (`data.extra`) que el tipo sabe dibujar. */
export interface ExtraDeclaration {
  readonly label: LocalizedText;
  readonly required: boolean;
  /** Si admite `compare`. */
  readonly compare: boolean;
  readonly slots: Readonly<Record<string, SlotDeclaration>>;
}

export interface DataDeclaration {
  /** Si el widget no se puede dibujar sin datos. */
  readonly required: boolean;
  /** Si admite comparación de período (`data.compare`). */
  readonly compare: boolean;
  readonly slots: Readonly<Record<string, SlotDeclaration>>;
  readonly extra: Readonly<Record<string, ExtraDeclaration>>;
}

/** Un evento que el widget emite: lo nombra `interactions[].on`. */
export interface EventDeclaration {
  readonly label: LocalizedText;
  /** Si trae el punto elegido: solo entonces vale `{ kind: "point" }` en `from` y en `pass`. */
  readonly point: boolean;
  /**
   * Los tipos de variable que puede escribir con su propio valor (`set_variable` sin `from`): el
   * valor de un control. Vacío: el evento no trae valor.
   */
  readonly value: readonly PageVariableType[];
}

/** Las áreas de un contenedor, donde van sus hijos (`layout.parent.area`). */
export type AreasDeclaration =
  | { readonly kind: "fixed"; readonly names: Readonly<Record<string, LocalizedText>> }
  /** Salen de una opción: una lista de objetos, y `key` es el texto que da el nombre. */
  | { readonly kind: "option"; readonly option: string; readonly key: string };

export interface BoxSize {
  readonly w: number;
  readonly h: number;
}
export type SizeDeclaration = Readonly<
  Record<PageBreakpoint, { readonly min: BoxSize; readonly recommended: BoxSize }>
>;

/** Lo que el documento puede nombrar en una versión del tipo. */
export interface WidgetVersion<S extends z.ZodType = z.ZodType> {
  /** Tamaño mínimo y recomendado en la grilla. Lo usan el editor y el agente; no rechaza. */
  readonly size: SizeDeclaration;
  /** null: el widget no lleva datos. */
  readonly data: DataDeclaration | null;
  readonly events: Readonly<Record<string, EventDeclaration>>;
  /** null: no es un contenedor. */
  readonly areas: AreasDeclaration | null;
  /** Objeto estricto y llano de Zod. Cada opción de primer nivel es obligatoria o tiene valor por defecto. */
  readonly options: S;
  /** Etiqueta de cada opción, por su camino: `tabs`, `tabs.*.label`. Una por cada una. */
  readonly optionLabels: Readonly<Record<string, LocalizedText>>;
  /**
   * Etiqueta de cada valor de una lista cerrada (`z.enum`, `z.literal`), por el camino de su opción
   * y el valor: `{ format: { currency: { es: "Moneda", en: "Currency" } } }`. Una por cada valor.
   * Las lee el panel de propiedades de F3. Como `optionLabels`, no va en la copia congelada.
   */
  readonly valueLabels: Readonly<Record<string, Readonly<Record<string, LocalizedText>>>>;
  /**
   * Las opciones que son imágenes, por su camino como en `optionLabels` (`image`, `columns.*.image`).
   * Su valor es una referencia a un campo (la dirección viene en esa columna de los datos) o un
   * texto (la dirección la escribe el autor). Solo estas las trae la app por su servidor, y el
   * componente las pide con `images.src` (ADR 0212). Sin esto, el tipo no muestra imágenes.
   */
  readonly images?: readonly string[] | undefined;
  /**
   * Las opciones que la galería pregunta al agregar un widget, por su camino como en `optionLabels`
   * (ADR 0264): las de `compare` si se agrega comparando y las de `trend` si se agrega con su forma
   * en el tiempo. Cada una es un sí o no, o una lista cerrada, con valor por defecto; en una lista de
   * objetos (`columns.*.goodWhen`) lo elegido vale para todos. No va en la copia congelada: no cambia
   * lo que el documento puede decir.
   */
  readonly askOnAdd?: AskOnAdd | undefined;
}

export interface AskOnAdd {
  readonly compare?: readonly string[] | undefined;
  readonly trend?: readonly string[] | undefined;
}

/** Una opción que se puede preguntar al agregar: un sí o no, o una lista cerrada de textos. */
export type AskedOption =
  | { readonly path: string; readonly kind: "boolean"; readonly fallback: boolean }
  | {
      readonly path: string;
      readonly kind: "choice";
      readonly values: readonly string[];
      readonly fallback: string;
    };

/** Lo más que un tipo pregunta por cada cosa que se agrega. */
export const WIDGET_MAX_ASKED = 20;

/**
 * La opción de `path` en el JSON Schema de las opciones, si se puede preguntar: `key` o
 * `lista.*.key`. `null` si no existe, no tiene valor por defecto o no es un sí o no ni una lista.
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

/** Lo que el tipo controla de un widget del documento, y lo único que una conversión cambia. */
export interface WidgetParts {
  readonly options: Readonly<Record<string, unknown>>;
  readonly data?: PageWidget["data"];
  readonly interactions?: PageWidget["interactions"];
}

/** Convierte las partes de un widget de la versión N a la N+1. */
export type WidgetUpgrade = (previous: WidgetParts) => WidgetParts;

export interface WidgetDefinition<Component = unknown> {
  readonly manifest: WidgetManifest;
  readonly versions: Readonly<Record<number, WidgetVersion>>;
  readonly upgrades: Readonly<Record<number, WidgetUpgrade>>;
  readonly load: () => Promise<Component>;
}

// ── Esquemas de la declaración (lo que no es el esquema de opciones) ──────────────────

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

const slotSchema = z.strictObject({
  label: localizedSchema,
  min: z.number().int().min(0).max(PAGE_SLOT_MAX_FIELDS),
  max: z.number().int().min(1).max(PAGE_SLOT_MAX_FIELDS),
  roles: z.array(z.enum(PAGE_FIELD_ROLES)).min(1).max(PAGE_FIELD_ROLES.length),
  types: z.array(z.enum(DATASET_COLUMN_TYPES)).min(1).max(DATASET_COLUMN_TYPES.length),
});
const slotsSchema = z.record(nameSchema, slotSchema);

const boxSize = z.strictObject({
  w: z.number().int().min(1).max(PAGE_GRID_COLUMNS),
  h: z.number().int().min(1).max(100),
});
const breakpointSize = z.strictObject({ min: boxSize, recommended: boxSize });

/** El camino de una opción en sus etiquetas: `tabs`, `tabs.*.label`. */
const optionPathSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}(\.(\*|[a-zA-Z][a-zA-Z0-9_]{0,63}))*$/);

/** La declaración de una versión, menos `options`, que se revisa aparte. */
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
});

// ── Razones propias del contrato ───────────────────────────────────────────────────────

/**
 * Las razones de una definición que no cumple el contrato. Lo que no calza con la forma de la
 * declaración sale con las razones de estructura de todo documento (`required`, `wrong_type`,
 * `bad_format`, `too_many`…), con la misma ruta y los mismos `params`.
 */
export const WIDGET_DEFINITION_REASONS = [
  /** Las versiones no van de 1 a N sin huecos. La ruta es la versión que sobra o la que falta. */
  "version_gap",
  /** `manifest.version` no es la versión más alta de `versions`. `params.expected`. */
  "version_mismatch",
  /** Falta la conversión de la versión N a la N+1 (ruta `/upgrades/N`). */
  "missing_upgrade",
  /** Una conversión que no lleva a ninguna versión. */
  "unknown_upgrade",
  /** `load` o una conversión no es una función. */
  "not_a_function",
  /** El esquema de opciones no es un objeto estricto de Zod. */
  "options_not_strict_object",
  /**
   * El esquema de opciones tiene un nodo, un campo o un valor que no está en la lista cerrada
   * (`WIDGET_OPTION_NODES`): algo que su copia congelada no puede decir, o que puede tardar sin
   * tope. `params.detail` dice qué: `node` (con `params.node`, el tipo), `field` (con
   * `params.field`), `value` (con `params.field`), o un nombre para lo conocido: `transform`,
   * `refine`, `rewrite`, `coerce`, `catch`, `prefault`, `recursive`, `not_json`, `not_strict`,
   * `meta`, `pattern`, `format`, `cannot_freeze`, `cannot_copy`. La ruta es la opción donde está.
   */
  "options_not_plain",
  /** Una opción de primer nivel que no es obligatoria ni tiene valor por defecto. */
  "option_without_default",
  /** El valor por defecto de una opción no pasa su propio esquema. */
  "bad_default",
  /** Una opción sin etiqueta. La ruta es la etiqueta que falta. */
  "missing_label",
  /** Una etiqueta de una opción que no existe. */
  "unknown_label",
  /** El mínimo pasa al máximo, o el mínimo al recomendado. `params.maximum`. */
  "min_over_max",
  /**
   * Las áreas salen de una opción que no es una lista de objetos con ese texto obligatorio, con el
   * patrón de los nombres.
   */
  "bad_area_option",
  /**
   * Un nodo de las opciones acepta `{ kind: "field", field }` o `{ kind: "variable", name }` sin ser
   * la referencia de `optionFieldRef()` u `optionVariableRef()`: la página lo leería como
   * referencia. O un nodo marcado como referencia que no es el de la función. `params.shape`.
   */
  "reserved_shape",
  /**
   * El nombre del tipo no es de su espacio: uno del catálogo no empieza con `x-`, y uno de afuera es
   * `x-<autor>-<tipo>` (`WIDGET_EXTERNAL_TYPE_PATTERN`). `params.origin`.
   */
  "reserved_type_name",
  /**
   * Una opción de imagen (`images`) que no existe en las opciones, o que se repite (ADR 0212).
   */
  "unknown_image",
  /**
   * Una opción de `askOnAdd` que no se puede preguntar: no existe, se repite, o no es un sí o no ni
   * una lista cerrada con valor por defecto (ADR 0264).
   */
  "unaskable_option",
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

// ── Esquema de opciones ────────────────────────────────────────────────────────────────

/** La definición interna de un nodo de Zod (o de una revisión), si lo es. */
function zodDef(node: unknown): Record<string, unknown> | null {
  if (node === null || typeof node !== "object" || !("_zod" in node)) return null;
  const internals = node._zod;
  if (internals === null || typeof internals !== "object" || !("def" in internals)) return null;
  return isRecord(internals.def) ? internals.def : null;
}

/** El constructor de un nodo de Zod, sin llamar a nada del nodo. */
function constructorOf(node: object): unknown {
  return "_zod" in node && isRecord(node._zod) ? node._zod.constr : undefined;
}

/** Las claves de `.meta()` que un esquema de opciones puede llevar: ninguna describe el valor. */
const PLAIN_META: ReadonlySet<string> = new Set(["title", "description", "widgetReference"]);

function isPlainMeta(meta: unknown): meta is Record<string, string> {
  return (
    isRecord(meta) &&
    Object.entries(meta).every(([key, value]) => PLAIN_META.has(key) && typeof value === "string")
  );
}

// ── Patrones y formatos aprobados ──────────────────────────────────────────────────────

/** Una expresión regular por lo que hace: su texto y sus banderas. */
const regexKey = (pattern: unknown): string =>
  pattern instanceof RegExp ? `/${pattern.source}/${pattern.flags}` : "";

/**
 * Los formatos de texto de Zod que un esquema de opciones puede usar: los que pide el catálogo de
 * F2, medidos con textos de 20.000 caracteres (ADR 0157, «Cambios después de la revisión»). Es una
 * lista cerrada, como `WIDGET_OPTION_PATTERNS` de core:
 * - `date`: `z.iso.date()`;
 * - `datetime`: `z.iso.datetime()`, con o sin `offset` y `local`, sin `precision`.
 * Ninguna dirección (`url`): la de Zod recorta los espacios y quita tabulaciones y saltos de línea
 * del valor, así que el componente no recibiría lo que guarda el documento. La decide la tarea de
 * imagen y enlace. Sumar uno después no invalida ninguna copia congelada.
 */
export const WIDGET_OPTION_FORMATS = ["date", "datetime"] as const;

/** Los patrones que puede llevar cada lugar: los de core, y los que arma la librería que corre. */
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
 * El `when` que Zod pone en sus revisiones de largo (no revisar lo que no tiene largo). Es una sola
 * función de la librería, la misma en todas: se compara por identidad, no por su texto. Un `when`
 * del autor no es esta, y no pasa.
 */
const ZOD_WHEN: unknown = z.minLength(1)._zod.def.when;

// ── La lista cerrada de nodos ──────────────────────────────────────────────────────────

type Scalar = string | number | boolean | null;

/** Lo que puede valer un campo de la definición de un nodo. */
type FieldRule =
  /** Uno de estos valores. */
  | { readonly is: "one_of"; readonly values: readonly Scalar[] }
  /** Un número finito, un sí o no, o un texto. */
  | { readonly is: "number" | "boolean" | "text" }
  /** Las entradas de un `z.enum`: textos o números. */
  | { readonly is: "entries" }
  /** Los valores de un `z.literal`: textos, números, sí o no, o null. */
  | { readonly is: "values" }
  /** El valor por defecto: se lee una vez y queda como dato JSON. */
  | { readonly is: "default" }
  /** El texto de un error: una función. Se admite y no se copia; nunca se llama. */
  | { readonly is: "message" }
  /** El `when` de una revisión de largo: solo el de Zod (`ZOD_WHEN`). No se copia: Zod lo repone. */
  | { readonly is: "zod_when" }
  /** Una expresión regular de esa lista. */
  | { readonly is: "pattern"; readonly approved: ReadonlySet<string> }
  /** Un nodo hijo. `inner`: el camino de su opción suma `*`. `nullable`: puede ser null. */
  | { readonly is: "node"; readonly inner: boolean; readonly nullable?: true }
  /** Una lista de nodos hijos. */
  | { readonly is: "nodes"; readonly inner: boolean }
  /** El `z.never()` de un objeto estricto. */
  | { readonly is: "never" }
  /** Las opciones de un objeto, por nombre. */
  | { readonly is: "shape" }
  /** Las revisiones de un nodo, de esos tipos. */
  | { readonly is: "checks"; readonly kinds: readonly string[] };

interface NodeSpec {
  /** El constructor de la librería que arma el nodo desde su definición. */
  readonly constr: new (
    def: never,
  ) => unknown;
  /** Cada campo que la definición puede tener, y lo que puede valer. Ninguno más. */
  readonly fields: Readonly<Record<string, FieldRule>>;
  /** Los campos que no pueden faltar (el `never` de un objeto estricto). */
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
 * Los nodos que un esquema de opciones puede tener: una lista cerrada, por tipo de nodo, con cada
 * campo de su definición y lo que puede valer (ADR 0157, «Segunda revisión»). Es lo que produce un
 * esquema llano con lo aprobado en Zod 4.6.7, y nada más:
 * - un nodo que no está, o un campo que no está, da `options_not_plain` con su camino. También lo
 *   que una versión nueva de Zod sume: un nodo o un campo nuevo no pasa hasta que se decida aquí;
 * - un nodo con otro constructor que el de la lista no pasa, aunque su definición sea igual;
 * - la misma lista arma el validador desde la copia congelada (`optionSchemaFromRules`).
 * Fuera, por decisión: `intersection` (la página la leería mal, menor 1), `z.xor()`, un mapa
 * parcial o que deja pasar claves, `z.any()` y `z.unknown()` (aceptan cualquier valor, también una
 * referencia).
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

/** Cada nodo de la lista con los campos que puede tener. Lo leen las pruebas que la cuidan. */
export const WIDGET_OPTION_NODES: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    Object.entries(OPTION_NODES).map(([kind, spec]) => [kind, Object.keys(spec.fields).sort()]),
  ),
);

/**
 * El tipo de nodo de una definición, como lo nombra la lista: el `type` de Zod (`string`), con el
 * formato si lo tiene (`string/date`, `number/safeint`), `union/discriminated` y
 * `union/exclusive`, o la revisión
 * (`check/max_length`, `check/regex`).
 */
export function optionNodeKind(def: Record<string, unknown>): string {
  const { type, check: name, format } = def;
  if (typeof type !== "string") {
    if (typeof name !== "string") return "";
    return `check/${name === "string_format" ? String(format) : name}`;
  }
  if (name !== undefined) return `${type}/${String(format)}`;
  if (type === "union" && Object.hasOwn(def, "discriminator")) return "union/discriminated";
  // `z.xor()`: una unión que exige una sola rama.
  if (type === "union" && Object.hasOwn(def, "inclusive")) return "union/exclusive";
  return type;
}

/** El nodo de la lista para ese tipo, si está, y si cabe en ese lugar. */
function specFor(kind: string, kinds?: readonly string[]): NodeSpec | undefined {
  if (kinds && !kinds.includes(kind)) return undefined;
  if (kind.startsWith("check/") && !kinds) return undefined;
  return Object.hasOwn(OPTION_NODES, kind) ? OPTION_NODES[kind] : undefined;
}

/**
 * El nombre del problema de un nodo que no está en la lista. Solo nombra: lo que decide es la
 * lista. Lo que no está aquí es `node`, con su tipo.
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
  // Un patrón armado con las partes: no está en la lista y puede tardar.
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

/** El nombre del problema de un campo que no está en la lista. Lo demás es `field`, con su nombre. */
const REJECTED_FIELDS: Readonly<Record<string, string>> = {
  coerce: "coerce",
  // Un mapa que deja pasar las claves que no son de su lista.
  mode: "not_strict",
};

const isScalar = (value: unknown): value is Scalar =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

/** Si un valor cabe en un campo que es dato (no un nodo ni una función). */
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

/** Un valor JSON copiado: lo que queda de él después de guardarlo y leerlo. */
const jsonCopy = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/** El camino de una opción, como en `optionLabels`: `["tabs", "*", "id"]`. */
type OptionPath = readonly string[];

interface NotPlain {
  readonly path: OptionPath;
  readonly params: Record<string, string>;
}

/** Lo leído de un esquema de opciones: sus reglas en datos, o lo que no cabe en la lista. */
interface OptionReading {
  readonly rules: unknown;
  readonly problems: readonly NotPlain[];
}

/** Un campo que no cabe en la lista, y por qué. */
class Rejected {
  constructor(readonly detail: string) {}
}

/** Un campo que no se copia (`error`, el `when` de Zod). */
const OMIT = Symbol("omit");

/**
 * Lee un esquema de opciones contra la lista cerrada de nodos, y saca sus reglas en datos llanos:
 * la definición de cada nodo, campo por campo, con las expresiones como `{ regex, flags }`, el
 * valor por defecto como JSON y el `.meta()` aprobado. Ninguna función pasa a las reglas: el texto
 * de un error no se copia, y el `when` de Zod tampoco (Zod lo repone al armar el nodo).
 *
 * Lee cada campo una vez. Un valor por defecto escrito como función, o un nodo que el autor
 * devuelve con un getter, corre aquí y en ningún otro lugar. Un problema por nodo: el primero.
 */
function readOptionRules(schema: unknown): OptionReading {
  const found = new Map<string, NotPlain>();
  const add = (path: OptionPath, detail: string, extra: Record<string, string> = {}) => {
    found.set(`${jsonPointer(path)} ${detail}`, { path, params: { detail, ...extra } });
  };
  const ancestors = new Set<object>();

  // La frontera con lo del autor: leer un nodo nunca lanza. Un getter o un Proxy que lanza en
  // cualquier lugar del nodo (`_zod`, su definición, sus claves, su `.meta()`), o la pila que se
  // acaba al leer un esquema demasiado hondo, es un problema en el camino de ese nodo. No es un tope
  // de profundidad: los pasos que siguen a la lectura todavía pueden acabar la pila.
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
    // Un nodo dentro de sí mismo, con `lazy` o con un getter: recursión.
    if (ancestors.has(value)) {
      add(path, "recursive");
      return null;
    }
    const kind = optionNodeKind(def);
    const spec = specFor(kind, kinds);
    if (!spec) {
      // `refine` deja un nodo `custom` que también es una revisión: se nombra por su tipo.
      const named = [kind, typeof def.type === "string" ? def.type : ""]
        .map((k) => (Object.hasOwn(REJECTED_DETAILS, k) ? REJECTED_DETAILS[k] : undefined))
        .find((d) => d !== undefined);
      const detail = named ?? (def.check === "string_format" ? "format" : "node");
      add(path, detail, detail === "node" ? { node: kind } : {});
      return null;
    }
    // Con otro constructor, la misma definición valida otra cosa (`z.stringFormat("date", …)`).
    if (constructorOf(value) !== spec.constr) {
      add(path, def.check === "string_format" ? "format" : "cannot_copy");
      return null;
    }
    // `.meta()` se copia encima del JSON Schema: con `maxLength` o `default` diría otra cosa que lo
    // que se valida. Solo valen las claves que no describen el valor.
    const meta = value instanceof z.ZodType ? z.globalRegistry.get(value) : undefined;
    if (meta !== undefined && !isPlainMeta(meta)) {
      add(path, "meta");
      return null;
    }
    if ((spec.required ?? []).some((key) => !Object.hasOwn(def, key))) {
      add(path, "not_strict");
      return null;
    }
    // La definición se lee entera. Zod lee también lo que llega por el prototipo, una clave que no
    // se enumera o un `Symbol`: lo que la lista no puede ver no pasa.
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
          // Con `out[name] =`, una opción llamada `__proto__` cambiaría el prototipo y
          // desaparecería de las reglas.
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

/** El esquema de opciones tiene algo que no es un dato: no se puede congelar. */
class NotPlainRules extends Error {}

/** La copia congelada del esquema de opciones: su JSON Schema de entrada, con los valores por defecto. */
export function freezeOptions(schema: z.ZodType): unknown {
  return JSON.parse(
    JSON.stringify(z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" })),
  );
}

/**
 * Las reglas del esquema de opciones, enteras: la definición de Zod de cada nodo, en datos llanos
 * (`readOptionRules`). Es lo que Zod lee al validar, así que nada de lo que se valida queda fuera.
 * El JSON Schema solo no alcanza: no dice las banderas de un patrón ni si una revisión corta las
 * siguientes (`abort`). Lanza si el esquema tiene algo que no está en la lista cerrada.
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

/** Arma un nodo desde sus reglas, con el constructor de la lista. Lanza si no caben en ella. */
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
      // El valor por defecto es un dato, y cada uso recibe su propia copia.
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
 * Arma el esquema de opciones desde sus reglas congeladas (`freezeOptionRules`), que son datos:
 * cada nodo con el constructor de la lista cerrada y su definición copiada de las reglas. Es lo que
 * valida las páginas. No queda ninguna función del autor, porque nunca se copia ninguna: las únicas
 * funciones son las que la librería pone al armar cada nodo. Lanza si las reglas no caben en la
 * lista.
 */
export function optionSchemaFromRules(rules: unknown): z.ZodType {
  const schema = buildNode(rules);
  if (!(schema instanceof z.ZodType)) throw new NotPlainRules();
  return schema;
}

/**
 * Una copia propia del esquema de opciones: sus reglas leídas una vez, y el esquema armado desde
 * ellas (`optionSchemaFromRules`). No comparte nada con el original. Lanza si no se puede copiar.
 */
export function copyOptionSchema(schema: z.ZodType): z.ZodType {
  return optionSchemaFromRules(freezeOptionRules(schema));
}

/**
 * Recorre un esquema de opciones ya armado desde sus reglas: cada nodo y sus revisiones, con el
 * camino de su opción. Cada nodo se visita una vez, en el primer camino donde aparece. El valor por
 * defecto no se lee: es un dato, no un nodo. `false`: no se entra en ese nodo.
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
 * Una opción que nombra un campo de la forma principal del widget: `{ kind: "field", field }`.
 * Con la misma forma de las referencias del documento (ADR 0151), y la revisión de la página
 * comprueba que el campo salga de la forma. Una opción no nombra campos con un texto suelto.
 */
export const optionFieldRef = () =>
  z
    .strictObject({ kind: z.literal("field"), field: z.string().min(1).max(200) })
    .meta({ widgetReference: "field" });

/** Una opción que nombra una variable de la página: `{ kind: "variable", name }`. */
export const optionVariableRef = () =>
  z
    .strictObject({ kind: z.literal("variable"), name: z.string().regex(PAGE_NAME_PATTERN) })
    .meta({ widgetReference: "variable" });

/**
 * Las dos formas que la página lee como referencia en `options`, sin mirar el esquema: todo objeto
 * que es exactamente `{ kind: "field", field }` o `{ kind: "variable", name }` (ADR 0157, punto 3).
 */
const REFERENCE_SHAPES = [
  { kind: "field", key: "field", rules: JSON.stringify(freezeOptionRules(optionFieldRef())) },
  { kind: "variable", key: "name", rules: JSON.stringify(freezeOptionRules(optionVariableRef())) },
] as const;

/** Si un nodo puede aceptar algún texto. Conservador: ante la duda, sí. */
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

/** Si un nodo que no es referencia acepta un valor con una de esas dos formas. */
function acceptsReference(
  def: Record<string, unknown>,
  shape: (typeof REFERENCE_SHAPES)[number],
): boolean {
  if (def.type === "object" && isRecord(def.shape)) {
    const { kind, [shape.key]: value, ...others } = def.shape;
    // Exacto en `kind` (se prueba el texto), conservador en el otro texto, y las demás claves
    // tienen que poder faltar. Sin la otra clave no la acepta: el objeto es estricto (menor 2).
    return (
      kind instanceof z.ZodType &&
      kind.safeParse(shape.kind).success &&
      value !== undefined &&
      acceptsText(value) &&
      Object.values(others).every((o) => o instanceof z.ZodType && o._zod.optin !== undefined)
    );
  }
  if (def.type === "record" && def.keyType instanceof z.ZodType) {
    // Exacto: `{ kind: "field", field: "field" }` es un valor de este mapa.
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
 * Las formas reservadas: un nodo que no es `optionFieldRef()` ni `optionVariableRef()` no puede
 * aceptar un valor con su forma, porque la página lo leería como referencia. Y un nodo marcado
 * como referencia tiene que ser el de la función, sin cambios.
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
    // Un nodo, un problema: la primera forma que acepta.
    const shape = REFERENCE_SHAPES.find((s) => acceptsReference(def, s));
    if (shape) {
      out.push(problem([...at, "options", ...path], "reserved_shape", { shape: shape.kind }));
    }
    return true;
  });
  return out;
}

/**
 * La copia congelada de una versión: todo lo que el documento puede nombrar (opciones, ranuras,
 * formas adicionales, eventos y áreas), sin etiquetas ni tamaño, que se pueden corregir sin versión
 * nueva. Cambiar una versión publicada en el lugar invalidaría páginas guardadas: la suite lo atrapa.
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
  // Las reglas se leen una vez, y el JSON Schema sale del esquema armado desde ellas: es lo que
  // valida, y no corre nada del autor.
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
      // Qué trae la app por su servidor: cambiarlo cambia el contrato. Sin imágenes no se escribe,
      // y las copias congeladas de antes quedan iguales (ADR 0212).
      ...(version.images !== undefined && version.images.length > 0
        ? { images: [...version.images].sort() }
        : {}),
    }),
  );
}

type JsonSchema = Record<string, unknown>;

/** Las opciones de un JSON Schema: sus caminos (`tabs`, `tabs.*.label`) y los valores de cada lista cerrada. */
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
    // Una referencia es una sola opción: lleva la etiqueta de su camino y nada más adentro.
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
    // Las claves de un mapa de lista cerrada llevan etiqueta, en el camino del mapa (menor 4).
    if (isRecord(node.propertyNames)) keyValues(node.propertyNames, prefix);
    const inner = prefix === "" ? "*" : `${prefix}.*`;
    if (isRecord(node.items)) visit(node.items, inner);
    if (isRecord(node.additionalProperties)) visit(node.additionalProperties, inner);
  };
  visit(root, "");
  return { paths, values };
}

/** Los caminos de todas las opciones de un JSON Schema: `tabs`, `tabs.*.label`. */
export function optionPaths(root: unknown): string[] {
  return [...optionTree(root).paths].sort();
}

/**
 * Los valores de cada lista cerrada (`z.enum`, `z.literal`) de un JSON Schema, por el camino de su
 * opción: `{ format: ["currency", "number", "percent"] }`. Cada uno lleva su etiqueta en
 * `valueLabels`. Los de una referencia no: la referencia es una sola opción.
 */
export function optionValues(root: unknown): Record<string, string[]> {
  return Object.fromEntries(
    [...optionTree(root).values.entries()]
      .map(([path, set]) => [path, [...set].sort()] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** Lo revisado del esquema de opciones de una versión: sus problemas y, si no tiene, sus reglas. */
interface OptionSchemaReview {
  readonly problems: DefinitionProblem[];
  readonly rules: unknown;
}

/**
 * Revisa el esquema de opciones de una versión. `at` es la ruta de la versión. Lee el esquema del
 * autor una sola vez (`readOptionRules`); todo lo demás se revisa sobre el esquema armado desde
 * esas reglas, que es el que guarda el registro: lo revisado es lo que valida.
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
    // Mirar la raíz ya corre lo del autor (un Proxy, un getter): si lanza, no se puede leer.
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
  // El esquema que valida sale de las reglas. Leído otra vez, tiene que dar las mismas: si una
  // versión de Zod arma un nodo distinto desde su definición, falla aquí y no valida distinto en
  // silencio.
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
    // La pregunta es si la clave puede faltar en lo que recibe el componente, no qué nodo va
    // afuera: `.optional().nullable()` o una unión con una rama optativa también la dejan faltar.
    if (option instanceof z.ZodType && option._zod.optout === "optional") {
      out.push(problem([...at, "options", key], "option_without_default"));
    }
  }
  // Cada valor por defecto, en cualquier nivel, pasa su propio esquema: el componente lo recibe tal
  // cual, sin validar (Zod no valida un valor por defecto).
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
  // Etiquetas: una por opción y una por cada valor de una lista cerrada, ni una de más.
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
  // Las imágenes nombran opciones que existen, una vez cada una (ADR 0212).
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
  const valueLabels = isRecord(version.valueLabels) ? version.valueLabels : {};
  const values = optionValues(frozen);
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
  // Áreas que salen de una opción: una lista de objetos con ese texto obligatorio.
  const areas = version.areas;
  if (isRecord(areas) && areas.kind === "option" && typeof areas.option === "string") {
    if (!areaOptionFits(frozen, areas.option, String(areas.key))) {
      out.push(problem([...at, "areas", "option"], "bad_area_option"));
    }
  }
  return { problems: out, rules };
}

/**
 * Las áreas salen de una lista de objetos, y la clave es un texto obligatorio con el patrón de los
 * nombres: es lo que `layout.parent.area` puede nombrar. Sin el patrón, una pestaña «Mi pestaña»
 * pasaría y nunca podría tener hijos.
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

// ── Revisión de una definición ─────────────────────────────────────────────────────────

const VERSION_KEY = /^[1-9]\d*$/;

/** Revisa los topes de los mapas de una versión antes del esquema: Zod no los puede decir. */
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

/** Lo que una versión válida en forma todavía puede tener mal: mínimos sobre máximos. */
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
 * Revisa una definición contra el contrato, sin ejecutar la carga del componente ni las
 * conversiones. Lee el esquema de opciones una vez: si el autor escribió un valor por defecto como
 * función, o una opción con un getter, eso corre aquí. Devuelve los problemas con su ruta dentro de
 * la definición. La lista no tiene tope: la definición la escribe quien hace el widget, no llega de
 * afuera.
 */
export function checkWidgetDefinition(definition: unknown): DefinitionProblem[] {
  return reviewWidgetDefinition(definition).problems;
}

/** Una versión revisada: su declaración como salió de la revisión, y las reglas de sus opciones. */
export interface ReviewedVersion {
  readonly declaration: Omit<WidgetVersion, "options">;
  readonly optionRules: unknown;
}

/** Lo que deja revisar una definición: sus problemas y, si no tiene, lo revisado en datos propios. */
export interface WidgetReview {
  readonly problems: DefinitionProblem[];
  readonly reviewed: {
    readonly manifest: WidgetManifest;
    readonly versions: ReadonlyMap<number, ReviewedVersion>;
  } | null;
}

/**
 * Revisa una definición como `checkWidgetDefinition`, y devuelve también lo revisado: el
 * manifiesto y cada versión como salieron de sus esquemas, y las reglas de cada esquema de
 * opciones, leídas una vez. El registro guarda eso y no vuelve a leer la definición: lo que se
 * revisó es lo que valida.
 */
export function reviewWidgetDefinition(definition: unknown): WidgetReview {
  const seen: Seen = { manifest: null, versions: new Map() };
  const problems = reviewInto(definition, seen);
  const { manifest, versions } = seen;
  return { problems, reviewed: problems.length === 0 && manifest ? { manifest, versions } : null };
}

/** Lo que la revisión va dejando, como salió de cada esquema. */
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

/** Las áreas de un contenedor para estas opciones (ya validadas), o null si no es contenedor. */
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
 * Lo que un tipo declara, en datos llanos: el manifiesto y su versión actual, con el esquema de
 * opciones como JSON Schema (con sus valores por defecto). Lo leen la API, el panel de
 * propiedades de F3 y el agente de F5.
 */
export function describeWidget(definition: WidgetDefinition) {
  const version = definition.versions[definition.manifest.version];
  if (!version) throw new Error(`${definition.manifest.type}: no current version`);
  const { options, ...rest } = version;
  // Del esquema armado desde sus reglas: no corre nada del autor.
  return {
    manifest: definition.manifest,
    ...rest,
    options: freezeOptions(copyOptionSchema(options)),
  };
}

// ── Espacio de nombres ─────────────────────────────────────────────────────────────────

/** De dónde viene un tipo: del catálogo, o de afuera (un tercero o la instalación). */
export const WIDGET_ORIGINS = ["catalog", "external"] as const;
export type WidgetOrigin = (typeof WIDGET_ORIGINS)[number];

/**
 * El nombre de un tipo de afuera: `x-<autor>-<tipo>`, dentro del patrón del documento. Lo que no
 * empieza con `x-` es del catálogo, también lo que el catálogo sume más adelante: un tipo de afuera
 * nunca choca con uno futuro del catálogo, y una página guardada con uno nunca se lee con el otro.
 */
export const WIDGET_EXTERNAL_TYPE_PATTERN = /^x-[a-z][a-z0-9]{0,15}-[a-z0-9][a-z0-9-]*$/;

/** El espacio de un nombre de tipo, sacado del nombre solo. */
export function widgetTypeOrigin(type: string): WidgetOrigin {
  return type.startsWith("x-") ? "external" : "catalog";
}

/** Si es uno de los espacios (`WIDGET_ORIGINS`), aunque llegue de un JSON. */
export function isWidgetOrigin(value: unknown): value is WidgetOrigin {
  return WIDGET_ORIGINS.some((origin) => origin === value);
}

/**
 * Si el nombre del tipo es de su espacio. Lo revisan el registro y la suite. Un espacio que no es
 * de la lista no tiene ningún nombre: nada entra como del catálogo por descarte (menor 3).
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

// ── Copia propia de una definición ─────────────────────────────────────────────────────

/** Lo que guarda el registro de un tipo: la definición que entrega y lo que valida, aparte. */
export interface WidgetCopy<Component> {
  /**
   * La definición, toda congelada. Cada lectura de `options` arma un esquema nuevo desde las reglas
   * congeladas: quien lo cambie no cambia lo que se valida ni lo que lee el siguiente.
   */
  readonly definition: WidgetDefinition<Component>;
  /** El esquema de opciones de cada versión, armado una vez desde sus reglas. No sale del registro. */
  readonly validators: ReadonlyMap<number, z.ZodType>;
}

/**
 * Una copia propia de una definición ya revisada (`reviewWidgetDefinition`), hecha con lo revisado y
 * no con la definición otra vez: el manifiesto y las declaraciones como salieron de sus esquemas,
 * congelados, y cada esquema de opciones armado desde sus reglas congeladas. La carga y las
 * conversiones son código: se guardan las mismas funciones, en una lista que no cambia.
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
    const data = deepFreeze(structuredClone(declaration));
    versions[n] = Object.freeze({
      ...data,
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
