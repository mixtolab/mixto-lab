/**
 * Los cambios de una página (ADR 0257).
 *
 * Un cambio es una lista de operaciones que entra completa o no entra. Se aplican en orden sobre
 * una copia, y al final la página entera pasa por `validatePage`, la misma revisión de guardar: no
 * hay una segunda revisión escrita para las operaciones. Los pasos intermedios pueden no ser una
 * página válida (intercambiar dos widgets pasa por un momento en que se cruzan).
 *
 * Cada cambio aceptado devuelve su inversa, que es otro cambio: aplicada sobre la página que dejó,
 * devuelve la original. Todo se nombra por su identidad (el `id` de un widget, el nombre de una
 * variable o de un dataset) y nada se inventa al aplicar, así que el mismo cambio sobre la misma
 * página da siempre lo mismo.
 *
 * Aquí no hay registro de widgets, base ni permisos: `core` no importa a nadie. Lo que
 * `validatePage` no ve (un tipo que no está instalado, una columna que no existe) lo sigue
 * revisando quien guarda (ADR 0159).
 */
import { z } from "zod";
import { SCHEMA_VERSION_KEY } from "./documents";
import {
  jsonPointer,
  jsonTypeName,
  MAX_DOCUMENT_PROBLEMS,
  type ProblemParam,
  problemsFromZod,
} from "./documents-problems";
import {
  PAGE_MAX_BYTES,
  PAGE_MAX_LEVELS,
  PAGE_MAX_WIDGETS,
  PAGE_NAME_PATTERN,
  type Page,
  type PageProblem,
  type PageProblemReason,
  pageDocument,
  validatePage,
} from "./page-document";

// ── Topes ──────────────────────────────────────────────────────────────────────────────

/** Lo más que pesa un cambio como JSON, y también su inversa: cuatro veces una página. */
export const PAGE_CHANGE_MAX_BYTES = 4 * PAGE_MAX_BYTES;
/** Largo máximo de una ruta. Además no pasa de `PAGE_MAX_LEVELS` tramos: una página no anida más. */
export const PAGE_OPERATION_PATH_MAX = 4000;
/**
 * Widgets que puede haber en un paso intermedio de un cambio: el doble de los de una página, para
 * poder reemplazarlos todos agregando primero y quitando después. Sin este tope, el costo de un
 * cambio crecería con el cuadrado de sus operaciones.
 */
export const PAGE_CHANGE_MAX_WIDGETS = 2 * PAGE_MAX_WIDGETS;
/**
 * Niveles que se leen de un cambio. Una página no pasa de `PAGE_MAX_LEVELS`, y el cambio envuelve
 * cada valor en tres más (el cambio, la lista y la operación): lo que anida más que esto no puede
 * terminar en una página válida.
 */
const CHANGE_MAX_DEPTH = PAGE_MAX_LEVELS + 8;
/** Con más operaciones que estas, `diffPages` reemplaza el widget entero. */
export const PAGE_DIFF_WIDGET_MAX_OPERATIONS = 20;

// ── Las operaciones ────────────────────────────────────────────────────────────────────

/**
 * Los mapas con nombre de la raíz del documento. Cada uno tiene sus tres operaciones (`add`, `set`
 * y `remove`), y un mapa nuevo recibe las suyas con la misma regla.
 */
export const PAGE_NAMED_MAPS = {
  dataset: "datasets",
  model: "models",
  variable: "variables",
} as const;
/**
 * La cabecera: lo único que tocan `page.set` y `page.unset`. Es una lista cerrada. Una clave nueva
 * en la raíz del documento no se puede cambiar hasta que se decida aquí con qué operación, y una
 * prueba compara estas listas con el esquema vigente.
 */
export const PAGE_HEADER_KEYS = ["title", "description", "icon", "settings"] as const;
export type PageNamedKind = keyof typeof PAGE_NAMED_MAPS;
const NAMED_KINDS = ["dataset", "model", "variable"] as const satisfies readonly PageNamedKind[];
type NamedVerb = "add" | "set" | "remove";

export const PAGE_OPERATION_KINDS = [
  "page.set",
  "page.unset",
  "dataset.add",
  "dataset.set",
  "dataset.remove",
  "model.add",
  "model.set",
  "model.remove",
  "variable.add",
  "variable.set",
  "variable.remove",
  "widget.add",
  "widget.remove",
  "widget.reorder",
  "widget.set",
  "widget.unset",
] as const;
export type PageOperationKind = (typeof PAGE_OPERATION_KINDS)[number];

/** Una entrada con nombre de la raíz: una operación por cada mapa de `PAGE_NAMED_MAPS`. */
type NamedAdd<K extends PageNamedKind> = K extends PageNamedKind
  ? { readonly op: `${K}.add`; readonly name: string; readonly value: unknown }
  : never;
type NamedSet<K extends PageNamedKind> = K extends PageNamedKind
  ? { readonly op: `${K}.set`; readonly name: string; readonly value: unknown }
  : never;
type NamedRemove<K extends PageNamedKind> = K extends PageNamedKind
  ? { readonly op: `${K}.remove`; readonly name: string }
  : never;

export type PageOperation =
  /** Pone un valor de la cabecera: lo crea o lo reemplaza. */
  | { readonly op: "page.set"; readonly path: string; readonly value: unknown }
  /** Saca un valor de la cabecera, que tiene que existir. */
  | { readonly op: "page.unset"; readonly path: string }
  /** Agrega una entrada con un nombre que no existe. */
  | NamedAdd<PageNamedKind>
  /** Cambia entera una entrada que existe. */
  | NamedSet<PageNamedKind>
  /** Quita una entrada que existe. */
  | NamedRemove<PageNamedKind>
  /** Agrega un widget entero antes de `before`, o al final si es `null`. */
  | {
      readonly op: "widget.add";
      readonly widget: Readonly<Record<string, unknown>>;
      readonly before: string | null;
    }
  | { readonly op: "widget.remove"; readonly id: string }
  /** Cambia el lugar de un widget en la lista. */
  | { readonly op: "widget.reorder"; readonly id: string; readonly before: string | null }
  /** Pone un valor en una parte de un widget: lo crea o lo reemplaza. */
  | {
      readonly op: "widget.set";
      readonly id: string;
      readonly path: string;
      readonly value: unknown;
    }
  /** Saca una parte opcional de un widget, que tiene que existir. */
  | { readonly op: "widget.unset"; readonly id: string; readonly path: string };

export interface PageChange {
  readonly operations: readonly PageOperation[];
}

const nameField = z.string().regex(PAGE_NAME_PATTERN);
const pathField = z.string().max(PAGE_OPERATION_PATH_MAX);
const beforeField = z.union([nameField, z.null()]);
/** El valor de una operación es JSON cualquiera: lo revisa `validatePage` al final. */
const valueField = z.unknown();

const namedAdd = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.add`), name: nameField, value: valueField });
const namedSet = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.set`), name: nameField, value: valueField });
const namedRemove = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.remove`), name: nameField });

const operationSchemas = {
  "page.set": z.strictObject({ op: z.literal("page.set"), path: pathField, value: valueField }),
  "page.unset": z.strictObject({ op: z.literal("page.unset"), path: pathField }),
  "dataset.add": namedAdd("dataset"),
  "dataset.set": namedSet("dataset"),
  "dataset.remove": namedRemove("dataset"),
  "model.add": namedAdd("model"),
  "model.set": namedSet("model"),
  "model.remove": namedRemove("model"),
  "variable.add": namedAdd("variable"),
  "variable.set": namedSet("variable"),
  "variable.remove": namedRemove("variable"),
  "widget.add": z.strictObject({
    op: z.literal("widget.add"),
    // Del widget solo se mira aquí el `id`, que hace falta para ubicarlo: lo demás, al final.
    widget: z.looseObject({ id: nameField }),
    before: beforeField,
  }),
  "widget.remove": z.strictObject({ op: z.literal("widget.remove"), id: nameField }),
  "widget.reorder": z.strictObject({
    op: z.literal("widget.reorder"),
    id: nameField,
    before: beforeField,
  }),
  "widget.set": z.strictObject({
    op: z.literal("widget.set"),
    id: nameField,
    path: pathField,
    value: valueField,
  }),
  "widget.unset": z.strictObject({ op: z.literal("widget.unset"), id: nameField, path: pathField }),
} as const;

/** El esquema de cada operación, con su tipo: una operación nueva sin esquema no compila. */
const OPERATION_SCHEMAS: {
  readonly [K in PageOperationKind]: z.ZodType<Extract<PageOperation, { op: K }>>;
} = operationSchemas;

/** Un cambio entero. Es lo que describe la entrada de una herramienta de agente (F2b). */
export const pageChangeSchema = z.strictObject({
  operations: z.array(
    z.discriminatedUnion("op", [
      operationSchemas["page.set"],
      operationSchemas["page.unset"],
      operationSchemas["dataset.add"],
      operationSchemas["dataset.set"],
      operationSchemas["dataset.remove"],
      operationSchemas["model.add"],
      operationSchemas["model.set"],
      operationSchemas["model.remove"],
      operationSchemas["variable.add"],
      operationSchemas["variable.set"],
      operationSchemas["variable.remove"],
      operationSchemas["widget.add"],
      operationSchemas["widget.remove"],
      operationSchemas["widget.reorder"],
      operationSchemas["widget.set"],
      operationSchemas["widget.unset"],
    ]),
  ),
});

/** El cambio como JSON Schema. Su copia congelada vive en `operations/page-change.json`. */
export const pageChangeJsonSchema = (): unknown => z.toJSONSchema(pageChangeSchema);

const NAMED_OPERATIONS: Readonly<
  Record<
    `${PageNamedKind}.${NamedVerb}`,
    { readonly kind: PageNamedKind; readonly verb: NamedVerb }
  >
> = {
  "dataset.add": { kind: "dataset", verb: "add" },
  "dataset.set": { kind: "dataset", verb: "set" },
  "dataset.remove": { kind: "dataset", verb: "remove" },
  "model.add": { kind: "model", verb: "add" },
  "model.set": { kind: "model", verb: "set" },
  "model.remove": { kind: "model", verb: "remove" },
  "variable.add": { kind: "variable", verb: "add" },
  "variable.set": { kind: "variable", verb: "set" },
  "variable.remove": { kind: "variable", verb: "remove" },
};

// ── Los rechazos ───────────────────────────────────────────────────────────────────────

/** Las razones propias de un cambio. Las demás son las del documento (ADR 0151). */
export const PAGE_OPERATION_PROBLEM_REASONS = [
  /** `op` no está en la lista. `params.op`. */
  "unknown_operation",
  /** No existe lo que se nombra. `params.kind` y `params.name`. */
  "not_found",
  /** Ya existe lo que se quiere agregar. `params.kind` y `params.name`. */
  "already_exists",
  /** Un tramo de la ruta no existe. `params.missing`: la ruta hasta ese tramo. */
  "path_not_found",
  /** La ruta nombra algo que no se cambia así. `params.cause` y, si la hay, `params.use`. */
  "path_not_allowed",
  /** El cambio o su inversa pasan el tope. `params.maximum` y `params.what`. */
  "change_too_large",
] as const;
export type PageOperationProblemReason = (typeof PAGE_OPERATION_PROBLEM_REASONS)[number];

/** Por qué una ruta no se puede usar: lo que va en `params.cause` de `path_not_allowed`. */
export const PAGE_PATH_NOT_ALLOWED_CAUSES = [
  /** La ruta vacía: la página o el widget entero no se reemplazan así. */
  "root",
  /** El `id` de un widget no cambia. */
  "identity",
  /** Una clave que nadie cambia: `schemaVersion` o `__proto__`. */
  "reserved",
  /** Esa parte tiene su propia operación: `params.use` dice cuál. */
  "other_operation",
  /** Un elemento de una lista no se saca: se pone la lista entera. */
  "list_item",
  /** No es una clave de la cabecera. `params.allowed`: las que sí. */
  "not_header",
] as const;
export type PagePathNotAllowedCause = (typeof PAGE_PATH_NOT_ALLOWED_CAUSES)[number];

/** De qué es un problema: del cambio como llegó, de una operación o de la página que resultaría. */
export const PAGE_CHANGE_PROBLEM_SCOPES = ["change", "operation", "page"] as const;
export type PageChangeProblemScope = (typeof PAGE_CHANGE_PROBLEM_SCOPES)[number];

export interface PageChangeProblem {
  /**
   * Dónde mirar `path`: `change`, dentro del cambio entero; `operation`, dentro de la operación
   * que dice `operation`; `page`, dentro de la página que resultaría (o de la que llegó, si no se
   * pudo leer). Sin esto, una clave que sobra en el cambio y una que sobra en la página se verían
   * igual.
   */
  readonly scope: PageChangeProblemScope;
  /** El lugar de la operación en la lista, o `null` si el problema no es de una operación. */
  readonly operation: number | null;
  readonly path: string;
  readonly reason: PageProblemReason | PageOperationProblemReason;
  readonly params: Readonly<Record<string, ProblemParam>>;
  /** El `id` del widget, cuando el problema de la página cae dentro de uno. */
  readonly widget?: string;
}

export type PageChangeResult =
  | {
      readonly ok: true;
      readonly page: Page;
      readonly inverse: PageChange;
      /** Los avisos de `validatePage` (textos con forma de código). No rechazan. */
      readonly warnings: readonly PageProblem[];
    }
  | { readonly ok: false; readonly problems: readonly PageChangeProblem[] };

const reject = (...problems: PageChangeProblem[]): PageChangeResult => ({ ok: false, problems });

const changeProblem = (
  operation: number | null,
  path: string,
  reason: PageChangeProblem["reason"],
  params: Record<string, ProblemParam> = {},
): PageChangeProblem => ({
  scope: operation === null ? "change" : "operation",
  operation,
  path,
  reason,
  params,
});

/** Un problema de la página: de la que resultaría, o de la que llegó. */
const pageScope = (problem: PageChangeProblem): PageChangeProblem => ({
  ...problem,
  scope: "page",
});

// ── JSON: copiar, comparar y medir ─────────────────────────────────────────────────────

type JsonRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Escribe una clave propia sin pasar por un `__proto__` heredado ni por un accesor. */
function setOwn(record: JsonRecord, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Por qué no se pudo leer un valor, y en qué lugar. */
class Unreadable extends Error {
  readonly reason: "too_deep" | "not_json" | "too_large";
  readonly path: readonly string[];
  constructor(reason: Unreadable["reason"], path: readonly string[]) {
    super(reason);
    this.reason = reason;
    this.path = [...path];
  }
}

/**
 * Cuánto queda por leer. Cada valor gasta uno, y cada texto y cada clave, además, su largo: nunca
 * más que los bytes de su JSON. Así, lo que pasa del tope se corta sin terminar de leerlo, tenga la
 * forma que tenga.
 */
interface Budget {
  left: number;
}

const noBudget = (): Budget => ({ left: Number.POSITIVE_INFINITY });

function spend(budget: Budget, amount: number, trail: readonly string[]): void {
  budget.left -= amount;
  if (budget.left < 0) throw new Unreadable("too_large", trail);
}

/**
 * Una copia de un valor JSON, y de nada más: textos, números finitos, `true`, `false`, `null`,
 * listas y objetos llanos. Lo demás (`undefined`, `NaN`, una fecha, una función) no existe en JSON:
 * escrito y vuelto a leer sería otra cosa o desaparecería, y la pantalla y el servidor verían
 * cambios distintos. Se rechaza diciendo dónde está.
 *
 * Nada de lo que se aplica comparte partes con lo que llegó: quien llama puede seguir usando su
 * página y su cambio.
 */
function cloneJson(value: unknown, budget: Budget, trail: string[] = []): unknown {
  spend(budget, typeof value === "string" ? value.length + 1 : 1, trail);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Unreadable("not_json", trail);
    return value;
  }
  if (Array.isArray(value)) {
    if (trail.length >= CHANGE_MAX_DEPTH) throw new Unreadable("too_deep", trail);
    const out: unknown[] = [];
    // Por índice y no con `map`: un hueco de la lista es `undefined`, y tampoco es JSON.
    for (let i = 0; i < value.length; i += 1) {
      trail.push(String(i));
      out.push(cloneJson(value[i], budget, trail));
      trail.pop();
    }
    return out;
  }
  if (!isPlainRecord(value)) throw new Unreadable("not_json", trail);
  if (trail.length >= CHANGE_MAX_DEPTH) throw new Unreadable("too_deep", trail);
  const out: JsonRecord = {};
  for (const key of Object.keys(value)) {
    trail.push(key);
    spend(budget, key.length, trail);
    setOwn(out, key, cloneJson(value[key], budget, trail));
    trail.pop();
  }
  return out;
}

/**
 * Si dos valores son el mismo JSON. El orden de una lista cuenta; el de las claves no, porque la
 * base tampoco lo guarda (`jsonb`).
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item: unknown, index) => sameJson(item, b[index]));
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}

/** Bytes del JSON de un valor ya copiado con `cloneJson`: es JSON y no anida de más. */
const byteSize = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

// ── Rutas ──────────────────────────────────────────────────────────────────────────────

/** Los tramos de un JSON Pointer (RFC 6901), o `null` si no lo es. */
function parsePointer(path: string): string[] | null {
  if (path === "") return [];
  if (!path.startsWith("/")) return null;
  const segments: string[] = [];
  for (const raw of path.slice(1).split("/")) {
    if (/~(?![01])/.test(raw)) return null;
    segments.push(raw.replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  return segments;
}

const INDEX_PATTERN = /^(0|[1-9][0-9]*)$/;

/** El lugar de una lista que nombra un tramo, si existe. */
function listIndex(list: readonly unknown[], segment: string): number | null {
  if (!INDEX_PATTERN.test(segment)) return null;
  const index = Number(segment);
  return index < list.length ? index : null;
}

type Located =
  | { readonly ok: true; readonly parent: JsonRecord | unknown[]; readonly key: string }
  | { readonly ok: false; readonly missing: string };

/** El contenedor del último tramo. Todos los tramos anteriores tienen que existir. */
function locate(root: unknown, segments: readonly string[]): Located {
  let node: unknown = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i] ?? "";
    let next: unknown;
    let found = false;
    if (Array.isArray(node)) {
      const index = listIndex(node, segment);
      found = index !== null;
      if (index !== null) next = node[index];
    } else if (isPlainRecord(node) && Object.hasOwn(node, segment)) {
      found = true;
      next = node[segment];
    }
    if (!found) return { ok: false, missing: jsonPointer(segments.slice(0, i + 1)) };
    node = next;
  }
  if (!Array.isArray(node) && !isPlainRecord(node)) {
    return { ok: false, missing: jsonPointer(segments) };
  }
  return { ok: true, parent: node, key: segments[segments.length - 1] ?? "" };
}

type PathFailure =
  | { readonly reason: "path_not_found"; readonly missing: string }
  | { readonly reason: "path_not_allowed"; readonly cause: PagePathNotAllowedCause };

type Replaced =
  | { readonly ok: true; readonly had: boolean; readonly old: unknown }
  | ({ readonly ok: false } & PathFailure);

/** Pone `value` en la ruta: crea o reemplaza una clave, o reemplaza un lugar que ya existe. */
function setAt(root: unknown, segments: readonly string[], value: unknown): Replaced {
  const at = locate(root, segments);
  if (!at.ok) return { ok: false, reason: "path_not_found", missing: at.missing };
  if (Array.isArray(at.parent)) {
    const index = listIndex(at.parent, at.key);
    if (index === null) {
      return { ok: false, reason: "path_not_found", missing: jsonPointer(segments) };
    }
    const old: unknown = at.parent[index];
    at.parent[index] = value;
    return { ok: true, had: true, old };
  }
  const had = Object.hasOwn(at.parent, at.key);
  const old: unknown = had ? at.parent[at.key] : undefined;
  setOwn(at.parent, at.key, value);
  return { ok: true, had, old };
}

/** Saca la clave de la ruta, que tiene que existir. Un lugar de una lista no se saca. */
function unsetAt(root: unknown, segments: readonly string[]): Replaced {
  const at = locate(root, segments);
  if (!at.ok) return { ok: false, reason: "path_not_found", missing: at.missing };
  if (Array.isArray(at.parent)) {
    return { ok: false, reason: "path_not_allowed", cause: "list_item" };
  }
  if (!Object.hasOwn(at.parent, at.key)) {
    return { ok: false, reason: "path_not_found", missing: jsonPointer(segments) };
  }
  const old: unknown = at.parent[at.key];
  delete at.parent[at.key];
  return { ok: true, had: true, old };
}

interface PathRefusal {
  readonly cause: PagePathNotAllowedCause;
  readonly use?: PageOperationKind;
  readonly allowed?: readonly string[];
}

const isHeaderKey = (key: string): boolean => PAGE_HEADER_KEYS.some((known) => known === key);

/** Por qué `page.set` no toca una clave de la raíz que no es de la cabecera. */
function pageRootRefusal(first: string): PathRefusal {
  if (first === SCHEMA_VERSION_KEY) return { cause: "reserved" };
  if (first === "widgets") return { cause: "other_operation", use: "widget.set" };
  for (const kind of NAMED_KINDS) {
    if (first === PAGE_NAMED_MAPS[kind]) return { cause: "other_operation", use: `${kind}.set` };
  }
  return { cause: "not_header", allowed: PAGE_HEADER_KEYS };
}

/** Por qué una ruta no se puede usar en esa operación, o `null` si se puede. */
function pathRefusal(scope: "page" | "widget", segments: readonly string[]): PathRefusal | null {
  const first = segments[0];
  if (first === undefined) return { cause: "root" };
  if (segments.includes("__proto__")) return { cause: "reserved" };
  if (scope === "widget") return first === "id" ? { cause: "identity" } : null;
  return isHeaderKey(first) ? null : pageRootRefusal(first);
}

// ── Aplicar una operación ──────────────────────────────────────────────────────────────

type Step =
  | { readonly ok: true; readonly inverse: PageOperation }
  | { readonly ok: false; readonly problem: PageChangeProblem };

const done = (inverse: PageOperation): Step => ({ ok: true, inverse });
const failed = (problem: PageChangeProblem): Step => ({ ok: false, problem });

function pathFailure(index: number, failure: PathFailure): Step {
  if (failure.reason === "path_not_found") {
    return failed(changeProblem(index, "/path", "path_not_found", { missing: failure.missing }));
  }
  return failed(changeProblem(index, "/path", "path_not_allowed", { cause: failure.cause }));
}

/** Los tramos de la ruta de una operación, ya revisados, o el rechazo. */
function readPath(
  index: number,
  scope: "page" | "widget",
  path: string,
):
  | { readonly ok: true; readonly segments: readonly string[] }
  | { readonly ok: false; step: Step } {
  const segments = parsePointer(path);
  if (segments === null) {
    const problem = changeProblem(index, "/path", "bad_format", { format: "json_pointer" });
    return { ok: false, step: failed(problem) };
  }
  // Una página no anida más que esto, y sin el tope los pasos intermedios podrían anidar sin fin.
  if (segments.length > PAGE_MAX_LEVELS) {
    const problem = changeProblem(index, "/path", "too_deep", { maximum: PAGE_MAX_LEVELS });
    return { ok: false, step: failed(problem) };
  }
  const refusal = pathRefusal(scope, segments);
  if (refusal !== null) {
    const params: Record<string, ProblemParam> = { cause: refusal.cause };
    if (refusal.use !== undefined) params.use = refusal.use;
    if (refusal.allowed !== undefined) params.allowed = refusal.allowed;
    return { ok: false, step: failed(changeProblem(index, "/path", "path_not_allowed", params)) };
  }
  return { ok: true, segments };
}

function widgetsOf(doc: JsonRecord): unknown[] | null {
  const list = doc.widgets;
  return Array.isArray(list) ? list : null;
}

function idOf(widget: unknown): string | null {
  return isPlainRecord(widget) && typeof widget.id === "string" ? widget.id : null;
}

/** La página mientras se le aplica un cambio. */
interface Draft {
  readonly doc: JsonRecord;
  /** La lista de widgets del documento, o `null` si la página que llegó no la trae. */
  readonly list: unknown[] | null;
  /**
   * Cada widget por su `id`. Con esto una operación no recorre la lista para saber si un widget
   * existe: el costo de un cambio sigue a su peso, no al cuadrado de sus operaciones.
   */
  readonly byId: Map<string, JsonRecord>;
}

/** El borrador de una página, o el `id` que la página que llegó repite y dónde. */
function draftOf(
  doc: JsonRecord,
): { readonly ok: true; readonly draft: Draft } | { readonly ok: false; id: string; at: number } {
  const list = widgetsOf(doc);
  const byId = new Map<string, JsonRecord>();
  for (const [at, widget] of (list ?? []).entries()) {
    const id = idOf(widget);
    if (id === null || !isPlainRecord(widget)) continue;
    // Con un `id` repetido no hay cómo nombrar un widget: ningún cambio parte de ahí.
    if (byId.has(id)) return { ok: false, id, at };
    byId.set(id, widget);
  }
  return { ok: true, draft: { doc, list, byId } };
}

const widgetMissing = (index: number, path: string, name: string): Step =>
  failed(changeProblem(index, path, "not_found", { kind: "widget", name }));

const noWidgetList = (index: number): Step =>
  failed(changeProblem(index, "", "path_not_found", { missing: "/widgets" }));

/** Dónde va un widget: antes de `before`, o al final. `null` si `before` no existe. */
function placeBefore(draft: Draft, list: readonly unknown[], before: string | null): number | null {
  if (before === null) return list.length;
  const next = draft.byId.get(before);
  const index = next === undefined ? -1 : list.indexOf(next);
  return index === -1 ? null : index;
}

function applyPagePath(
  draft: Draft,
  op: Extract<PageOperation, { op: "page.set" | "page.unset" }>,
  index: number,
): Step {
  const path = readPath(index, "page", op.path);
  if (!path.ok) return path.step;
  if (op.op === "page.unset") {
    const result = unsetAt(draft.doc, path.segments);
    if (!result.ok) return pathFailure(index, result);
    return done({ op: "page.set", path: op.path, value: result.old });
  }
  const result = setAt(draft.doc, path.segments, op.value);
  if (!result.ok) return pathFailure(index, result);
  return done(
    result.had
      ? { op: "page.set", path: op.path, value: result.old }
      : { op: "page.unset", path: op.path },
  );
}

function applyNamed(
  draft: Draft,
  op: Extract<PageOperation, { name: string }>,
  index: number,
): Step {
  const { kind, verb } = NAMED_OPERATIONS[op.op];
  const key = PAGE_NAMED_MAPS[kind];
  const map = draft.doc[key];
  if (!isPlainRecord(map)) {
    return failed(changeProblem(index, "", "path_not_found", { missing: jsonPointer([key]) }));
  }
  const exists = Object.hasOwn(map, op.name);
  if (verb === "add") {
    if (exists) {
      return failed(changeProblem(index, "/name", "already_exists", { kind, name: op.name }));
    }
    setOwn(map, op.name, "value" in op ? op.value : null);
    return done({ op: `${kind}.remove`, name: op.name });
  }
  if (!exists) return failed(changeProblem(index, "/name", "not_found", { kind, name: op.name }));
  const old: unknown = map[op.name];
  if (verb === "remove") {
    delete map[op.name];
    return done({ op: `${kind}.add`, name: op.name, value: old });
  }
  setOwn(map, op.name, "value" in op ? op.value : null);
  return done({ op: `${kind}.set`, name: op.name, value: old });
}

function applyWidgetAdd(
  draft: Draft,
  op: Extract<PageOperation, { op: "widget.add" }>,
  index: number,
): Step {
  const list = draft.list;
  if (list === null) return noWidgetList(index);
  const id = idOf(op.widget);
  if (id === null) return failed(changeProblem(index, "/widget/id", "required"));
  if (draft.byId.has(id)) {
    return failed(
      changeProblem(index, "/widget/id", "already_exists", { kind: "widget", name: id }),
    );
  }
  if (list.length >= PAGE_CHANGE_MAX_WIDGETS) {
    const params = { maximum: PAGE_CHANGE_MAX_WIDGETS, inclusive: true };
    return failed(changeProblem(index, "/widget", "too_many", params));
  }
  const at = placeBefore(draft, list, op.before);
  if (at === null) return widgetMissing(index, "/before", op.before ?? "");
  list.splice(at, 0, op.widget);
  draft.byId.set(id, op.widget);
  return done({ op: "widget.remove", id });
}

function applyWidgetRemove(
  draft: Draft,
  op: Extract<PageOperation, { op: "widget.remove" }>,
  index: number,
): Step {
  const list = draft.list;
  if (list === null) return noWidgetList(index);
  const widget = draft.byId.get(op.id);
  const at = widget === undefined ? -1 : list.indexOf(widget);
  if (widget === undefined || at === -1) return widgetMissing(index, "/id", op.id);
  list.splice(at, 1);
  draft.byId.delete(op.id);
  return done({ op: "widget.add", widget, before: idOf(list[at]) });
}

function applyWidgetReorder(
  draft: Draft,
  op: Extract<PageOperation, { op: "widget.reorder" }>,
  index: number,
): Step {
  const list = draft.list;
  if (list === null) return noWidgetList(index);
  const widget = draft.byId.get(op.id);
  const from = widget === undefined ? -1 : list.indexOf(widget);
  if (widget === undefined || from === -1) return widgetMissing(index, "/id", op.id);
  if (op.before !== null && !draft.byId.has(op.before)) {
    return widgetMissing(index, "/before", op.before);
  }
  const inverse: PageOperation = { op: "widget.reorder", id: op.id, before: idOf(list[from + 1]) };
  // Antes de sí mismo es donde ya está.
  if (op.before === op.id) return done(inverse);
  list.splice(from, 1);
  list.splice(placeBefore(draft, list, op.before) ?? list.length, 0, widget);
  return done(inverse);
}

function applyWidgetPath(
  draft: Draft,
  op: Extract<PageOperation, { op: "widget.set" | "widget.unset" }>,
  index: number,
): Step {
  if (draft.list === null) return noWidgetList(index);
  const widget = draft.byId.get(op.id);
  if (widget === undefined) return widgetMissing(index, "/id", op.id);
  const path = readPath(index, "widget", op.path);
  if (!path.ok) return path.step;
  if (op.op === "widget.unset") {
    const result = unsetAt(widget, path.segments);
    if (!result.ok) return pathFailure(index, result);
    return done({ op: "widget.set", id: op.id, path: op.path, value: result.old });
  }
  const result = setAt(widget, path.segments, op.value);
  if (!result.ok) return pathFailure(index, result);
  return done(
    result.had
      ? { op: "widget.set", id: op.id, path: op.path, value: result.old }
      : { op: "widget.unset", id: op.id, path: op.path },
  );
}

/** Aplica una operación sobre el borrador, que cambia, y entrega su inversa. */
function applyOperation(draft: Draft, op: PageOperation, index: number): Step {
  switch (op.op) {
    case "page.set":
    case "page.unset":
      return applyPagePath(draft, op, index);
    case "widget.add":
      return applyWidgetAdd(draft, op, index);
    case "widget.remove":
      return applyWidgetRemove(draft, op, index);
    case "widget.reorder":
      return applyWidgetReorder(draft, op, index);
    case "widget.set":
    case "widget.unset":
      return applyWidgetPath(draft, op, index);
    default:
      return applyNamed(draft, op, index);
  }
}

// ── Leer el cambio ─────────────────────────────────────────────────────────────────────

const isOperationKind = (value: unknown): value is PageOperationKind =>
  typeof value === "string" && PAGE_OPERATION_KINDS.some((kind) => kind === value);

/** La lista de operaciones del cambio, o lo que le falta para serlo. */
function readEnvelope(
  change: unknown,
): { readonly ok: true; readonly operations: readonly unknown[] } | PageChangeProblem[] {
  if (!isPlainRecord(change)) return [changeProblem(null, "", "not_an_object")];
  const problems: PageChangeProblem[] = [];
  for (const key of Object.keys(change)) {
    if (key !== "operations") problems.push(changeProblem(null, jsonPointer([key]), "unknown_key"));
  }
  const operations: unknown = change.operations;
  if (!Object.hasOwn(change, "operations")) {
    problems.push(changeProblem(null, "/operations", "required"));
  } else if (!Array.isArray(operations)) {
    const params = { expected: ["array"], received: jsonTypeName(operations) };
    problems.push(changeProblem(null, "/operations", "wrong_type", params));
  }
  if (problems.length > 0 || !Array.isArray(operations)) return problems;
  return { ok: true, operations };
}

/** Una operación con su forma revisada, o sus problemas, con la ruta dentro de la operación. */
function readOperation(
  raw: unknown,
  index: number,
): { readonly ok: true; readonly op: PageOperation } | PageChangeProblem[] {
  if (!isPlainRecord(raw)) return [changeProblem(index, "", "not_an_object")];
  if (!Object.hasOwn(raw, "op")) return [changeProblem(index, "/op", "required")];
  const kind: unknown = raw.op;
  if (!isOperationKind(kind)) {
    const op = typeof kind === "string" ? kind.slice(0, 100) : null;
    return [changeProblem(index, "/op", "unknown_operation", { op })];
  }
  const parsed = OPERATION_SCHEMAS[kind].safeParse(raw);
  if (parsed.success) {
    const op = parsed.data;
    // Zod descarta sin avisar una clave `__proto__` propia del widget. Se aplica el widget como
    // llegó, y esa clave la rechaza la revisión de la página: nada se ignora en silencio.
    if (op.op === "widget.add" && isPlainRecord(raw.widget)) {
      return { ok: true, op: { ...op, widget: raw.widget } };
    }
    return { ok: true, op };
  }
  return problemsFromZod(parsed.error.issues, raw).map((found) =>
    changeProblem(index, found.path, found.reason, found.params),
  );
}

type ReadOperations =
  | { readonly ok: true; readonly operations: readonly PageOperation[] }
  | { readonly ok: false; readonly problems: PageChangeProblem[] };

/** Todas las operaciones con su forma revisada, o los problemas de forma de todas, hasta el tope. */
function readOperations(raw: readonly unknown[]): ReadOperations {
  const operations: PageOperation[] = [];
  const problems: PageChangeProblem[] = [];
  for (const [index, item] of raw.entries()) {
    const read = readOperation(item, index);
    if (Array.isArray(read)) {
      for (const found of read) problems.push(found);
      if (problems.length > MAX_DOCUMENT_PROBLEMS) break;
    } else operations.push(read.op);
  }
  if (problems.length === 0) return { ok: true, operations };
  const shown = problems.slice(0, MAX_DOCUMENT_PROBLEMS);
  if (problems.length > shown.length) {
    shown.push(changeProblem(null, "", "too_many_problems", { shown: shown.length }));
  }
  return { ok: false, problems: shown };
}

// ── Aplicar un cambio ──────────────────────────────────────────────────────────────────

const WIDGET_PATH = /^\/widgets\/(0|[1-9][0-9]*)(?:\/|$)/;

/** El problema de la página que resultaría, con el `id` del widget si cae dentro de uno. */
function pageProblem(found: PageProblem, doc: JsonRecord): PageChangeProblem {
  const base = pageScope(changeProblem(null, found.path, found.reason, { ...found.params }));
  const match = WIDGET_PATH.exec(found.path);
  const id = match ? idOf(widgetsOf(doc)?.[Number(match[1])]) : null;
  return id === null ? base : { ...base, widget: id };
}

/** El cambio como llegó no se pudo leer: por qué y dónde. */
function unreadableChange(error: Unreadable): PageChangeProblem {
  if (error.reason === "too_large") {
    const params = { maximum: PAGE_CHANGE_MAX_BYTES, what: "change" };
    return changeProblem(null, "", "change_too_large", params);
  }
  const path = jsonPointer(error.path);
  if (error.reason === "too_deep") {
    return changeProblem(null, path, "too_deep", { maximum: CHANGE_MAX_DEPTH });
  }
  return changeProblem(null, path, "not_json");
}

/** La página que llegó no se pudo leer: por qué y dónde. */
function unreadablePage(error: Unreadable): PageChangeProblem {
  if (error.reason === "too_large") {
    return pageScope(changeProblem(null, "", "document_too_large", { maximum: PAGE_MAX_BYTES }));
  }
  const path = jsonPointer(error.path);
  if (error.reason === "too_deep") {
    return pageScope(changeProblem(null, path, "too_deep", { maximum: PAGE_MAX_LEVELS }));
  }
  return pageScope(changeProblem(null, path, "not_json"));
}

type Read =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; error: Unreadable };

/** Una copia de lo que llegó, leída hasta `maximum` y no más. */
function readJson(value: unknown, maximum: number): Read {
  try {
    return { ok: true, value: cloneJson(value, { left: maximum }) };
  } catch (error) {
    if (error instanceof Unreadable) return { ok: false, error };
    throw error;
  }
}

/**
 * Aplica un cambio a una página. `page` es la página ya leída (la que entregan `validatePage` o
 * `pageDocument.parse`), y no se toca. `change` puede ser cualquier cosa: una entrada mala se
 * rechaza con sus problemas, nunca con un error.
 *
 * Si la página de partida no valida con las reglas de hoy, solo entra un cambio que la arregle.
 */
export function applyPageChange(page: Page, change: unknown): PageChangeResult {
  const input = readJson(change, PAGE_CHANGE_MAX_BYTES);
  if (!input.ok) return reject(unreadableChange(input.error));
  if (byteSize(input.value) > PAGE_CHANGE_MAX_BYTES) {
    const params = { maximum: PAGE_CHANGE_MAX_BYTES, what: "change" };
    return reject(changeProblem(null, "", "change_too_large", params));
  }
  const envelope = readEnvelope(input.value);
  if (Array.isArray(envelope)) return reject(...envelope);
  const read = readOperations(envelope.operations);
  if (!read.ok) return reject(...read.problems);

  const start = readJson(page, PAGE_MAX_BYTES);
  if (!start.ok) return reject(unreadablePage(start.error));
  const doc = start.value;
  if (!isPlainRecord(doc)) return reject(pageScope(changeProblem(null, "", "not_an_object")));
  // La página llega ya leída, en la versión de hoy y sin su número: con otro número encima no se
  // sabría en qué versión está escrita.
  if (Object.hasOwn(doc, SCHEMA_VERSION_KEY)) {
    const path = jsonPointer([SCHEMA_VERSION_KEY]);
    return reject(pageScope(changeProblem(null, path, "unknown_key")));
  }
  const drafted = draftOf(doc);
  if (!drafted.ok) {
    const path = jsonPointer(["widgets", drafted.at, "id"]);
    return reject(pageScope(changeProblem(null, path, "duplicate_id", { id: drafted.id })));
  }

  const inverse: PageOperation[] = [];
  for (const [index, op] of read.operations.entries()) {
    const step = applyOperation(drafted.draft, op, index);
    if (!step.ok) return reject(step.problem);
    inverse.push(step.inverse);
  }
  // La inversa deshace en el orden contrario.
  inverse.reverse();

  const validation = validatePage({ ...doc, [SCHEMA_VERSION_KEY]: pageDocument.currentVersion });
  if (!validation.ok) return reject(...validation.problems.map((found) => pageProblem(found, doc)));

  // La inversa entra por la misma puerta que un cambio que llega, con el mismo lector: si no se
  // puede leer o no cabe, el cambio no se podría deshacer, y no entra. Medir su peso no alcanza: un
  // paso intermedio puede anidar más de lo que se lee, y la inversa guarda lo que había ahí.
  const inverseChange: PageChange = { operations: inverse };
  const readable = readJson(inverseChange, PAGE_CHANGE_MAX_BYTES);
  if (!readable.ok && readable.error.reason === "too_deep") {
    const params = { maximum: CHANGE_MAX_DEPTH, what: "inverse" };
    return reject(changeProblem(null, "", "too_deep", params));
  }
  if (!readable.ok && readable.error.reason === "not_json") {
    return reject(changeProblem(null, "", "not_json", { what: "inverse" }));
  }
  if (!readable.ok || byteSize(inverseChange) > PAGE_CHANGE_MAX_BYTES) {
    const params = { maximum: PAGE_CHANGE_MAX_BYTES, what: "inverse" };
    return reject(changeProblem(null, "", "change_too_large", params));
  }
  return { ok: true, page: validation.page, inverse: inverseChange, warnings: validation.warnings };
}

// ── Comparar dos páginas ───────────────────────────────────────────────────────────────

/**
 * Las diferencias entre dos objetos: baja por los objetos clave por clave y trata cada lista y cada
 * valor suelto como una sola cosa. Las claves van en orden, para que el resultado no dependa de
 * cómo venía escrito el documento.
 */
function diffRecords(
  from: JsonRecord,
  to: JsonRecord,
  base: readonly string[],
  emit: { set: (path: string, value: unknown) => void; unset: (path: string) => void },
): void {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
  for (const key of keys) {
    const path = [...base, key];
    if (!Object.hasOwn(to, key)) {
      emit.unset(jsonPointer(path));
      continue;
    }
    const next: unknown = to[key];
    if (!Object.hasOwn(from, key)) {
      emit.set(jsonPointer(path), cloneJson(next, noBudget()));
      continue;
    }
    const previous: unknown = from[key];
    if (sameJson(previous, next)) continue;
    if (isPlainRecord(previous) && isPlainRecord(next)) diffRecords(previous, next, path, emit);
    else emit.set(jsonPointer(path), cloneJson(next, noBudget()));
  }
}

const recordOf = (value: unknown): JsonRecord => (isPlainRecord(value) ? value : {});

/** Los widgets de una página por su `id`, en su orden. */
function widgetsById(page: JsonRecord): Map<string, JsonRecord> {
  const out = new Map<string, JsonRecord>();
  for (const widget of widgetsOf(page) ?? []) {
    const id = idOf(widget);
    if (id !== null && isPlainRecord(widget)) out.set(id, widget);
  }
  return out;
}

/**
 * Los elementos de la subsecuencia creciente más larga. Son los widgets que ya están en el orden
 * que piden: los demás son los únicos que hay que mover.
 */
function longestIncreasing(values: readonly number[]): Set<number> {
  const length: number[] = [];
  const previous: number[] = [];
  let best = -1;
  for (const [i, value] of values.entries()) {
    length[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j += 1) {
      if ((values[j] ?? 0) < value && (length[j] ?? 0) + 1 > (length[i] ?? 0)) {
        length[i] = (length[j] ?? 0) + 1;
        previous[i] = j;
      }
    }
    if (best === -1 || (length[i] ?? 0) > (length[best] ?? 0)) best = i;
  }
  const out = new Set<number>();
  for (let i = best; i >= 0; i = previous[i] ?? -1) out.add(values[i] ?? -1);
  return out;
}

function diffHeader(from: JsonRecord, to: JsonRecord, out: PageOperation[]): void {
  const header = (page: JsonRecord): JsonRecord => {
    const picked: JsonRecord = {};
    for (const key of PAGE_HEADER_KEYS) {
      if (Object.hasOwn(page, key)) setOwn(picked, key, page[key]);
    }
    return picked;
  };
  diffRecords(header(from), header(to), [], {
    set: (path, value) => out.push({ op: "page.set", path, value }),
    unset: (path) => out.push({ op: "page.unset", path }),
  });
}

function diffNamed(from: JsonRecord, to: JsonRecord, out: PageOperation[]): void {
  for (const kind of NAMED_KINDS) {
    const before = recordOf(from[PAGE_NAMED_MAPS[kind]]);
    const after = recordOf(to[PAGE_NAMED_MAPS[kind]]);
    const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const name of names) {
      if (!Object.hasOwn(after, name)) out.push({ op: `${kind}.remove`, name });
      else if (!Object.hasOwn(before, name)) {
        out.push({ op: `${kind}.add`, name, value: cloneJson(after[name], noBudget()) });
      } else if (!sameJson(before[name], after[name])) {
        out.push({ op: `${kind}.set`, name, value: cloneJson(after[name], noBudget()) });
      }
    }
  }
}

function diffWidgets(from: JsonRecord, to: JsonRecord, out: PageOperation[]): void {
  const before = widgetsById(from);
  const after = widgetsById(to);
  const target = [...after.keys()];

  // Lo que cambia dentro de cada widget que sigue. Si son demasiadas operaciones, va entero.
  const inside = new Map<string, PageOperation[]>();
  const kept: string[] = [];
  for (const [id, widget] of before) {
    const next = after.get(id);
    if (next === undefined) {
      out.push({ op: "widget.remove", id });
      continue;
    }
    const operations: PageOperation[] = [];
    diffRecords(widget, next, [], {
      set: (path, value) => operations.push({ op: "widget.set", id, path, value }),
      unset: (path) => operations.push({ op: "widget.unset", id, path }),
    });
    if (operations.length > PAGE_DIFF_WIDGET_MAX_OPERATIONS) out.push({ op: "widget.remove", id });
    else {
      inside.set(id, operations);
      kept.push(id);
    }
  }

  // El orden. Se recorre el orden final desde el último: cada widget que falta o que no está en
  // su lugar va justo antes del que le sigue, que ya quedó puesto.
  const position = new Map(target.map((id, index) => [id, index]));
  const settled = longestIncreasing(kept.map((id) => position.get(id) ?? -1));
  const current = [...kept];
  for (let i = target.length - 1; i >= 0; i -= 1) {
    const id = target[i] ?? "";
    const next = target[i + 1] ?? null;
    const at = (): number => (next === null ? current.length : current.indexOf(next));
    if (!inside.has(id)) {
      const widget = after.get(id);
      if (widget === undefined) continue;
      out.push({ op: "widget.add", widget: recordOf(cloneJson(widget, noBudget())), before: next });
      current.splice(at(), 0, id);
    } else if (!settled.has(i) && (current[current.indexOf(id) + 1] ?? null) !== next) {
      out.push({ op: "widget.reorder", id, before: next });
      current.splice(current.indexOf(id), 1);
      current.splice(at(), 0, id);
    }
  }
  for (const id of target) for (const op of inside.get(id) ?? []) out.push(op);
}

/**
 * Las operaciones que llevan de una página a otra: aplicadas sobre `from`, dan `to`. Dos páginas
 * iguales dan una lista vacía, y el resultado es siempre el mismo para las mismas dos páginas.
 *
 * Con esto, comparar versiones y revisar lo que hizo un agente hablan el mismo lenguaje que
 * editar. Vale para páginas válidas: lo que entrega cabe siempre en el tope de un cambio.
 */
export function diffPages(from: Page, to: Page): PageOperation[] {
  const out: PageOperation[] = [];
  try {
    diffHeader(from, to, out);
    diffNamed(from, to, out);
    diffWidgets(from, to, out);
  } catch (error) {
    // Solo pasa con algo que no salió de `validatePage`: es un error de quien llama.
    if (error instanceof Unreadable) {
      throw new TypeError(`diffPages: ${error.reason} at ${jsonPointer(error.path)}`);
    }
    throw error;
  }
  return out;
}
