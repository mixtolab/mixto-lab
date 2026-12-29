/**
 * Tolerant reading of a JSON text with its positions. The editor uses it for two things: taking to
 * the field the validation points at (a JSON Pointer) and knowing where the cursor is to complete.
 * Half-written, the text is not valid JSON, so it reads what it can and never throws. Each turn
 * advances at least one character.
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
  /** Where the colon is; `null` if not typed yet. */
  colon: number | null;
  value: JsonNode | null;
}

/** Deeper than this is not read: no valid document gets there (`PAGE_MAX_DEPTH` is 32). */
const MAX_DEPTH = 64;

export function readJson(text: string): JsonNode | null {
  let i = 0;
  const length = text.length;
  const space = () => {
    while (i < length && /\s/.test(text.charAt(i))) i += 1;
  };

  /** A text in quotes. Unclosed, it ends at the end of the line. */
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
      // Half-written: it is used as is.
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
      // A loose bracket closes whoever opened it, not this object.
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
        // If what follows is another key on the line below, this one is missing its value.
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
 * Where in the text is what a JSON Pointer names: the key and its value. If the path is not there
 * (a missing field), the closest one that is.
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
  /** The path to the object or list that contains the cursor, plus the key or the index. */
  readonly path: readonly (string | number)[];
  /** Whether a key or a value goes there. */
  readonly position: "key" | "value";
  /** The keys the object already has, not counting the one being typed. */
  readonly keys: readonly string[];
  /** What is replaced on choosing: the half-written text, with its quotes. */
  readonly from: number;
  readonly to: number;
}

const WORD = /[\w.-]/;

function wordAround(text: string, at: number): { from: number; to: number } {
  let from = at;
  while (from > 0 && WORD.test(text.charAt(from - 1))) from -= 1;
  return { from, to: at };
}

/** The cursor is typing inside this value (not stuck to it from outside). */
function inside(text: string, node: JsonNode, at: number): boolean {
  if (at <= node.from) return false;
  if (node.kind === "scalar") {
    const quoted = text[node.from] === '"';
    const closed = quoted && node.to - node.from > 1 && text[node.to - 1] === '"';
    return quoted ? (closed ? at < node.to : at <= node.to) : at <= node.to;
  }
  return node.closed ? at < node.to : at <= node.to;
}

/** What can be typed where the cursor is, or `null` if it is outside the document. */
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

/** What can be read of a half-written text, as a plain value. */
export function valueOfNode(node: JsonNode | null): unknown {
  if (node === null) return undefined;
  if (node.kind === "scalar") return node.value;
  if (node.kind === "array") return node.items.map(valueOfNode);
  return Object.fromEntries(node.entries.map((e) => [e.key, valueOfNode(e.value)]));
}
