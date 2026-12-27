/**
 * El documento como texto del editor: uno nuevo, cómo se escribe y la dirección que se propone
 * a partir del nombre.
 */
import { PAGE_SLUG_MAX_LENGTH, pageDocument } from "@mixto/core";
import type { DocumentObject } from "./model";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** El texto como documento, o `null` si no es un objeto JSON. */
export function parseDocument(text: string): DocumentObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** La página recién creada: con título y sin nada todavía. */
export function emptyPageDocument(title: string): DocumentObject {
  return {
    schemaVersion: pageDocument.currentVersion,
    title,
    datasets: {},
    models: {},
    variables: {},
    widgets: [],
  };
}

/** El orden en que se leen las partes. La base no guarda el orden de las claves (`jsonb`). */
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

/** El documento escrito para editarlo: con sangría y las partes en orden de lectura. */
export function writeDocument(document: unknown): string {
  return JSON.stringify(ordered(document), null, 2);
}

/** Si dos textos dicen el mismo documento, sin mirar espacios ni el orden de las claves. */
export function sameDocument(a: string, b: string): boolean {
  if (a === b) return true;
  const x = parseDocument(a);
  const y = parseDocument(b);
  return x !== null && y !== null && writeDocument(x) === writeDocument(y);
}

/**
 * La dirección que se propone a partir del nombre: sin tildes, en minúsculas y con guiones. Un
 * nombre sin letras latinas ni números no propone nada: la persona la escribe.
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

/** La dirección número `attempt` a partir de `base`: la misma, o con `-2`, `-3`, sin pasar el tope. */
export function numberedSlug(base: string, attempt: number): string {
  const suffix = attempt === 1 ? "" : `-${attempt}`;
  return `${base.slice(0, PAGE_SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}
