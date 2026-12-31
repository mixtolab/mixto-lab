/**
 * Editor autocomplete from the JSON schema of the page document (ADR 0151) and the option schemas
 * of each widget type (ADR 0157). On top of that go the names that are only known by looking at the
 * document: datasets, columns, variables, widgets and types.
 */
import { isRecord } from "./document";
import type { CursorContext } from "./json-tree";
import type { EditorDataset, EditorWidgetType } from "./model";

export interface Suggestion {
  /** What is shown. */
  readonly label: string;
  /** What is typed, already as JSON. */
  readonly insert: string;
  readonly kind: "key" | "value";
}

export interface CompletionSources {
  readonly pageSchema: unknown;
  readonly widgets: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
}

type Schema = Record<string, unknown>;

const record = (value: unknown): Schema => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The branches of a schema: follows `$ref` and opens `anyOf`, `oneOf` and `allOf`. */
function branches(schema: unknown, root: Schema, depth = 0): Schema[] {
  if (!isRecord(schema) || depth > 24) return [];
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.replace(/^#\/(\$defs|definitions)\//, "");
    if (schema.$ref === "#") return branches(root, root, depth + 1);
    return branches(record(root.$defs ?? root.definitions)[name], root, depth + 1);
  }
  const options = [...list(schema.anyOf), ...list(schema.oneOf), ...list(schema.allOf)];
  if (options.length > 0) return options.flatMap((s) => branches(s, root, depth + 1));
  return [schema];
}

/**
 * Discards the branches that what is already typed contradicts: `{"type":"text",…}` is not a range.
 */
function fitting(candidates: Schema[], value: unknown, root: Schema): Schema[] {
  if (!isRecord(value)) return candidates;
  // Where a value is a text or an object, an object already typed is not the text.
  const objects = candidates.filter((c) => typeof c.type !== "string" || c.type === "object");
  const fit = objects.filter((candidate) =>
    Object.entries(record(candidate.properties)).every(([key, property]) => {
      if (!Object.hasOwn(value, key)) return true;
      const options = branches(property, root);
      const allowed = options.flatMap((o) => ("const" in o ? [o.const] : list(o.enum)));
      const closed = options.length > 0 && options.every((o) => "const" in o || "enum" in o);
      return !closed || allowed.includes(value[key]);
    }),
  );
  if (fit.length > 0) return fit;
  return objects.length > 0 ? objects : candidates;
}

interface Located {
  readonly schemas: Schema[];
  readonly root: Schema;
}

function locate(
  sources: CompletionSources,
  document: unknown,
  path: readonly (string | number)[],
): Located {
  let root = record(sources.pageSchema);
  let value = document;
  let schemas = fitting(branches(root, root), value, root);
  for (const [i, part] of path.entries()) {
    value = isRecord(value) || Array.isArray(value) ? Reflect.get(value, part) : undefined;
    // A widget's options are described by its type, not by the page document.
    if (i === 2 && part === "options" && path[0] === "widgets") {
      const type = record(record(list(record(document).widgets)[Number(path[1])])).type;
      root = record(sources.widgets.find((w) => w.type === type)?.optionSchema);
      schemas = fitting(branches(root, root), value, root);
      continue;
    }
    const next = schemas.flatMap((schema) => {
      if (typeof part === "number") return branches(schema.items, root);
      const properties = record(schema.properties);
      if (Object.hasOwn(properties, part)) return branches(properties[part], root);
      return branches(schema.additionalProperties, root);
    });
    schemas = fitting(next, value, root);
  }
  return { schemas, root };
}

const quote = (text: string) => JSON.stringify(text);

/** The widget the cursor is in and the dataset it uses. */
function datasetAt(
  sources: CompletionSources,
  document: unknown,
  path: readonly (string | number)[],
) {
  if (path[0] !== "widgets") return undefined;
  const widget = record(list(record(document).widgets)[Number(path[1])]);
  const alias = record(widget.data).dataset;
  const id = record(record(record(document).datasets)[String(alias)]).id;
  return sources.datasets.find((d) => d.id === String(id).toLowerCase());
}

/** The names that come from the document and the data, according to where the cursor is. */
function names(
  sources: CompletionSources,
  document: unknown,
  path: readonly (string | number)[],
): string[] {
  const doc = record(document);
  const last = path.at(-1);
  const parent = path.at(-2);
  if (path[0] === "datasets" && last === "id") return sources.datasets.map((d) => d.id);
  if (path[0] !== "widgets") return [];
  if (path.length === 3 && last === "type") return sources.widgets.map((w) => w.type);
  if (last === "dataset") return Object.keys(record(doc.datasets));
  if (last === "widget" && parent === "parent") {
    return list(doc.widgets).map((w) => String(record(w).id));
  }
  if (last === "variable" || (last === "name" && path.includes("params"))) {
    return Object.keys(record(doc.variables));
  }
  if (path.includes("variables") && typeof last === "number") {
    return Object.keys(record(doc.variables));
  }
  const inColumns =
    (parent === "groupBy" && typeof last === "number") ||
    (last === "field" &&
      (path.includes("measures") || path.includes("filters") || path.includes("groupBy")));
  const inOutput =
    (path.includes("slots") && typeof last === "number") ||
    (last === "field" && (path.includes("sort") || path.includes("options")));
  if (!inColumns && !inOutput) return [];
  const columns = datasetAt(sources, document, path)?.columns.map((c) => c.name) ?? [];
  if (!inOutput) return columns;
  const shape = record(record(record(list(doc.widgets)[Number(path[1])]).data).shape);
  const made = [...list(shape.measures), ...list(shape.calculated)].map((m) =>
    String(record(m).name),
  );
  // A grouping column goes by its name, or by the `field` of one grouped by a level.
  const grouped = list(shape.groupBy).map((entry) =>
    String(typeof entry === "string" ? entry : record(entry).field),
  );
  return shape.measures || shape.groupBy ? [...grouped, ...made] : columns;
}

/** What can be typed where the cursor is. */
export function suggest(
  sources: CompletionSources,
  document: unknown,
  context: CursorContext,
): Suggestion[] {
  const { path, position } = context;
  const { schemas, root } = locate(sources, document, path);
  if (position === "key") {
    const taken = new Set(context.keys);
    const keys = new Set(schemas.flatMap((s) => Object.keys(record(s.properties))));
    return [...keys]
      .filter((key) => !taken.has(key))
      .map((key) => ({ label: key, insert: `${quote(key)}: `, kind: "key" as const }));
  }
  const values = new Map<string, Suggestion>();
  const add = (value: unknown) => {
    const insert = JSON.stringify(value);
    values.set(insert, { label: String(value), insert, kind: "value" });
  };
  for (const name of names(sources, document, path)) add(name);
  if (values.size === 0) {
    for (const schema of schemas.flatMap((s) => branches(s, root))) {
      if ("const" in schema) add(schema.const);
      else if (Array.isArray(schema.enum)) schema.enum.forEach(add);
      else if (schema.type === "boolean") [true, false].forEach(add);
      else if (schema.type === "null") add(null);
    }
  }
  return [...values.values()];
}
