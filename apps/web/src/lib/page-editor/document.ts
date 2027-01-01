/**
 * The document as editor text: a new one, how it is written and the address proposed from the name.
 */
import { PAGE_NAME_PATTERN, PAGE_SLUG_MAX_LENGTH, pageDocument, sameJson } from "@mixto/core";
import type { DocumentObject } from "./model";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A valid document name from any text. */
export function nameFrom(text: string, fallback: string): string {
  const clean = text
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .slice(0, 36)
    .replace(/_+$/, "");
  return PAGE_NAME_PATTERN.test(clean) ? clean : fallback;
}

/** The text as a document, or `null` if it is not a JSON object. */
export function parseDocument(text: string): DocumentObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** The just created page: with a title and nothing yet. */
export function emptyPageDocument(title: string): DocumentObject {
  return {
    schemaVersion: pageDocument.currentVersion,
    title,
    datasets: {},
    models: {},
    measures: {},
    variables: {},
    widgets: [],
  };
}

/**
 * Leaves a page in today's version, after writing in it something an earlier one does not have. What
 * each version added to the root starts empty, as on reading it (`pageDocument`).
 */
export function toCurrentVersion(page: Record<string, unknown>): void {
  page.models ??= {};
  page.measures ??= {};
  page.schemaVersion = pageDocument.currentVersion;
}

/** The order the parts are read in. The database does not keep the key order (`jsonb`). */
const KEY_ORDER = [
  "schemaVersion",
  "id",
  "type",
  "typeVersion",
  "title",
  "description",
  "icon",
  "settings",
  "datasets",
  "models",
  "measures",
  "variables",
  "widgets",
  "layout",
  "parent",
  "phone",
  "tablet",
  "desktop",
  "x",
  "y",
  "w",
  "h",
  "data",
  "modelData",
  "dataset",
  "model",
  "measures",
  "by",
  "filters",
  "params",
  "shape",
  "slots",
  "options",
  "visibleWhen",
  "interactions",
  "kind",
  "name",
  "agg",
  "field",
];

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (!isRecord(value)) return value;
  const rank = (key: string) => {
    const i = KEY_ORDER.indexOf(key);
    return i === -1 ? KEY_ORDER.length : i;
  };
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => rank(a) - rank(b))
      .map((key) => [key, ordered(value[key])]),
  );
}

/** The document written to be edited: indented and with the parts in reading order. */
export function writeDocument(document: unknown): string {
  return JSON.stringify(ordered(document), null, 2);
}

/** Whether two texts say the same document, without looking at spaces or key order. */
export function sameDocument(a: string, b: string): boolean {
  if (a === b) return true;
  const x = parseDocument(a);
  const y = parseDocument(b);
  return x !== null && y !== null && sameJson(x, y);
}

/**
 * The address proposed from the name: without accents, in lowercase and with hyphens. A name
 * without Latin letters or numbers proposes nothing: the person types it.
 */
export function slugFromName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, PAGE_SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
}

/**
 * The address number `attempt` from `base`: the same, or with `-2`, `-3`, without going past the cap.
 */
export function numberedSlug(base: string, attempt: number): string {
  const suffix = attempt === 1 ? "" : `-${attempt}`;
  return `${base.slice(0, PAGE_SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}
