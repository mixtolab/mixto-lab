/**
 * Pure pieces of the editor parameters panel: which parameters the query names, how a new one of
 * each type is created and how one passes between the text of a field and the saved value.
 */
import {
  checkDatasetDefinition,
  type DatasetParameter,
  type DatasetParameterType,
  type DatasetProblem,
  datasetDefinitionSchema,
  RESERVED_PARAMETER_NAMES,
} from "@mixto/core";
import { checkCalculatedColumns } from "@mixto/core/formula";
import { textContextAt } from "./sql-autocomplete";

/** `{{name}}`, or `{{name.from}}` and `{{name.to}}` for the ends of a date range. */
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,39})(?:\.[a-z_]+)?\s*\}\}/g;

/**
 * The parameters the query names with `{{name}}` (or `{{name.from}}`), in order and without repeating. It
 * does not count what is inside a text in quotes or a comment, nor the context variables.
 */
export function referencedParameters(query: string): string[] {
  const seen = new Set<string>();
  const reserved = new Set<string>(RESERVED_PARAMETER_NAMES);
  for (const match of query.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name === undefined || reserved.has(name) || seen.has(name)) continue;
    if (textContextAt(query, match.index) !== "code") continue;
    seen.add(name);
  }
  return [...seen];
}

/** Those named in the query that the dataset does not declare yet. */
export function undeclaredParameters(
  query: string,
  declared: readonly { name: string }[],
): string[] {
  const known = new Set(declared.map((p) => p.name));
  return referencedParameters(query).filter((name) => !known.has(name));
}

/** A free name for a new parameter: `parametro`, `parametro_2`, ... */
export function freeParameterName(declared: readonly { name: string }[], base = "param"): string {
  const taken = new Set(declared.map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base}_${n}`;
    if (!taken.has(name)) return name;
  }
}

/** A new parameter of that type, with everything at its empty value. */
export function newParameter(type: DatasetParameterType, name: string): DatasetParameter {
  const common = { name, label: null, required: false };
  switch (type) {
    case "text":
      return {
        ...common,
        type,
        default: null,
        validation: { minLength: null, maxLength: null },
      };
    case "number":
      return {
        ...common,
        type,
        default: null,
        validation: { min: null, max: null, integer: false },
      };
    case "boolean":
      return { ...common, type, default: null };
    case "date":
      return { ...common, type, default: null, validation: { min: null, max: null } };
    case "date_range":
      return { ...common, type, default: null, validation: { maxDays: null }, column: null };
    case "list":
      return {
        ...common,
        type,
        itemType: "text",
        default: null,
        validation: { maxItems: null },
      };
    case "choice":
      return { ...common, type, options: [{ value: "valor", label: null }], default: null };
  }
}

/**
 * Changes the type of a parameter and keeps what does not depend on the type: name, label, whether required.
 */
export function changeParameterType(
  parameter: DatasetParameter,
  type: DatasetParameterType,
): DatasetParameter {
  if (parameter.type === type) return parameter;
  const fresh = newParameter(type, parameter.name);
  return { ...fresh, label: parameter.label, required: parameter.required };
}

// ── From the text of a field to the saved value, and back ────────────────────────────────

/** A number typed in a field, or `null` if it is empty or not a number. */
export function parseNumberText(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** A non-negative integer typed in a field, or `null`. */
export function parseCountText(text: string): number | null {
  const value = parseNumberText(text);
  return value !== null && Number.isInteger(value) && value >= 0 ? value : null;
}

/** The options of a list, one per line: `value` or `value | label`. */
export function parseOptionsText(text: string): { value: string; label: string | null }[] {
  const out: { value: string; label: string | null }[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("|");
    const value = (at === -1 ? line : line.slice(0, at)).trim();
    const label = at === -1 ? "" : line.slice(at + 1).trim();
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: label === "" ? null : label });
  }
  return out;
}

export function optionsToText(options: readonly { value: string; label: string | null }[]): string {
  return options.map((o) => (o.label === null ? o.value : `${o.value} | ${o.label}`)).join("\n");
}

/** The items of a list typed separated by commas. With `number`, what is not a number is discarded. */
export function parseListText(text: string, itemType: "text" | "number"): (string | number)[] {
  const parts = text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (itemType === "text") return parts;
  return parts.map(parseNumberText).filter((value): value is number => value !== null);
}

export function listToText(items: readonly (string | number)[]): string {
  return items.join(", ");
}

// ── The values a query is run with ───────────────────────────────────────────

/** What the person typed for a parameter on running: a text, or two dates for a range. */
export type RunInput = string | { from: string; to: string };
export type RunInputs = Record<string, RunInput>;

export interface RunParams {
  /**
   * Only the parameters with a value: empty ones are left out and the engine uses their default
   * value.
   */
  params: Record<string, unknown>;
  /** Required ones without a value or a default value. */
  missing: string[];
  /**
   * With a value, but that cannot be read: a number that is not a number, a range with a single end
   * or that ends before it starts, a list of numbers with something that is not one.
   */
  invalid: string[];
}

/** The items of a list of numbers, or `null` if any is not a number. */
function numberItems(text: string): number[] | null {
  const out: number[] = [];
  for (const part of text.split(",")) {
    if (part.trim() === "") continue;
    const value = parseNumberText(part);
    if (value === null) return null;
    out.push(value);
  }
  return out;
}

/**
 * Builds the values of a run in the shape the query engine reads (ADR 0030): a text, a number, yes
 * or no, a `YYYY-MM-DD` date, a list as an array and a date range as `{kind: "fixed", from, to}`.
 * Nothing is discarded silently: what the person typed and cannot be read is named in `invalid`,
 * and does not run.
 */
export function buildRunParams(
  parameters: readonly DatasetParameter[],
  inputs: RunInputs,
): RunParams {
  const params: Record<string, unknown> = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const p of parameters) {
    const raw = inputs[p.name];
    let value: unknown;
    let unreadable = false;
    if (raw !== undefined && typeof raw === "object") {
      if (p.type === "date_range" && (raw.from !== "" || raw.to !== "")) {
        if (raw.from === "" || raw.to === "" || raw.from > raw.to) unreadable = true;
        else value = { kind: "fixed", from: raw.from, to: raw.to };
      }
    } else if (raw !== undefined && raw.trim() !== "") {
      switch (p.type) {
        case "number": {
          const n = parseNumberText(raw);
          if (n === null) unreadable = true;
          else value = n;
          break;
        }
        case "boolean":
          value = raw === "true";
          break;
        case "list": {
          const items = p.itemType === "number" ? numberItems(raw) : parseListText(raw, "text");
          if (items === null) unreadable = true;
          else if (items.length > 0) value = items;
          break;
        }
        case "date_range":
          break;
        default:
          value = raw;
      }
    }
    if (unreadable) invalid.push(p.name);
    else if (value !== undefined) params[p.name] = value;
    else if (p.required && p.default === null) missing.push(p.name);
  }
  return { params, missing, invalid };
}

// ── The problems of the definition ──────────────────────────────────────────────────────

/** Where a schema problem is, written as `checkDatasetDefinition` writes it. */
function problemPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out === "" ? String(part) : `.${String(part)}`;
  }
  return out;
}

/**
 * Everything that prevents saving the definition, with the place of each problem: what the schema
 * rejects (a name with uppercase letters, a fixed date without a date, an option without options)
 * and what `checkDatasetDefinition` checks. That way the panel can say it next to the parameter,
 * and not just that "there are errors". What the schema rejects comes out as `invalid_name` or
 * `invalid_value`.
 */
export function definitionProblems(definition: unknown): DatasetProblem[] {
  const parsed = datasetDefinitionSchema.safeParse(definition);
  if (parsed.success) {
    return [...checkDatasetDefinition(parsed.data), ...checkCalculatedColumns(parsed.data.columns)];
  }
  return parsed.error.issues.map((issue) => ({
    path: problemPath(issue.path),
    problem: issue.path.at(-1) === "name" ? "invalid_name" : "invalid_value",
  }));
}
