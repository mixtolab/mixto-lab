/**
 * The changes of a page (ADR 0257).
 *
 * A change is a list of operations that goes in whole or not at all. They are applied in order on a
 * copy, and at the end the whole page goes through `validatePage`, the same check as saving: there
 * is no second check written for the operations. The intermediate steps may not be a valid page
 * (swapping two widgets goes through a moment in which they cross).
 *
 * Each accepted change returns its inverse, which is another change: applied on the page it left,
 * it returns the original. Everything is named by its identity (the `id` of a widget, the name of a
 * variable or a dataset) and nothing is made up when applying, so the same change on the same page
 * always gives the same.
 *
 * Here there is no widget registry, database or permissions: `core` imports nobody. What
 * `validatePage` does not see (a type that is not installed, a column that does not exist) is still
 * checked by whoever saves (ADR 0159).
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
  OWN_NAME_PATTERN,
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

// ── Caps ───────────────────────────────────────────────────────────────────────────────

/** The most a change weighs as JSON, and its inverse too: four times a page. */
export const PAGE_CHANGE_MAX_BYTES = 4 * PAGE_MAX_BYTES;
/**
 * Maximum length of a path. It also does not go over `PAGE_MAX_LEVELS` segments: a page does not
 * nest more.
 */
export const PAGE_OPERATION_PATH_MAX = 4000;
/**
 * Widgets there can be in an intermediate step of a change: twice those of a page, so that all of
 * them can be replaced by adding first and removing afterwards. Without this cap, the cost of a
 * change would grow with the square of its operations.
 */
export const PAGE_CHANGE_MAX_WIDGETS = 2 * PAGE_MAX_WIDGETS;
/**
 * Levels that are read of a change. A page does not go over `PAGE_MAX_LEVELS`, and the change wraps
 * each value in three more (the change, the list and the operation): what nests more than this
 * cannot end up in a valid page.
 */
const CHANGE_MAX_DEPTH = PAGE_MAX_LEVELS + 8;
/** With more operations than these, `diffPages` replaces the whole widget. */
export const PAGE_DIFF_WIDGET_MAX_OPERATIONS = 20;

// ── The operations ─────────────────────────────────────────────────────────────────────

/**
 * The named maps of the document root. Each one has its three operations (`add`, `set` and
 * `remove`), and a new map receives its own with the same rule.
 */
export const PAGE_NAMED_MAPS = {
  dataset: "datasets",
  model: "models",
  variable: "variables",
  measure: "measures",
} as const;
/**
 * The header: the only thing `page.set` and `page.unset` touch. It is a closed list. A new key at
 * the document root cannot be changed until it is decided here with which operation, and a test
 * compares these lists with the current schema.
 */
export const PAGE_HEADER_KEYS = ["title", "description", "icon", "settings"] as const;
export type PageNamedKind = keyof typeof PAGE_NAMED_MAPS;
const NAMED_KINDS = [
  "dataset",
  "model",
  "variable",
  "measure",
] as const satisfies readonly PageNamedKind[];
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
  "measure.add",
  "measure.set",
  "measure.remove",
  "widget.add",
  "widget.remove",
  "widget.reorder",
  "widget.set",
  "widget.unset",
] as const;
export type PageOperationKind = (typeof PAGE_OPERATION_KINDS)[number];

/** A named entry of the root: one operation for each map of `PAGE_NAMED_MAPS`. */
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
  /** Puts a value of the header: it creates it or replaces it. */
  | { readonly op: "page.set"; readonly path: string; readonly value: unknown }
  /** Removes a value from the header, which has to exist. */
  | { readonly op: "page.unset"; readonly path: string }
  /** Adds an entry with a name that does not exist. */
  | NamedAdd<PageNamedKind>
  /** Changes an existing entry whole. */
  | NamedSet<PageNamedKind>
  /** Removes an existing entry. */
  | NamedRemove<PageNamedKind>
  /** Adds a whole widget before `before`, or at the end if it is `null`. */
  | {
      readonly op: "widget.add";
      readonly widget: Readonly<Record<string, unknown>>;
      readonly before: string | null;
    }
  | { readonly op: "widget.remove"; readonly id: string }
  /** Changes the place of a widget in the list. */
  | { readonly op: "widget.reorder"; readonly id: string; readonly before: string | null }
  /** Puts a value in a part of a widget: it creates it or replaces it. */
  | {
      readonly op: "widget.set";
      readonly id: string;
      readonly path: string;
      readonly value: unknown;
    }
  /** Removes an optional part of a widget, which has to exist. */
  | { readonly op: "widget.unset"; readonly id: string; readonly path: string };

export interface PageChange {
  readonly operations: readonly PageOperation[];
}

const nameField = z.string().regex(PAGE_NAME_PATTERN);
/** Those of the page start with `_`: no name of a model does. */
const entryName = (kind: PageNamedKind) =>
  kind === "measure" ? z.string().regex(OWN_NAME_PATTERN) : nameField;
const pathField = z.string().max(PAGE_OPERATION_PATH_MAX);
const beforeField = z.union([nameField, z.null()]);
/** The value of an operation is any JSON: `validatePage` checks it at the end. */
const valueField = z.unknown();

const namedAdd = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.add`), name: entryName(kind), value: valueField });
const namedSet = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.set`), name: entryName(kind), value: valueField });
const namedRemove = <K extends PageNamedKind>(kind: K) =>
  z.strictObject({ op: z.literal(`${kind}.remove`), name: entryName(kind) });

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
  "measure.add": namedAdd("measure"),
  "measure.set": namedSet("measure"),
  "measure.remove": namedRemove("measure"),
  "widget.add": z.strictObject({
    op: z.literal("widget.add"),
    // Of the widget only the `id` is looked at here, which is needed to locate it: the rest, at the
    // end.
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

/**
 * The schema of each operation, with its type: a new operation without a schema does not compile.
 */
const OPERATION_SCHEMAS: {
  readonly [K in PageOperationKind]: z.ZodType<Extract<PageOperation, { op: K }>>;
} = operationSchemas;

/** A whole change. It is what the input of an agent tool describes (F2b). */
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
      operationSchemas["measure.add"],
      operationSchemas["measure.set"],
      operationSchemas["measure.remove"],
      operationSchemas["widget.add"],
      operationSchemas["widget.remove"],
      operationSchemas["widget.reorder"],
      operationSchemas["widget.set"],
      operationSchemas["widget.unset"],
    ]),
  ),
});

/** The change as JSON Schema. Its frozen copy lives in `operations/page-change.json`. */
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
  "measure.add": { kind: "measure", verb: "add" },
  "measure.set": { kind: "measure", verb: "set" },
  "measure.remove": { kind: "measure", verb: "remove" },
};

// ── The rejections ─────────────────────────────────────────────────────────────────────

/** The reasons specific to a change. The others are those of the document (ADR 0151). */
export const PAGE_OPERATION_PROBLEM_REASONS = [
  /** `op` is not in the list. `params.op`. */
  "unknown_operation",
  /** What is named does not exist. `params.kind` and `params.name`. */
  "not_found",
  /** What is to be added already exists. `params.kind` and `params.name`. */
  "already_exists",
  /** A segment of the path does not exist. `params.missing`: the path up to that segment. */
  "path_not_found",
  /**
   * The path names something that is not changed like that. `params.cause` and, if there is one,
   * `params.use`.
   */
  "path_not_allowed",
  /** The change or its inverse goes over the cap. `params.maximum` and `params.what`. */
  "change_too_large",
] as const;
export type PageOperationProblemReason = (typeof PAGE_OPERATION_PROBLEM_REASONS)[number];

/** Why a path cannot be used: what goes in `params.cause` of `path_not_allowed`. */
export const PAGE_PATH_NOT_ALLOWED_CAUSES = [
  /** The empty path: the page or the whole widget are not replaced like that. */
  "root",
  /** A widget's `id` does not change. */
  "identity",
  /** A key that nobody changes: `schemaVersion` or `__proto__`. */
  "reserved",
  /** That part has its own operation: `params.use` says which. */
  "other_operation",
  /** An element of a list is not removed: the whole list is put. */
  "list_item",
  /** It is not a header key. `params.allowed`: the ones that are. */
  "not_header",
] as const;
export type PagePathNotAllowedCause = (typeof PAGE_PATH_NOT_ALLOWED_CAUSES)[number];

/**
 * What a problem belongs to: the change as it arrived, an operation or the page that would result.
 */
export const PAGE_CHANGE_PROBLEM_SCOPES = ["change", "operation", "page"] as const;
export type PageChangeProblemScope = (typeof PAGE_CHANGE_PROBLEM_SCOPES)[number];

export interface PageChangeProblem {
  /**
   * Where to look up `path`: `change`, inside the whole change; `operation`, inside the operation
   * that `operation` says; `page`, inside the page that would result (or the one that arrived, if
   * it could not be read). Without this, a spare key in the change and a spare one in the page
   * would look the same.
   */
  readonly scope: PageChangeProblemScope;
  /** The place of the operation in the list, or `null` if the problem is not of an operation. */
  readonly operation: number | null;
  readonly path: string;
  readonly reason: PageProblemReason | PageOperationProblemReason;
  readonly params: Readonly<Record<string, ProblemParam>>;
  /** The widget's `id`, when the page problem falls inside one. */
  readonly widget?: string;
}

export type PageChangeResult =
  | {
      readonly ok: true;
      readonly page: Page;
      readonly inverse: PageChange;
      /** The warnings of `validatePage` (texts shaped like code). They do not reject. */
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

/** A page problem: of the one that would result, or of the one that arrived. */
const pageScope = (problem: PageChangeProblem): PageChangeProblem => ({
  ...problem,
  scope: "page",
});

// ── JSON: copying, comparing and measuring ─────────────────────────────────────────────

type JsonRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Writes an own key without going through an inherited `__proto__` or an accessor. */
function setOwn(record: JsonRecord, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Why a value could not be read, and at which place. */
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
 * How much is left to read. Each value spends one, and each text and each key, also, its length:
 * never more than the bytes of its JSON. So what goes over the cap is cut without finishing reading
 * it, whatever shape it has.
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
 * A copy of a JSON value, and of nothing else: texts, finite numbers, `true`, `false`, `null`,
 * plain lists and objects. The rest (`undefined`, `NaN`, a date, a function) does not exist in
 * JSON: written and read back it would be something else or would disappear, and the screen and the
 * server would see different changes. It is rejected saying where it is.
 *
 * Nothing that gets applied shares parts with what arrived: the caller can keep using their page
 * and their change.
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
    // By index and not with `map`: a hole in the list is `undefined`, and it is not JSON either.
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
 * Whether two values are the same JSON. The order of a list counts; that of the keys does not,
 * because the database does not keep it either (`jsonb`).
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

/**
 * Bytes of the JSON of a value already copied with `cloneJson`: it is JSON and does not nest too
 * deep.
 */
const byteSize = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

// ── Paths ──────────────────────────────────────────────────────────────────────────────

/** The segments of a JSON Pointer (RFC 6901), or `null` if it is not one. */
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

/** The place in a list that a segment names, if it exists. */
function listIndex(list: readonly unknown[], segment: string): number | null {
  if (!INDEX_PATTERN.test(segment)) return null;
  const index = Number(segment);
  return index < list.length ? index : null;
}

type Located =
  | { readonly ok: true; readonly parent: JsonRecord | unknown[]; readonly key: string }
  | { readonly ok: false; readonly missing: string };

/** The container of the last segment. All earlier segments have to exist. */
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

/** Puts `value` at the path: creates or replaces a key, or replaces a place that already exists. */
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

/** Removes the key of the path, which has to exist. A place in a list is not removed. */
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

/** Why `page.set` does not touch a root key that is not of the header. */
function pageRootRefusal(first: string): PathRefusal {
  if (first === SCHEMA_VERSION_KEY) return { cause: "reserved" };
  if (first === "widgets") return { cause: "other_operation", use: "widget.set" };
  for (const kind of NAMED_KINDS) {
    if (first === PAGE_NAMED_MAPS[kind]) return { cause: "other_operation", use: `${kind}.set` };
  }
  return { cause: "not_header", allowed: PAGE_HEADER_KEYS };
}

/** Why a path cannot be used in that operation, or `null` if it can. */
function pathRefusal(scope: "page" | "widget", segments: readonly string[]): PathRefusal | null {
  const first = segments[0];
  if (first === undefined) return { cause: "root" };
  if (segments.includes("__proto__")) return { cause: "reserved" };
  if (scope === "widget") return first === "id" ? { cause: "identity" } : null;
  return isHeaderKey(first) ? null : pageRootRefusal(first);
}

// ── Applying an operation ──────────────────────────────────────────────────────────────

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

/** The segments of an operation's path, already checked, or the rejection. */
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
  // A page does not nest more than this, and without the cap the intermediate steps could nest
  // without end.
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

/** The page while a change is being applied to it. */
interface Draft {
  readonly doc: JsonRecord;
  /** The document's widget list, or `null` if the page that arrived does not bring it. */
  readonly list: unknown[] | null;
  /**
   * Each widget by its `id`. With this an operation does not walk the list to know whether a widget
   * exists: the cost of a change follows its weight, not the square of its operations.
   */
  readonly byId: Map<string, JsonRecord>;
}

/** The draft of a page, or the `id` that the page that arrived repeats and where. */
function draftOf(
  doc: JsonRecord,
): { readonly ok: true; readonly draft: Draft } | { readonly ok: false; id: string; at: number } {
  const list = widgetsOf(doc);
  const byId = new Map<string, JsonRecord>();
  for (const [at, widget] of (list ?? []).entries()) {
    const id = idOf(widget);
    if (id === null || !isPlainRecord(widget)) continue;
    // With a repeated `id` there is no way to name a widget: no change starts from there.
    if (byId.has(id)) return { ok: false, id, at };
    byId.set(id, widget);
  }
  return { ok: true, draft: { doc, list, byId } };
}

const widgetMissing = (index: number, path: string, name: string): Step =>
  failed(changeProblem(index, path, "not_found", { kind: "widget", name }));

const noWidgetList = (index: number): Step =>
  failed(changeProblem(index, "", "path_not_found", { missing: "/widgets" }));

/** Where a widget goes: before `before`, or at the end. `null` if `before` does not exist. */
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
  // Before itself is where it already is.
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

/** Applies an operation on the draft, which changes, and delivers its inverse. */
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

// ── Reading the change ─────────────────────────────────────────────────────────────────

const isOperationKind = (value: unknown): value is PageOperationKind =>
  typeof value === "string" && PAGE_OPERATION_KINDS.some((kind) => kind === value);

/** The list of operations of the change, or what it lacks to be one. */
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

/** An operation with its shape checked, or its problems, with the path inside the operation. */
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
    // Zod discards a `__proto__` own key of the widget without warning. The widget is applied as it
    // arrived, and the page check rejects that key: nothing is silently ignored.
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

/**
 * All the operations with their shape checked, or the shape problems of all of them, up to the cap.
 */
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

// ── Applying a change ──────────────────────────────────────────────────────────────────

const WIDGET_PATH = /^\/widgets\/(0|[1-9][0-9]*)(?:\/|$)/;

/** The problem of the page that would result, with the widget's `id` if it falls inside one. */
function pageProblem(found: PageProblem, doc: JsonRecord): PageChangeProblem {
  const base = pageScope(changeProblem(null, found.path, found.reason, { ...found.params }));
  const match = WIDGET_PATH.exec(found.path);
  const id = match ? idOf(widgetsOf(doc)?.[Number(match[1])]) : null;
  return id === null ? base : { ...base, widget: id };
}

/** The change as it arrived could not be read: why and where. */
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

/** The page that arrived could not be read: why and where. */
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

/** A copy of what arrived, read up to `maximum` and no more. */
function readJson(value: unknown, maximum: number): Read {
  try {
    return { ok: true, value: cloneJson(value, { left: maximum }) };
  } catch (error) {
    if (error instanceof Unreadable) return { ok: false, error };
    throw error;
  }
}

/**
 * Applies a change to a page. `page` is the already read page (the one `validatePage` or
 * `pageDocument.parse` deliver), and it is not touched. `change` can be anything: a bad input is
 * rejected with its problems, never with an error.
 *
 * If the starting page does not validate with today's rules, only a change that fixes it goes in.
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
  // The page arrives already read, in today's version and without its number: with another number
  // on it, it would not be known in which version it is written.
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
  // The inverse undoes in the opposite order.
  inverse.reverse();

  const validation = validatePage({ ...doc, [SCHEMA_VERSION_KEY]: pageDocument.currentVersion });
  if (!validation.ok) return reject(...validation.problems.map((found) => pageProblem(found, doc)));

  // The inverse goes in through the same door as an incoming change, with the same reader: if it
  // cannot be read or does not fit, the change could not be undone, and it does not go in.
  // Measuring its weight is not enough: an intermediate step can nest more than is read, and the
  // inverse stores what was there.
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

// ── Comparing two pages ────────────────────────────────────────────────────────────────

/**
 * The differences between two objects: it goes down the objects key by key and treats each list and
 * each loose value as a single thing. The keys go in order, so that the result does not depend on
 * how the document came written.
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

/** The widgets of a page by their `id`, in their order. */
function widgetsById(page: JsonRecord): Map<string, JsonRecord> {
  const out = new Map<string, JsonRecord>();
  for (const widget of widgetsOf(page) ?? []) {
    const id = idOf(widget);
    if (id !== null && isPlainRecord(widget)) out.set(id, widget);
  }
  return out;
}

/**
 * The elements of the longest increasing subsequence. They are the widgets that are already in the
 * order they ask for: the others are the only ones that need moving.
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

  // What changes inside each widget that remains. If there are too many operations, it goes whole.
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

  // The order. The final order is walked from the last one: each widget that is missing or not in
  // its place goes right before the one that follows it, which was already placed.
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
 * The operations that lead from one page to another: applied on `from`, they give `to`. Two equal
 * pages give an empty list, and the result is always the same for the same two pages.
 *
 * With this, comparing versions and reviewing what an agent did speak the same language as editing.
 * It works for valid pages: what it delivers always fits within the cap of a change.
 */
export function diffPages(from: Page, to: Page): PageOperation[] {
  const out: PageOperation[] = [];
  try {
    diffHeader(from, to, out);
    diffNamed(from, to, out);
    diffWidgets(from, to, out);
  } catch (error) {
    // It only happens with something that did not come out of `validatePage`: it is an error of the
    // caller.
    if (error instanceof Unreadable) {
      throw new TypeError(`diffPages: ${error.reason} at ${jsonPointer(error.path)}`);
    }
    throw error;
  }
  return out;
}
