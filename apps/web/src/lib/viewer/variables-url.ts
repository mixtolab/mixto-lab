/**
 * How a page's variables travel in the web address (ADR 0178). This half writes; the one that reads
 * and checks is `variables-resolve.ts`, on the server. The browser uses it: it imports nothing at
 * runtime.
 *
 * - `v.<name>=<text>`: a value. A list repeats the parameter, in its order.
 * - `vn=<name>`: nothing chosen (`null`).
 * - `ve=<name>`: an empty list.
 * - `vd=<name>`: the page's default value. Only when writing it does not fit.
 *
 * The address the viewer writes names **all** the variables, also those that are at their default
 * value: that way whoever opens it sees the same, whatever preference they have.
 */
import type { PageVariableValue } from "@mixto/core";

export const VARIABLE_PREFIX = "v.";
export const NULL_PARAM = "vn";
export const EMPTY_LIST_PARAM = "ve";
export const DEFAULT_PARAM = "vd";

/**
 * Cap of the variables part in the address, in already encoded characters. The server receives the
 * address in the request headers, which Node limits to 16 KiB together with the cookies: with more
 * than this, a link might not open.
 */
export const VARIABLE_QUERY_MAX_CHARS = 6_000;

export interface UrlVariable {
  readonly name: string;
  readonly value: PageVariableValue;
  readonly default: PageVariableValue;
}

/** A loose value or one with parts as a text. */
function valueText(value: Exclude<PageVariableValue, null | readonly unknown[]>): string {
  if (typeof value !== "object") return String(value);
  // A date range.
  if ("days" in value) {
    const days = value.days === null ? "" : `.${value.days}`;
    return `${value.preset}${days}${value.previous ? ".prev" : ""}`;
  }
  if ("from" in value) return `${value.from}..${value.to}`;
  // A date.
  if ("preset" in value) return value.preset;
  if ("value" in value) return value.value;
  // A comparison.
  if (value.kind === "shift") return `shift.${value.amount}.${value.unit}`;
  if (value.kind === "rule") return `rule.${value.name}`;
  return value.kind;
}

type Entry = readonly [string, string];

function entries(name: string, value: PageVariableValue): readonly Entry[] {
  if (value === null) return [[NULL_PARAM, name]];
  const key = `${VARIABLE_PREFIX}${name}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return [[EMPTY_LIST_PARAM, name]];
    return value.map((item) => [key, String(item)]);
  }
  return [[key, valueText(value as Exclude<PageVariableValue, null | unknown[]>)]];
}

const written = (list: readonly Entry[]): string =>
  new URLSearchParams(list.map(([k, v]) => [k, v])).toString();

export const sameValue = (a: PageVariableValue, b: PageVariableValue): boolean =>
  sameText(a) === sameText(b);

/**
 * The text of a value with the keys of its parts in one order: the same range written by a control
 * and read from the address is one value, as for the control. The order of a list does count.
 */
const sameText = (value: PageVariableValue): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "object" && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  );

export const isVariableParam = (key: string): boolean =>
  key.startsWith(VARIABLE_PREFIX) ||
  key === NULL_PARAM ||
  key === EMPTY_LIST_PARAM ||
  key === DEFAULT_PARAM;

export interface VariableSearch {
  /** The whole query of the address, with its `?`, or `""`. */
  readonly search: string;
  /** The variables whose value did not fit: the address does not name them. */
  readonly omitted: readonly string[];
}

/**
 * The address query for these values. It keeps the parameters of `current` that are not of
 * variables. If it does not fit, it first writes as `vd` those at their default value and, if it
 * still does not fit, leaves out the longest ones and returns them in `omitted`: the caller says
 * it.
 */
export function variableSearch(
  variables: readonly UrlVariable[],
  current = "",
  maxChars = VARIABLE_QUERY_MAX_CHARS,
): VariableSearch {
  const parts = variables.map((v) => ({
    name: v.name,
    list: entries(v.name, v.value),
    isDefault: sameValue(v.value, v.default),
  }));
  const size = () => parts.reduce((total, p) => total + written(p.list).length + 1, 0);
  if (size() > maxChars) {
    for (const part of parts) {
      const short: readonly Entry[] = [[DEFAULT_PARAM, part.name]];
      if (part.isDefault && written(short).length < written(part.list).length) part.list = short;
    }
  }
  const omitted: string[] = [];
  const longest = [...parts].sort((a, b) => written(b.list).length - written(a.list).length);
  for (const part of longest) {
    if (size() <= maxChars) break;
    omitted.push(part.name);
    parts.splice(parts.indexOf(part), 1);
  }
  const kept = [...new URLSearchParams(current)].filter(([key]) => !isVariableParam(key));
  const text = written([...kept, ...parts.flatMap((p) => p.list)]);
  return { search: text === "" ? "" : `?${text}`, omitted };
}

export type ChangeSearch =
  | { readonly ok: true; readonly search: string }
  /** With these values something would stop fitting in the address: it does not navigate. */
  | { readonly ok: false };

/**
 * The address after the person changes some variables (ADR 0195). It does not let it grow: if with
 * the new values one of them does not fit, or a variable that today is in the address stops fitting,
 * the whole change is not applied and the caller says it. That way a control never takes another's
 * value out of the address without notice. A variable that already did not fit before the change
 * does not stop it.
 */
export function changeSearch(
  variables: readonly UrlVariable[],
  changes: ReadonlyMap<string, PageVariableValue>,
  current = "",
  maxChars = VARIABLE_QUERY_MAX_CHARS,
): ChangeSearch {
  const before = new Set(variableSearch(variables, current, maxChars).omitted);
  const next = variables.map((v) => {
    const value = changes.get(v.name);
    return value === undefined ? v : { ...v, value };
  });
  const target = variableSearch(next, current, maxChars);
  const lost = target.omitted.some((name) => changes.has(name) || !before.has(name));
  return lost ? { ok: false } : { ok: true, search: target.search };
}

/**
 * A value that travels to another page: that of a variable, a fixed one or a cell of the chosen
 * point.
 */
export type PassValue = PageVariableValue | readonly (string | number | boolean | null)[];

/**
 * The query with which a navigation with context opens another page (ADR 0195), ordered by name.
 * Here it is not known what type each destination variable is: the text of the value travels, and
 * the destination checks it against its type as with any address (ADR 0178). What is not named
 * comes there from the preference or the page value. If it does not fit, there is no address: a
 * half one is not sent.
 */
export function passSearch(
  pass: ReadonlyMap<string, PassValue>,
  maxChars = VARIABLE_QUERY_MAX_CHARS,
): ChangeSearch {
  const list = [...pass]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([name, value]) => {
      if (!Array.isArray(value)) return entries(name, value as PageVariableValue);
      const items = value.filter((item) => item !== null);
      return entries(name, items as PageVariableValue);
    });
  const text = written(list);
  if (text.length > maxChars) return { ok: false };
  return { ok: true, search: text === "" ? "" : `?${text}` };
}
