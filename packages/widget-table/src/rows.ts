/**
 * Lo que la tabla hace con sus filas sin dibujar nada: ordenarlas, agruparlas, partirlas en
 * páginas y decidir cuáles se ven (ADR 0191). Todo trabaja con índices sobre las filas como
 * llegaron: con 100.000 filas no se copia ninguna ni se arma un objeto por fila.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import type { ColumnOptions, MarkIcon, MarkTone, Rule, RuleTone } from "./options";

export type SortDirection = "ascending" | "descending";
export interface Sort {
  /** El lugar de la columna en el resultado. */
  readonly column: number;
  readonly direction: SortDirection;
}

const NUMERIC_TYPES: ReadonlySet<string> = new Set(["integer", "decimal", "float"]);
export const isNumeric = (column: WidgetColumn | undefined): boolean =>
  column !== undefined && NUMERIC_TYPES.has(column.type);

/**
 * El número de una celda, solo para comparar y medir (nunca para escribirlo: eso lo hace la
 * función de formato con el valor como llegó). Lo que no es número da `NaN`.
 */
export function numeric(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== "string" || value.trim() === "") return Number.NaN;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

const DECIMAL = /^([+-]?)(\d*)\.?(\d*)$/;

/**
 * Compara dos números escritos como texto decimal sin pasar por `Number`: dos cifras de más de 15
 * dígitos que `Number` deja iguales siguen teniendo orden. Lo que no es un decimal llano (una
 * notación con exponente) se compara como texto.
 */
export function compareDecimalText(a: string, b: string): number {
  const x = DECIMAL.exec(a.trim());
  const y = DECIMAL.exec(b.trim());
  if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
  const parts = (found: RegExpExecArray) => {
    const whole = (found[2] ?? "").replace(/^0+/, "");
    const fraction = (found[3] ?? "").replace(/0+$/, "");
    const zero = whole === "" && fraction === "";
    return { negative: found[1] === "-" && !zero, whole, fraction };
  };
  const p = parts(x);
  const q = parts(y);
  if (p.negative !== q.negative) return p.negative ? -1 : 1;
  const magnitude =
    p.whole.length !== q.whole.length
      ? p.whole.length - q.whole.length
      : p.whole !== q.whole
        ? p.whole < q.whole
          ? -1
          : 1
        : p.fraction === q.fraction
          ? 0
          : p.fraction < q.fraction
            ? -1
            : 1;
  return p.negative ? -magnitude : magnitude;
}

export const isMissing = (value: unknown) => value === null || value === undefined || value === "";

/** En qué idioma se ordena el texto: el del espacio, no según cómo se escriben los números. */
export function sortLocaleOf(environment: {
  readonly locale: string;
  readonly language?: string | undefined;
}): string {
  return environment.language ?? environment.locale;
}

/**
 * El orden de las filas `among` por una columna, como índices. Lo que falta va siempre al final,
 * suba o baje el orden; dos filas iguales quedan como llegaron. Los números se ordenan por su
 * valor (y, si `Number` no los distingue, por su texto decimal); las fechas llegan en ISO y se
 * ordenan como texto; el texto, con las reglas del idioma del espacio.
 */
export function sortRows(
  rows: readonly (readonly unknown[])[],
  column: WidgetColumn | undefined,
  sort: Sort,
  locale: string,
  among?: Uint32Array,
): Uint32Array {
  const order = among ? among.slice() : Uint32Array.from({ length: rows.length }, (_, i) => i);
  const at = sort.column;
  const sign = sort.direction === "ascending" ? 1 : -1;
  const missing = new Uint8Array(rows.length);
  for (const i of order) missing[i] = isMissing(rows[i]?.[at]) ? 1 : 0;
  let compare: (a: number, b: number) => number;
  if (isNumeric(column)) {
    const keys = new Float64Array(rows.length);
    for (const i of order) {
      keys[i] = numeric(rows[i]?.[at]);
      if (Number.isNaN(keys[i])) missing[i] = 1;
    }
    compare = (a, b) => {
      const difference = (keys[a] ?? 0) - (keys[b] ?? 0);
      if (difference !== 0) return difference;
      const x = rows[a]?.[at];
      const y = rows[b]?.[at];
      return typeof x === "string" && typeof y === "string" && x !== y
        ? compareDecimalText(x, y)
        : 0;
    };
  } else if (column?.type === "text") {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    compare = (a, b) => collator.compare(String(rows[a]?.[at]), String(rows[b]?.[at]));
  } else {
    compare = (a, b) => {
      const x = rows[a]?.[at];
      const y = rows[b]?.[at];
      if (typeof x === "boolean" && typeof y === "boolean") return Number(x) - Number(y);
      const s = String(x);
      const u = String(y);
      return s < u ? -1 : s > u ? 1 : 0;
    };
  }
  return order.sort((a, b) => {
    const gone = (missing[a] ?? 0) - (missing[b] ?? 0);
    if (gone !== 0) return gone;
    return sign * compare(a, b) || a - b;
  });
}

/** Lo que se sabe de una columna mirando todas sus filas una vez. */
export interface ColumnStats {
  /** La fila con el número de mayor tamaño, y ese tamaño. -1 y 0 si la columna no tiene números. */
  readonly widestNumber: number;
  readonly maxAbs: number;
  /** La fila con el texto más largo, o -1. */
  readonly longestText: number;
}

/** Una pasada por la columna: la base de las barras y las filas que fijan el ancho de la columna. */
export function columnStats(
  rows: readonly (readonly unknown[])[],
  at: number,
  asNumber: boolean,
): ColumnStats {
  let widestNumber = -1;
  let maxAbs = 0;
  let longestText = -1;
  let longest = -1;
  for (let i = 0; i < rows.length; i += 1) {
    const value = rows[i]?.[at];
    if (isMissing(value)) continue;
    const length = typeof value === "string" ? value.length : String(value).length;
    if (length > longest) {
      longest = length;
      longestText = i;
    }
    if (!asNumber) continue;
    const size = Math.abs(numeric(value));
    if (size > maxAbs || (widestNumber < 0 && size === 0)) {
      maxAbs = size;
      widestNumber = i;
    }
  }
  return { widestNumber, maxAbs, longestText };
}

/** El tono de la primera regla que el valor cumple, o `null`. */
export function ruleTone(rules: readonly Rule[], value: unknown): RuleTone | null {
  if (rules.length === 0) return null;
  const number = numeric(value);
  if (Number.isNaN(number)) return null;
  for (const rule of rules) {
    const met =
      rule.when === "above"
        ? number > rule.value
        : rule.when === "atLeast"
          ? number >= rule.value
          : rule.when === "below"
            ? number < rule.value
            : number <= rule.value;
    if (met) return rule.tone;
  }
  return null;
}

/**
 * Cómo se ve un valor de una columna de estados: lo que la página dice para ese valor exacto y, si
 * no lo nombra, el tono de sus reglas. Nada sale del nombre de la columna ni de lo que diga el texto.
 */
export function markOf(
  column: Pick<ColumnOptions, "marks" | "rules">,
  value: unknown,
): { readonly tone: MarkTone; readonly icon: MarkIcon } {
  const key = isMissing(value) ? "" : String(value);
  const mark = column.marks.find((entry) => entry.value === key);
  if (mark) return mark;
  return { tone: ruleTone(column.rules, value) ?? "neutral", icon: "dot" };
}

/** La dirección de un enlace si es segura de abrir (http o https), o `null`. */
export function safeLink(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// ── El total de unas filas ────────────────────────────────────────────────────────────

/** Cómo se juntan algunas filas de una columna para que digan lo mismo que el total del servidor. */
export type Combine = "sum" | "min" | "max";

/**
 * Cómo calcular aquí el total de algunas filas (ADR 0243), según cómo sale el total del servidor y
 * cómo sale la columna. `null`: no se puede (un promedio, un conteo de distintos, o una columna
 * que no dice de dónde sale), y la tabla no inventa un número.
 */
export function combineOf(total: WidgetColumn["agg"], column: WidgetColumn["agg"]): Combine | null {
  if (total === "sum") return column === "value" || column === "sum" ? "sum" : null;
  if (total === "count" || total === "count_rows") {
    return column === "count" || column === "count_rows" ? "sum" : null;
  }
  if (total === "min" || total === "max") {
    return column === "value" || column === total ? total : null;
  }
  return null;
}

/**
 * El total de las filas marcadas en `mask` (todas las que `among` nombra, sin ella): `null` si
 * ninguna tiene valor, y `undefined` si algo que no es un número impide calcularlo.
 */
export function combineRows(
  rows: readonly (readonly unknown[])[],
  at: number,
  how: Combine,
  among: Uint32Array | null,
  mask: Uint8Array | null,
): number | null | undefined {
  let total: number | null = null;
  const size = among ? among.length : rows.length;
  for (let i = 0; i < size; i += 1) {
    const row = among ? (among[i] ?? 0) : i;
    if (mask && mask[row] !== 1) continue;
    const value = rows[row]?.[at];
    if (isMissing(value)) continue;
    const number = numeric(value);
    if (Number.isNaN(number)) return undefined;
    if (total === null) total = number;
    else if (how === "sum") total += number;
    else total = how === "min" ? Math.min(total, number) : Math.max(total, number);
  }
  return total;
}

// ── Grupos ───────────────────────────────────────────────────────────────────────────

export interface Group {
  /** La llave como texto: lo que junta las filas. */
  readonly key: string;
  /** El valor de la llave como llegó, para escribirlo. */
  readonly value: unknown;
  /** Su fila en la forma `groups` (los subtotales), o -1 si esa forma no la trae. */
  readonly summary: number;
  /** Sus filas en la forma principal, en el orden en que llegaron. */
  readonly rows: Uint32Array;
}

const keyOf = (value: unknown) => (isMissing(value) ? "" : String(value));

/**
 * Las filas de la forma principal, juntas por el valor de su columna llave. Los grupos van en el
 * orden de la forma `groups`; una llave que esa forma no trae queda al final, con sus filas y sin
 * subtotales: ninguna fila se pierde.
 */
export function groupRows(
  rows: readonly (readonly unknown[])[],
  keyAt: number,
  summary: WidgetResult,
  summaryKeyAt: number,
): Group[] {
  const members = new Map<string, number[]>();
  const sample = new Map<string, unknown>();
  for (let i = 0; i < rows.length; i += 1) {
    const value = rows[i]?.[keyAt];
    const key = keyOf(value);
    const list = members.get(key);
    if (list) list.push(i);
    else {
      members.set(key, [i]);
      sample.set(key, value);
    }
  }
  const groups: Group[] = [];
  const seen = new Set<string>();
  summary.rows.forEach((row, i) => {
    const key = keyOf(row[summaryKeyAt]);
    if (seen.has(key)) return;
    seen.add(key);
    groups.push({
      key,
      value: row[summaryKeyAt],
      summary: i,
      rows: Uint32Array.from(members.get(key) ?? []),
    });
  });
  for (const [key, list] of members) {
    if (!seen.has(key))
      groups.push({ key, value: sample.get(key), summary: -1, rows: Uint32Array.from(list) });
  }
  return groups;
}

/**
 * Lo que se dibuja, en orden: un número de 0 en adelante es una fila de la forma principal; uno
 * negativo, el encabezado del grupo `-(n + 1)`.
 */
export function groupEntries(
  groups: readonly Group[],
  order: readonly number[],
  open: ReadonlySet<string>,
  sorted: (rows: Uint32Array) => Uint32Array,
): Int32Array {
  // Se cuenta lo que `order` nombra: un orden que deja un grupo fuera no deja entradas vacías.
  let size = 0;
  for (const g of order) {
    const group = groups[g];
    if (group) size += 1 + (open.has(group.key) ? group.rows.length : 0);
  }
  const entries = new Int32Array(size);
  let at = 0;
  for (const g of order) {
    const group = groups[g];
    if (!group) continue;
    entries[at] = -(g + 1);
    at += 1;
    if (!open.has(group.key)) continue;
    entries.set(sorted(group.rows), at);
    at += group.rows.length;
  }
  return entries;
}

// ── Páginas y ventana ────────────────────────────────────────────────────────────────

/**
 * Las filas que caben en un tramo con desplazamiento. Una caja no puede medir cualquier alto: el
 * navegador tiene un tope, y pasado ese tope las últimas filas no se alcanzan. Con este tope de
 * filas el recorrido `tabla-100k` llega a la última (ADR 0191). Con más filas, la tabla sigue en
 * el tramo siguiente.
 */
export const MAX_WINDOW_ROWS = 100_000;
/** Filas de margen que se dibujan arriba y abajo de lo que se ve. */
export const OVERSCAN = 12;
/** Cada cuántas filas de desplazamiento se vuelve a dibujar: la mitad del margen. */
export const WINDOW_STEP = 6;
/** Las filas que se dibujan antes de saber cuánto mide la zona visible. */
export const FIRST_PAINT_ROWS = 40;

/** El tramo `page` (desde 1) de `total` filas: de qué fila a qué fila va. */
export function pageSlice(total: number, pageSize: number, page: number) {
  const size = Math.max(1, Math.trunc(pageSize));
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  const from = (current - 1) * size;
  return { page: current, pageCount, from, to: Math.min(total, from + size) };
}

/**
 * Qué filas de un tramo se dibujan según cuánto se desplazó. Todo va en filas: `first` es la
 * primera que se ve y `visible`, cuántas caben. El inicio se mueve de a `WINDOW_STEP` filas, así
 * un desplazamiento corto no vuelve a dibujar.
 */
export function rowWindow(total: number, first: number, visible: number) {
  const top = Math.min(Math.max(0, Math.trunc(first) || 0), Math.max(0, total - 1));
  const snapped = top - (top % WINDOW_STEP);
  const start = Math.max(0, snapped - OVERSCAN);
  const end = Math.min(total, snapped + WINDOW_STEP + Math.max(1, Math.ceil(visible)) + OVERSCAN);
  return { start, end: Math.max(start, end) };
}
