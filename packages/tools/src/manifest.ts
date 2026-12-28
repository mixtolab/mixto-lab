/**
 * El contrato de herramienta (ADR 0258). Una herramienta es una acción que un agente puede pedir:
 * la usan igual el agente de afuera que se conecta por la puerta, el analista y el constructor. Se
 * declara como un conector o un widget: con un manifiesto, en un registro. Nadie que atiende a un
 * agente conoce una herramienta por su nombre.
 *
 * Una definición tiene cuatro partes:
 * - `manifest`: datos llanos. Qué hace, qué permisos pide, qué clase de efecto tiene y sus topes.
 * - `input` y `output`: esquemas Zod cerrados. De ellos sale el esquema que lee el agente.
 * - `screen`, si la hay: lo que ve la persona de ese paso. Nunca viaja al modelo.
 * - `run`: la acción. Es una capa delgada sobre un servicio que la app ya tiene.
 *
 * Lo que una herramienta no puede declarar es parte del contrato: no hay clase de efecto para
 * publicar, borrar ni cambiar conexiones o permisos, y no puede pedir un permiso de administración.
 */
import {
  type Actor,
  type DocumentProblem,
  jsonPointer,
  type Permission,
  problemsFromZod,
} from "@mixto/core";
import { z } from "zod";

/** Versión de este contrato. Una herramienta dice para cuál fue escrita. */
export const TOOL_CONTRACT_VERSION = 1;

/**
 * El nombre con que la llama el agente. Más estrecho que lo que admite el protocolo (hasta 128,
 * con mayúsculas, guiones y puntos) para que valga también en los proveedores de modelos que solo
 * aceptan 64 caracteres sin puntos.
 */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const TOOL_NAME_MAX = 48;

/**
 * Las tres clases de efecto. No existe una cuarta: nada de lo que un agente pide publica, borra ni
 * cambia algo fuera de un borrador.
 */
export const TOOL_EFFECTS = ["read_structure", "read_data", "write_draft"] as const;
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

/**
 * Los ámbitos que una persona le entrega a un agente. Cada uno incluye al anterior: quien escribe
 * borradores necesita leer con qué los arma.
 */
export const TOOL_SCOPES = ["structure", "data", "drafts"] as const;
export type ToolScope = (typeof TOOL_SCOPES)[number];

const SCOPE_EFFECTS: Readonly<Record<ToolScope, readonly ToolEffect[]>> = Object.freeze({
  structure: ["read_structure"],
  data: ["read_structure", "read_data"],
  drafts: ["read_structure", "read_data", "write_draft"],
});

/** Si ese ámbito alcanza para una herramienta de esa clase. Lo que no se reconoce, no. */
export function scopeAllows(scope: ToolScope, effect: ToolEffect): boolean {
  return Object.hasOwn(SCOPE_EFFECTS, scope) && SCOPE_EFFECTS[scope].includes(effect);
}

/** El permiso que pide toda llamada, además de los de su herramienta. */
export const TOOL_BASE_PERMISSION = "agent.use" satisfies Permission;

/**
 * Los permisos que una herramienta puede pedir. Es una lista cerrada, y los de administración
 * (conexiones, miembros, roles, acceso a datos, ajustes del espacio) quedan fuera a propósito: son
 * acciones de una persona. Sumar uno se decide aquí, con su revisión.
 */
export const TOOL_PERMISSIONS = [
  "agent.use",
  "page.view",
  "page.edit",
  "query.edit",
  "appearance.edit",
] as const satisfies readonly Permission[];
export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];

/** Los que dejan escribir: una herramienta que escribe borradores pide al menos uno. */
const WRITE_PERMISSIONS: readonly ToolPermission[] = ["page.edit", "query.edit", "appearance.edit"];

/** Techos del contrato. Cada herramienta declara los suyos, y ninguno puede pasarlos. */
export const TOOL_MAX_TIMEOUT_MS = 120_000;
export const TOOL_MAX_PER_MINUTE = 600;
/** Cabe un documento de página entero (`PAGE_MAX_BYTES`) y algo más. */
export const TOOL_MAX_INPUT_BYTES = 1_200_000;
export const TOOL_MAX_REPLY_BYTES = 1_200_000;
/** Bajo esto no cabe ni la envoltura de una respuesta con su aviso de corte. */
export const TOOL_MIN_REPLY_BYTES = 1_000;
/** Filas de datos por llamada: el valor que fija el plan de F2b (pregunta 2). */
export const TOOL_MAX_ROWS = 200;
/** Elementos de una lista que no son filas (nombres, columnas, páginas). */
export const TOOL_MAX_ITEMS = 1_000;

/** La marca de un valor que el esquema no describe (`openValue`). */
const OPEN_VALUE_KEY = "x-open-value";
/** La marca de un valor que pone el esquema (`FILLING_TYPES`). Solo vive durante la revisión. */
const FILLED_VALUE_KEY = "x-filled-value";

/**
 * Un valor JSON que el esquema no describe, a propósito: por ejemplo un documento de página, que
 * tiene su propia revisión. Sin esta marca, un esquema que acepta cualquier cosa no pasa.
 */
export const openValue = (description: string) =>
  z.unknown().meta({ [OPEN_VALUE_KEY]: true, description });

/** Un texto que lee una persona, en cada idioma de la app. */
export interface ToolText {
  readonly es: string;
  readonly en: string;
}

export interface ToolLimits {
  /** Cuánto puede tardar la llamada entera. Lo corta quien la ejecuta. */
  readonly timeoutMs: number;
  /** Llamadas por minuto y por autorización. */
  readonly perMinute: number;
  readonly maxInputBytes: number;
  /** Tope de la respuesta que viaja al modelo, en bytes de su JSON. */
  readonly maxReplyBytes: number;
  /** Tope de elementos de `list`. Nulo si no la hay, y solo entonces. */
  readonly maxItems: number | null;
}

/**
 * La lista de la salida que se puede acortar para que la respuesta quepa. Con ella, quien ejecuta
 * corta y avisa; sin ella, una respuesta que no cabe es un error. Nunca se corta en silencio.
 */
export interface ToolList {
  /** El campo de primer nivel de `output` que la lleva. */
  readonly field: string;
  /** `rows`: filas de datos, y se anota cuántas salieron. `items`: cualquier otra cosa. */
  readonly holds: "rows" | "items";
  /** Cómo pedir lo que faltó. Lo lee el agente junto al aviso de corte. */
  readonly more: string;
}

export interface ToolManifest {
  readonly contract: number;
  readonly name: string;
  /** Cómo se llama ante una persona: la actividad, la aprobación, el panel. */
  readonly title: ToolText;
  /**
   * Qué hace y cuándo usarla, para el agente. En inglés, como los mensajes de error de la API: un
   * agente la entiende en cualquier idioma de conversación, y así hay un solo texto que probar.
   */
  readonly description: string;
  readonly effect: ToolEffect;
  /** Todos hacen falta. Se comprueban con `can` y la identidad de la persona, en cada llamada. */
  readonly permissions: readonly ToolPermission[];
  readonly limits: ToolLimits;
  readonly list: ToolList | null;
}

/** De qué salieron los datos de una respuesta. Se anota el identificador, nunca un valor. */
export const TOOL_SOURCE_KINDS = ["dataset", "data_model", "page"] as const;
export interface ToolSource {
  readonly kind: (typeof TOOL_SOURCE_KINDS)[number];
  readonly id: string;
}
/** Fuentes distintas por llamada. */
export const TOOL_MAX_SOURCES = 200;

/** Lo que se exige de `sources` antes de anotarlo: un identificador no lleva espacios ni tildes. */
export const toolSourcesSchema = z
  .array(
    z.object({
      kind: z.enum(TOOL_SOURCE_KINDS),
      id: z
        .string()
        .max(100)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/),
    }),
  )
  .max(TOOL_MAX_SOURCES) satisfies z.ZodType<readonly ToolSource[]>;

/** Lo que devuelve `run`. */
export interface ToolResult<Output> {
  readonly output: Output;
  /**
   * Cuántos elementos hay en total, aunque la lista traiga menos. `null`: hay más y no se sabe
   * cuántos. Obligatorio si la herramienta declara `list`: así un corte propio también se avisa.
   */
  readonly total?: number | null;
  /**
   * Filas de datos que van en la respuesta. Obligatorio en una herramienta que lee datos y no
   * declara una lista de filas (un perfil, una vista previa): cero si no lleva ninguna, y nunca
   * más que `TOOL_MAX_ROWS`.
   */
  readonly rows?: number;
  /** Obligatorio en una herramienta que lee datos. */
  readonly sources?: readonly ToolSource[];
  /** Lo que se dibuja en la app, si la definición declara `screen`. */
  readonly screen?: unknown;
}

/** Lo que recibe `run` además de la entrada. */
export interface ToolContext<Services> {
  /** La persona por la que se actúa. No existe otra identidad: todo se pregunta con ella. */
  readonly actor: Actor;
  /** Lo que la app le presta: la base, el motor de consultas. */
  readonly services: Services;
  /** Se corta al vencer el plazo o si quien pidió se fue. Va a toda espera. */
  readonly signal: AbortSignal;
  /** Cuántos elementos de `list` van a caber como máximo. Pedir más es trabajo perdido. */
  readonly maxItems: number | null;
  readonly callId: string;
}

/** Cómo se dibuja un paso en la app. */
export const TOOL_SCREEN_KINDS = ["text", "table", "chart", "query", "page"] as const;
export type ToolScreenKind = (typeof TOOL_SCREEN_KINDS)[number];

export interface ToolScreen {
  readonly kind: ToolScreenKind;
  readonly schema: z.ZodType;
}

export interface ToolDefinition<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
  Services = unknown,
> {
  readonly manifest: ToolManifest;
  readonly input: Input;
  readonly output: Output;
  readonly screen?: ToolScreen;
  /** Un rechazo con sentido para el agente se lanza con `toolError` o como `AppError`. */
  run(input: z.output<Input>, context: ToolContext<Services>): Promise<ToolResult<z.input<Output>>>;
}

/** Declara una herramienta con sus tipos enlazados: la entrada de `run` sale de `input`. */
export function defineTool<Services>() {
  return <Input extends z.ZodType, Output extends z.ZodType>(
    definition: ToolDefinition<Input, Output, Services>,
  ): ToolDefinition<Input, Output, Services> => definition;
}

// ── Revisión de una definición ─────────────────────────────────────────────────────────

const textSchema = z.strictObject({
  es: z.string().trim().min(1).max(80),
  en: z.string().trim().min(1).max(80),
});

export const toolManifestSchema = z.strictObject({
  contract: z.literal(TOOL_CONTRACT_VERSION),
  name: z.string().max(TOOL_NAME_MAX).regex(TOOL_NAME_PATTERN),
  title: textSchema,
  description: z.string().trim().min(40).max(1_000),
  effect: z.enum(TOOL_EFFECTS),
  permissions: z.array(z.enum(TOOL_PERMISSIONS)).min(1),
  limits: z.strictObject({
    timeoutMs: z.int().min(1).max(TOOL_MAX_TIMEOUT_MS),
    perMinute: z.int().min(1).max(TOOL_MAX_PER_MINUTE),
    maxInputBytes: z.int().min(2).max(TOOL_MAX_INPUT_BYTES),
    maxReplyBytes: z.int().min(TOOL_MIN_REPLY_BYTES).max(TOOL_MAX_REPLY_BYTES),
    maxItems: z.int().min(1).max(TOOL_MAX_ITEMS).nullable(),
  }),
  list: z
    .strictObject({
      field: z.string().min(1),
      holds: z.enum(["rows", "items"]),
      more: z.string().trim().min(10).max(300),
    })
    .nullable(),
}) satisfies z.ZodType<ToolManifest>;

export const TOOL_DEFINITION_REASONS = [
  /** `run` no es una función. */
  "not_a_function",
  /** `input`, `output` o `screen.schema` no es un esquema Zod. */
  "not_a_schema",
  /** El esquema no se puede escribir como JSON Schema: el agente no podría leerlo. */
  "cannot_publish",
  /** La entrada o la salida no es un objeto en su primer nivel. */
  "not_an_object_schema",
  /**
   * Un objeto que deja pasar claves que no declara, o un diccionario que se puede contener a sí
   * mismo. La ruta dice cuál.
   */
  "open_object",
  /** Un valor que acepta cualquier cosa sin estar marcado con `openValue`. */
  "open_value",
  /** En lo que se entrega, un valor que puso el esquema porque `run` no lo devolvió bien. */
  "filled_value",
  /** Un campo de la entrada sin descripción: el agente tendría que adivinar qué poner. */
  "missing_description",
  /** Un permiso repetido. */
  "duplicate_permission",
  /** Escribe borradores y no pide ningún permiso de edición. */
  "write_without_edit_permission",
  /** La lista que se acorta no es un arreglo obligatorio de primer nivel de la salida. */
  "unknown_list",
  /** La lista exige un mínimo de elementos: al acortarla dejaría de cumplir su esquema. */
  "list_has_minimum",
  /** Hay lista sin `maxItems`, o `maxItems` sin lista. */
  "list_limit_mismatch",
  /** Una lista de filas en una herramienta que no lee datos. */
  "rows_without_read_data",
  /** Más filas por llamada que `TOOL_MAX_ROWS`. */
  "too_many_rows",
] as const;
export type ToolDefinitionReason = (typeof TOOL_DEFINITION_REASONS)[number];
export type ToolDefinitionProblem = DocumentProblem<string>;

type JsonSchema = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const problem = (
  path: readonly PropertyKey[],
  reason: ToolDefinitionReason,
  params: ToolDefinitionProblem["params"] = {},
): ToolDefinitionProblem => ({ path: jsonPointer(path), reason, params });

const isSchema = (value: unknown): value is z.ZodType => value instanceof z.ZodType;

/** Lo que acota un valor. Un nodo sin ninguna de estas claves acepta cualquier cosa. */
const NARROWING_KEYS = ["type", "enum", "const", "$ref", "anyOf", "oneOf", "allOf", "not"];
const acceptsAnything = (node: JsonSchema): boolean =>
  !NARROWING_KEYS.some((key) => Object.hasOwn(node, key));

/** Si el nodo es un valor marcado con `openValue`, solo o como una de sus alternativas. */
export function isOpenValue(node: unknown): boolean {
  if (!isRecord(node)) return false;
  if (node[OPEN_VALUE_KEY] === true) return true;
  return Array.isArray(node.anyOf) && node.anyOf.some(isOpenValue);
}

/** Los esquemas que hay dentro de uno, con lo que cada uno suma a la ruta. */
function innerSchemas(node: JsonSchema): (readonly [readonly PropertyKey[], unknown])[] {
  const out: (readonly [readonly PropertyKey[], unknown])[] = [];
  if (isRecord(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) out.push([[key], child]);
  }
  if (node.type === "object" && node.additionalProperties !== undefined) {
    out.push([["*"], node.additionalProperties]);
  }
  if (node.items !== undefined) out.push([["*"], node.items]);
  if (Array.isArray(node.prefixItems)) {
    node.prefixItems.forEach((child, i) => {
      out.push([[i], child]);
    });
  }
  for (const branches of [node.anyOf, node.oneOf, node.allOf]) {
    if (Array.isArray(branches)) for (const branch of branches) out.push([[], branch]);
  }
  if (isRecord(node.$defs)) {
    for (const [name, child] of Object.entries(node.$defs)) out.push([["$defs", name], child]);
  }
  return out;
}

/** El nodo al que apunta un `$ref` de los que escribe Zod: la raíz o una definición. */
function followRef(root: JsonSchema, ref: string): unknown {
  if (ref === "#") return root;
  const name = ref.replace("#/$defs/", "");
  return isRecord(root.$defs) && Object.hasOwn(root.$defs, name) ? root.$defs[name] : undefined;
}

/**
 * Si los valores de un diccionario pueden ser el mismo diccionario, sin pasar por un campo con
 * nombre. Es lo que hace `z.json()`: cada parte está descrita y el conjunto acepta cualquier cosa.
 */
function holdsItself(root: JsonSchema, dictionary: JsonSchema): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = [dictionary.additionalProperties];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === dictionary) return true;
    if (!isRecord(node) || seen.has(node)) continue;
    seen.add(node);
    if (typeof node.$ref === "string") pending.push(followRef(root, node.$ref));
    pending.push(node.items);
    if (node.type === "object") pending.push(node.additionalProperties);
    for (const branches of [node.prefixItems, node.anyOf, node.oneOf, node.allOf]) {
      if (Array.isArray(branches)) pending.push(...branches);
    }
  }
  return false;
}

/** Recorre un JSON Schema y anota cada lugar donde deja pasar algo que no declara. */
function openPlaces(
  root: JsonSchema,
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  // `false` no acepta nada, y `true` lo acepta todo.
  if (node === false) return;
  if (!isRecord(node)) {
    out.push(problem(at, "open_value"));
    return;
  }
  if (node[OPEN_VALUE_KEY] === true) return;
  if (acceptsAnything(node)) {
    out.push(problem(at, "open_value"));
    return;
  }
  if (node.type === "object") {
    const rest = node.additionalProperties;
    const open = isRecord(rest)
      ? rest[OPEN_VALUE_KEY] !== true && (acceptsAnything(rest) || holdsItself(root, node))
      : rest !== false;
    if (open) {
      out.push(problem(at, "open_object"));
      for (const [step, child] of innerSchemas({ ...node, additionalProperties: false })) {
        openPlaces(root, child, [...at, ...step], out);
      }
      return;
    }
  }
  if (node.type === "array" && node.items === undefined && node.prefixItems === undefined) {
    out.push(problem([...at, "*"], "open_value"));
  }
  for (const [step, child] of innerSchemas(node)) {
    openPlaces(root, child, [...at, ...step], out);
  }
}

/** Los lugares de lo que se entrega donde el esquema pone un valor suyo. */
function filledPlaces(
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  if (!isRecord(node)) return;
  if (node[FILLED_VALUE_KEY] === true) out.push(problem(at, "filled_value"));
  for (const [step, child] of innerSchemas(node)) filledPlaces(child, [...at, ...step], out);
}

/** La descripción puede estar en el nodo o, si admite nulo, en una de sus alternativas. */
function isDescribed(node: unknown): boolean {
  if (!isRecord(node)) return false;
  if (typeof node.description === "string" && node.description.trim() !== "") return true;
  return Array.isArray(node.anyOf) && node.anyOf.some(isDescribed);
}

/** Anota cada campo sin descripción, a cualquier profundidad. */
function undescribedFields(
  node: unknown,
  at: readonly PropertyKey[],
  out: ToolDefinitionProblem[],
): void {
  if (!isRecord(node)) return;
  if (isRecord(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) {
      if (!isDescribed(child)) out.push(problem([...at, key], "missing_description"));
    }
  }
  for (const [step, child] of innerSchemas(node)) {
    undescribedFields(child, [...at, ...step], out);
  }
}

/**
 * Los dos lados de un esquema: lo que acepta y lo que entrega. Casi siempre son el mismo, y dejan
 * de serlo con un valor que se convierte (`z.codec`, `.pipe`).
 */
type SchemaSide = "input" | "output";

/**
 * Los que ponen un valor propio si falta el de `run`, o si el suyo no sirve. En lo que se entrega no
 * caben: una herramienta que olvida un campo respondería como si lo hubiera leído, y Zod no
 * comprueba lo que ponen `.default` y `.catch`, así que saldría algo que el esquema no describe.
 */
const FILLING_TYPES: ReadonlySet<string> = new Set(["default", "prefault", "catch"]);

/**
 * El esquema sin ninguna anotación de quien lo escribió, salvo la marca de `openValue`. Lo que se
 * revisa es lo que Zod acepta: `.meta()` puede poner en el JSON Schema cualquier clave, también un
 * `type` que Zod no comprueba. La marca se lee del registro de Zod, que es uno por proceso.
 */
const bareJsonSchema = (value: z.ZodType, io: SchemaSide): JsonSchema =>
  z.toJSONSchema(value, {
    io,
    metadata: z.registry<Record<string, unknown>>(),
    override: ({ zodSchema, jsonSchema }) => {
      const { type } = zodSchema._zod.def;
      if (FILLING_TYPES.has(type)) jsonSchema[FILLED_VALUE_KEY] = true;
      // Se publicaría como lo que promete, y una respuesta no lleva promesas.
      if (type === "promise") throw new Error("A promise has no JSON Schema");
      if (z.globalRegistry.get(zodSchema)?.[OPEN_VALUE_KEY] === true) {
        jsonSchema[OPEN_VALUE_KEY] = true;
      }
    },
  });

/** El JSON Schema que lee un agente. La marca de `openValue` es nuestra y no sale. */
export const publishedSchema = (value: z.ZodType, io: SchemaSide): JsonSchema =>
  z.toJSONSchema(value, {
    io,
    override: ({ jsonSchema }) => {
      delete jsonSchema[OPEN_VALUE_KEY];
    },
  });

interface SchemaReading {
  /** El JSON Schema del lado que viaja. Nulo si el esquema no sirve. */
  readonly json: JsonSchema | null;
  readonly problems: ToolDefinitionProblem[];
}

/**
 * Lee un esquema y anota por qué no sirve. `travels` es el lado que viaja: de la entrada, lo que
 * manda el agente; de la salida y de la pantalla, lo que se entrega.
 *
 * De lo que se entrega se revisan los dos lados, porque cada uno muestra algo que el otro no: el de
 * entrada, un objeto que suelta en silencio lo que no declara; el de salida, un valor que entra
 * descrito y sale convertido en cualquier cosa.
 */
function readSchema(
  value: unknown,
  at: readonly PropertyKey[],
  options: { travels: SchemaSide; describe: boolean; object: boolean },
): SchemaReading {
  if (!isSchema(value)) return { json: null, problems: [problem(at, "not_a_schema")] };
  let accepts: JsonSchema;
  let delivers: JsonSchema;
  let described: JsonSchema;
  try {
    accepts = bareJsonSchema(value, "input");
    delivers = bareJsonSchema(value, "output");
    described = publishedSchema(value, "input");
    publishedSchema(value, "output");
  } catch {
    return { json: null, problems: [problem(at, "cannot_publish")] };
  }
  const json = options.travels === "input" ? accepts : delivers;
  const sides = options.travels === "input" ? [accepts] : [accepts, delivers];
  if (options.object && sides.some((side) => side.type !== "object")) {
    return { json: null, problems: [problem(at, "not_an_object_schema")] };
  }
  const problems: ToolDefinitionProblem[] = [];
  for (const side of sides) {
    const found: ToolDefinitionProblem[] = [];
    openPlaces(side, side, at, found);
    if (options.travels === "output") filledPlaces(side, at, found);
    // Lo que está mal por los dos lados se dice una vez.
    const known = new Set(problems.map((p) => `${p.reason} ${p.path}`));
    problems.push(...found.filter((p) => !known.has(`${p.reason} ${p.path}`)));
  }
  if (options.describe) undescribedFields(described, at, problems);
  return { json, problems };
}

function listProblems(manifest: ToolManifest, output: JsonSchema | null): ToolDefinitionProblem[] {
  const { list, limits, effect } = manifest;
  const out: ToolDefinitionProblem[] = [];
  if ((list === null) !== (limits.maxItems === null)) {
    out.push(problem(["manifest", "limits", "maxItems"], "list_limit_mismatch"));
  }
  if (!list) return out;
  if (list.holds === "rows") {
    if (effect !== "read_data") {
      out.push(problem(["manifest", "list", "holds"], "rows_without_read_data"));
    }
    if ((limits.maxItems ?? 0) > TOOL_MAX_ROWS) {
      const params = { maximum: TOOL_MAX_ROWS };
      out.push(problem(["manifest", "limits", "maxItems"], "too_many_rows", params));
    }
  }
  if (output) {
    const properties = isRecord(output.properties) ? output.properties : {};
    const node = Object.hasOwn(properties, list.field) ? properties[list.field] : undefined;
    const required = Array.isArray(output.required) && output.required.includes(list.field);
    if (!isRecord(node) || node.type !== "array" || !required) {
      out.push(problem(["manifest", "list", "field"], "unknown_list"));
    } else if (typeof node.minItems === "number" && node.minItems > 0) {
      out.push(problem(["output", list.field], "list_has_minimum"));
    }
  }
  return out;
}

export interface ToolReview {
  readonly problems: ToolDefinitionProblem[];
  /** El manifiesto como salió de la revisión: una copia propia. Nulo si no vale. */
  readonly manifest: ToolManifest | null;
}

/** Revisa una definición contra el contrato, sin ejecutar `run`. */
export function reviewToolDefinition(definition: unknown): ToolReview {
  if (!isRecord(definition)) {
    return { problems: [{ path: "", reason: "not_an_object", params: {} }], manifest: null };
  }
  const problems: ToolDefinitionProblem[] = [];
  const parsed = toolManifestSchema.safeParse(definition.manifest);
  if (!parsed.success) {
    problems.push(...problemsFromZod(parsed.error.issues, definition, ["manifest"]));
  }
  if (typeof definition.run !== "function") problems.push(problem(["run"], "not_a_function"));
  const input = readSchema(definition.input, ["input"], {
    travels: "input",
    describe: true,
    object: true,
  });
  const output = readSchema(definition.output, ["output"], {
    travels: "output",
    describe: false,
    object: true,
  });
  problems.push(...input.problems, ...output.problems);
  if (definition.screen !== undefined) {
    const screen = isRecord(definition.screen) ? definition.screen : {};
    if (!TOOL_SCREEN_KINDS.some((kind) => kind === screen.kind)) {
      const params = { allowed: [...TOOL_SCREEN_KINDS] };
      problems.push({ path: "/screen/kind", reason: "not_allowed", params });
    }
    const at = ["screen", "schema"];
    const options = { travels: "output", describe: false, object: false } as const;
    problems.push(...readSchema(screen.schema, at, options).problems);
  }
  if (!parsed.success) return { problems, manifest: null };

  const manifest: ToolManifest = parsed.data;
  manifest.permissions.forEach((permission, i) => {
    if (manifest.permissions.indexOf(permission) !== i) {
      problems.push(problem(["manifest", "permissions", i], "duplicate_permission"));
    }
  });
  if (
    manifest.effect === "write_draft" &&
    !manifest.permissions.some((permission) => WRITE_PERMISSIONS.includes(permission))
  ) {
    problems.push(problem(["manifest", "permissions"], "write_without_edit_permission"));
  }
  problems.push(...listProblems(manifest, output.json));
  return { problems, manifest: problems.length === 0 ? manifest : null };
}

/** Los problemas de una definición. Sin ninguno, se puede registrar. */
export function checkToolDefinition(definition: unknown): ToolDefinitionProblem[] {
  return reviewToolDefinition(definition).problems;
}
