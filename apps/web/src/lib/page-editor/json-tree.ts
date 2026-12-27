/**
 * Lectura tolerante de un texto JSON con sus posiciones. El editor la usa para dos cosas: llevar al
 * campo que la validación señala (un JSON Pointer) y saber dónde está el cursor para completar. A
 * medio escribir el texto no es JSON válido, así que lee lo que puede y nunca lanza. Cada vuelta
 * avanza al menos un carácter.
 */

export type JsonNode =
  | { kind: "object"; from: number; to: number; closed: boolean; entries: JsonEntry[] }
  | { kind: "array"; from: number; to: number; closed: boolean; items: JsonNode[] }
  | {
      kind: "scalar";
      from: number;
      to: number;
      value: string | number | boolean | null | undefined;
    };

export interface JsonEntry {
  key: string;
  keyFrom: number;
  keyTo: number;
  /** Donde están los dos puntos; `null` si todavía no se escribieron. */
  colon: number | null;
  value: JsonNode | null;
}

/** Más hondo que esto no se lee: ningún documento válido llega (`PAGE_MAX_DEPTH` es 32). */
const MAX_DEPTH = 64;

export function readJson(text: string): JsonNode | null {
  let i = 0;
  const length = text.length;
  const space = () => {
    while (i < length && /\s/.test(text.charAt(i))) i += 1;
  };

  /** Un texto entre comillas. Sin cerrar, termina en el fin de la línea. */
  const quoted = (): { value: string; from: number; to: number } => {
    const from = i;
    i += 1;
    while (i < length && text[i] !== '"' && text[i] !== "\n") {
      i += text[i] === "\\" && i + 1 < length ? 2 : 1;
    }
    const closed = text[i] === '"';
    const raw = text.slice(from + 1, i);
    if (closed) i += 1;
    let value = raw;
    try {
      value = JSON.parse(`"${raw}"`) as string;
    } catch {
      // A medio escribir: se usa tal cual.
    }
    return { value, from, to: i };
  };

  const value = (depth: number): JsonNode | null => {
    space();
    if (i >= length || depth > MAX_DEPTH) return null;
    const c = text[i];
    if (c === "{") return object(depth);
    if (c === "[") return array(depth);
    if (c === '"') {
      const s = quoted();
      return { kind: "scalar", from: s.from, to: s.to, value: s.value };
    }
    const from = i;
    while (i < length && /[^\s,:[\]{}"]/.test(text.charAt(i))) i += 1;
    if (i === from) return null;
    const word = text.slice(from, i);
    let parsed: number | boolean | null | undefined;
    if (word === "true") parsed = true;
    else if (word === "false") parsed = false;
    else if (word === "null") parsed = null;
    else parsed = Number.isFinite(Number(word)) ? Number(word) : undefined;
    return { kind: "scalar", from, to: i, value: parsed };
  };

  const object = (depth: number): JsonNode => {
    const from = i;
    const entries: JsonEntry[] = [];
    i += 1;
    let closed = false;
    while (i < length) {
      space();
      if (text[i] === "}") {
        i += 1;
        closed = true;
        break;
      }
      // Un corchete suelto cierra a quien lo abrió, no a este objeto.
      if (text[i] === "]") break;
      if (text[i] !== '"') {
        i += 1;
        continue;
      }
      const key = quoted();
      const entry: JsonEntry = {
        key: key.value,
        keyFrom: key.from,
        keyTo: key.to,
        colon: null,
        value: null,
      };
      entries.push(entry);
      space();
      if (text[i] === ":") {
        entry.colon = i;
        i += 1;
        space();
        // Si lo que sigue es otra clave en la línea de abajo, a esta le falta el valor.
        if (!/["][^"\n]*"\s*:/y.test(text.slice(i))) entry.value = value(depth + 1);
      }
    }
    return { kind: "object", from, to: i, closed, entries };
  };

  const array = (depth: number): JsonNode => {
    const from = i;
    const items: JsonNode[] = [];
    i += 1;
    let closed = false;
    while (i < length) {
      space();
      if (text[i] === "]") {
        i += 1;
        closed = true;
        break;
      }
      if (text[i] === "}") break;
      const item = value(depth + 1);
      if (item) items.push(item);
      else i += 1;
    }
    return { kind: "array", from, to: i, closed, items };
  };

  return value(0);
}

const unescapePointer = (part: string) => part.replaceAll("~1", "/").replaceAll("~0", "~");

/**
 * Dónde está en el texto lo que nombra un JSON Pointer: la clave y su valor. Si la ruta no está (un
 * campo que falta), lo más cercano que sí está.
 */
export function rangeOfPointer(text: string, pointer: string): { from: number; to: number } {
  let node = readJson(text);
  let found = { from: 0, to: 0 };
  if (node === null) return found;
  const parts = pointer === "" ? [] : pointer.slice(1).split("/").map(unescapePointer);
  for (const part of parts) {
    if (node?.kind === "object") {
      const entry: JsonEntry | undefined = node.entries.findLast((e) => e.key === part);
      if (!entry) break;
      found = { from: entry.keyFrom, to: entry.value?.to ?? entry.keyTo };
      node = entry.value;
    } else if (node?.kind === "array") {
      const item: JsonNode | undefined = node.items[Number(part)];
      if (!item) break;
      found = { from: item.from, to: item.to };
      node = item;
    } else break;
  }
  return found;
}

export interface CursorContext {
  /** La ruta hasta el objeto o la lista que contiene el cursor, más la clave o el índice. */
  readonly path: readonly (string | number)[];
  /** Si ahí va una clave o un valor. */
  readonly position: "key" | "value";
  /** Las claves que el objeto ya tiene, sin contar la que se está escribiendo. */
  readonly keys: readonly string[];
  /** Lo que se reemplaza al elegir: el texto a medio escribir, con sus comillas. */
  readonly from: number;
  readonly to: number;
}

const WORD = /[\w.-]/;

function wordAround(text: string, at: number): { from: number; to: number } {
  let from = at;
  while (from > 0 && WORD.test(text.charAt(from - 1))) from -= 1;
  return { from, to: at };
}

/** El cursor está escribiendo dentro de este valor (no pegado por fuera de él). */
function inside(text: string, node: JsonNode, at: number): boolean {
  if (at <= node.from) return false;
  if (node.kind === "scalar") {
    const quoted = text[node.from] === '"';
    const closed = quoted && node.to - node.from > 1 && text[node.to - 1] === '"';
    return quoted ? (closed ? at < node.to : at <= node.to) : at <= node.to;
  }
  return node.closed ? at < node.to : at <= node.to;
}

/** Qué se puede escribir donde está el cursor, o `null` si está fuera del documento. */
export function cursorContext(text: string, at: number): CursorContext | null {
  let node = readJson(text);
  if (node === null || node.kind === "scalar" || !inside(text, node, at)) return null;
  const path: (string | number)[] = [];
  for (;;) {
    if (node.kind === "object") {
      const entries: JsonEntry[] = node.entries;
      const typing = entries.find((e) => at > e.keyFrom && at < e.keyTo);
      const keys = entries.filter((e) => e !== typing).map((e) => e.key);
      if (typing) return { path, position: "key", keys, from: typing.keyFrom, to: typing.keyTo };
      const before = entries.findLast((e) => e.keyTo <= at);
      if (before && before.colon !== null && before.colon < at) {
        const value: JsonNode | null = before.value;
        if (value && inside(text, value, at)) {
          path.push(before.key);
          if (value.kind !== "scalar") {
            node = value;
            continue;
          }
          return { path, position: "value", keys: [], from: value.from, to: value.to };
        }
        if (!value || value.from >= at) {
          const word = wordAround(text, at);
          return { path: [...path, before.key], position: "value", keys: [], ...word };
        }
      }
      return { path, position: "key", keys, ...wordAround(text, at) };
    }
    if (node.kind === "array") {
      const items: JsonNode[] = node.items;
      const index = items.findIndex((item) => inside(text, item, at));
      const item: JsonNode | undefined = items[index];
      if (item) {
        path.push(index);
        if (item.kind !== "scalar") {
          node = item;
          continue;
        }
        return { path, position: "value", keys: [], from: item.from, to: item.to };
      }
      path.push(items.filter((i) => i.to <= at).length);
      return { path, position: "value", keys: [], ...wordAround(text, at) };
    }
    return null;
  }
}

/** Lo que se alcanza a leer de un texto a medio escribir, como valor llano. */
export function valueOfNode(node: JsonNode | null): unknown {
  if (node === null) return undefined;
  if (node.kind === "scalar") return node.value;
  if (node.kind === "array") return node.items.map(valueOfNode);
  return Object.fromEntries(node.entries.map((e) => [e.key, valueOfNode(e.value)]));
}
