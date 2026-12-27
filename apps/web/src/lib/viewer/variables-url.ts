/**
 * Cómo viajan las variables de una página en la dirección web (ADR 0178). Esta mitad escribe; la
 * que lee y revisa es `variables-resolve.ts`, en el servidor. La usa el navegador: no importa
 * nada en ejecución.
 *
 * - `v.<nombre>=<texto>`: un valor. Una lista repite el parámetro, en su orden.
 * - `vn=<nombre>`: nada elegido (`null`).
 * - `ve=<nombre>`: una lista vacía.
 * - `vd=<nombre>`: el valor por defecto de la página. Solo cuando escribirlo no cabe.
 *
 * La dirección que escribe el visor nombra **todas** las variables, también las que están en su
 * valor por defecto: así quien la abre ve lo mismo, tenga la preferencia que tenga.
 */
import type { PageVariableValue } from "@mixto/core";

export const VARIABLE_PREFIX = "v.";
export const NULL_PARAM = "vn";
export const EMPTY_LIST_PARAM = "ve";
export const DEFAULT_PARAM = "vd";

/**
 * Tope de la parte de las variables en la dirección, en caracteres ya codificados. El servidor
 * recibe la dirección en las cabeceras de la petición, que Node limita a 16 KiB junto con las
 * cookies: con más que esto, un enlace podría no abrir.
 */
export const VARIABLE_QUERY_MAX_CHARS = 6_000;

export interface UrlVariable {
  readonly name: string;
  readonly value: PageVariableValue;
  readonly default: PageVariableValue;
}

/** Un valor suelto o con partes como un texto. */
function valueText(value: Exclude<PageVariableValue, null | readonly unknown[]>): string {
  if (typeof value !== "object") return String(value);
  // Un rango de fechas.
  if ("days" in value) {
    const days = value.days === null ? "" : `.${value.days}`;
    return `${value.preset}${days}${value.previous ? ".prev" : ""}`;
  }
  if ("from" in value) return `${value.from}..${value.to}`;
  // Una fecha.
  if ("preset" in value) return value.preset;
  if ("value" in value) return value.value;
  // Una comparación.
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
  JSON.stringify(a) === JSON.stringify(b);

export const isVariableParam = (key: string): boolean =>
  key.startsWith(VARIABLE_PREFIX) ||
  key === NULL_PARAM ||
  key === EMPTY_LIST_PARAM ||
  key === DEFAULT_PARAM;

export interface VariableSearch {
  /** La consulta entera de la dirección, con su `?`, o `""`. */
  readonly search: string;
  /** Las variables cuyo valor no cupo: la dirección no las nombra. */
  readonly omitted: readonly string[];
}

/**
 * La consulta de la dirección para estos valores. Conserva los parámetros de `current` que no son
 * de variables. Si no cabe, primero escribe como `vd` las que están en su valor por defecto y, si
 * aún no cabe, deja fuera las más largas y las devuelve en `omitted`: quien llama lo dice.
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
  /** Con estos valores algo dejaría de caber en la dirección: no se navega. */
  | { readonly ok: false };

/**
 * La dirección después de que la persona cambia unas variables (ADR 0195). No deja crecer: si con
 * los valores nuevos no cabe uno de ellos, o deja de caber una variable que hoy sí está en la
 * dirección, el cambio entero no se aplica y quien llama lo dice. Así un control nunca saca de la
 * dirección, sin aviso, el valor de otro. Una variable que ya no cabía antes del cambio no lo frena.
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

/** Un valor que viaja a otra página: el de una variable, uno fijo o una celda del punto elegido. */
export type PassValue = PageVariableValue | readonly (string | number | boolean | null)[];

/**
 * La consulta con que una navegación con contexto abre otra página (ADR 0195), ordenada por nombre.
 * Aquí no se sabe de qué tipo es cada variable del destino: viaja el texto del valor, y el destino
 * lo revisa contra su tipo como a cualquier dirección (ADR 0178). Lo que no se nombra sale allá de
 * la preferencia o del valor de la página. Si no cabe, no hay dirección: no se manda una a medias.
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
