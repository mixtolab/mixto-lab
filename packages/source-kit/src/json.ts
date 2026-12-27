/**
 * Leer JSON a medida que llega, registro por registro, sin tener el archivo entero en memoria.
 * Sirve para las dos formas en que un archivo trae filas:
 *
 * - Un documento JSON: la lista de filas es el documento mismo (`[ {…}, {…} ]`) o está adentro,
 *   en el camino que se diga (`{"datos": {"filas": [ … ]}}` con el camino `datos.filas`).
 * - JSON Lines: un objeto por línea.
 *
 * El lector es propio porque tiene que hacer tres cosas que `JSON.parse` no hace: leer de a
 * trozos, decir en qué línea y columna está la falla sin repetir lo que dice el archivo, y entregar
 * cada número con sus cifras tal como venían (`JsonNumber`), sin redondearlo.
 *
 * Todo el documento se revisa, también lo que no son filas: un archivo que no es JSON falla aunque
 * las filas estén bien. Lo único que se guarda es la fila que se está leyendo, y esa fila tiene tope
 * de texto y de valores.
 */
import { SourceError } from "@mixto/connectors";
import { MAX_CELL_CHARS, MAX_ROW_CHARS } from "./limits";
import { ownText } from "./own-text";

/** Un número con sus cifras tal como venían. */
export class JsonNumber {
  constructor(readonly text: string) {}
}

export type JsonNode = string | boolean | null | JsonNumber | JsonNode[] | JsonObject;
export type JsonObject = Map<string, JsonNode>;

export interface JsonRecord {
  readonly values: JsonObject;
  /** Cuánto texto del archivo ocupa la fila. */
  readonly chars: number;
  /** Cuántos valores trae, contando los de adentro de sus objetos y listas. */
  readonly size: number;
}

export interface JsonParserOptions {
  /** `true`: un objeto por línea (JSON Lines). */
  readonly lines: boolean;
  /** Las claves que llevan a la lista de filas. Vacío: la lista es el documento. No aplica a líneas. */
  readonly path: readonly string[];
  readonly onRecord: (record: JsonRecord) => void;
}

export interface JsonParser {
  push(text: string): void;
  /** No hay más texto. Falla si el documento quedó a medias o no tiene la lista de filas. */
  end(): void;
}

/** Lo más hondo que se anidan los objetos y las listas. */
export const MAX_JSON_DEPTH = 100;
/**
 * Los valores que puede traer una fila, contando los de adentro de sus objetos y listas. El tope de
 * texto no basta para acotar la memoria: un `{}` son tres caracteres en el archivo y unos 400 bytes
 * leído, así que una fila de 8 MB pasaba de 1 GB. Con este tope queda en menos de 100 MB.
 */
export const MAX_ROW_VALUES = 200_000;
/** Cuántos nombres de listas se proponen cuando no se sabe dónde están las filas. */
const MAX_CANDIDATES = 5;

// biome-ignore lint/suspicious/noControlCharactersInRegex: justo los que JSON prohíbe sin escapar
const STRING_RUN = /[^"\\\u0000-\u001f]*/y;
const NUMBER_RUN = /[-+.0-9eE]*/y;
const WORD_RUN = /[A-Za-z]*/y;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const HEX = /^[0-9a-fA-F]{4}$/;
const LONE_SURROGATE = /\p{Cs}/u;
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

const Mode = { Between: 0, Text: 1, Number: 2, Word: 3 } as const;
type Mode = (typeof Mode)[keyof typeof Mode];

/**
 * Qué es un objeto o una lista abierta:
 * - `rows`: la lista de filas. `record`: una fila. `inner`: algo dentro de una fila.
 * - `path`: algo en el camino a la lista de filas. `root`: el documento es un objeto y no se dijo
 *   dónde están las filas. `skip`: lo que no son filas; se revisa y no se guarda.
 */
type Role = "rows" | "record" | "inner" | "path" | "root" | "skip";

interface Frame {
  readonly list: boolean;
  readonly role: Role;
  /** En `path`, cuántas claves del camino ya se siguieron. */
  readonly level: number;
  /** Qué puede venir: `first` es justo después de abrir. */
  expect: "first" | "key" | "item" | "colon" | "value" | "after";
  key: string;
  index: number;
  readonly object: JsonObject | null;
  readonly items: JsonNode[] | null;
}

export function createJsonParser(options: JsonParserOptions): JsonParser {
  const { lines, path, onRecord } = options;

  // ── Dónde va la lectura ──────────────────────────────────────────────────────────────
  let base = 0;
  let line = 1;
  let lineStart = 0;
  let afterReturn = false;
  let tokenLine = 1;
  let tokenColumn = 1;
  let tokenAt = 0;

  let mode: Mode = Mode.Between;
  let pending = "";
  let keep = true;
  /** `""`: sin escape; `"\\"`: tras una barra; si no, las cifras de un `\u` leídas hasta ahora. */
  let escaping: "" | "\\" | "u" = "";
  let hex = "";
  let escapedUnicode = false;

  const stack: Frame[] = [];
  let done = false;
  let doneLine = 0;
  let recordStart = 0;
  let recordLine = 0;
  let recordSize = 0;
  /** Cuántas claves del camino se encontraron ya, para ver una repetida. */
  const matched = new Set<number>();
  let found = false;
  const candidates: string[] = [];
  let rootIsObject = false;

  const at = () => `line ${tokenLine}, column ${tokenColumn}`;

  function invalid(why: string): never {
    throw new SourceError("configuration", "The file is not valid JSON", {
      sourceMessage: `${at()}: ${why}`,
    });
  }

  function unfit(why: string): never {
    throw new SourceError("configuration", "The JSON file does not hold rows as expected", {
      sourceMessage: `${at()}: ${why}`,
    });
  }

  /** Qué faltaba cuando llega un valor donde no puede ir. */
  function missing(expect: Frame["expect"]): string {
    if (expect === "after") return 'expected "," or the end of the object or list';
    if (expect === "colon") return 'expected ":"';
    return "expected a property name in quotes";
  }

  // ── Estructura ───────────────────────────────────────────────────────────────────────

  function push(list: boolean, role: Role, level: number): Frame {
    if (stack.length >= MAX_JSON_DEPTH) unfit(`more than ${MAX_JSON_DEPTH} levels of nesting`);
    const inRecord = role === "record" || role === "inner";
    const frame: Frame = {
      list,
      role,
      level,
      expect: "first",
      key: "",
      index: 0,
      object: inRecord && !list ? new Map() : null,
      items: inRecord && list ? [] : null,
    };
    stack.push(frame);
    return frame;
  }

  function openRecord(): void {
    recordStart = tokenAt;
    recordLine = tokenLine;
    recordSize = 0;
    push(false, "record", 0);
  }

  /** Un valor que empieza: un texto, un número, una palabra, o un `{` o `[`. */
  function value(kind: "scalar" | "object" | "list", node: JsonNode): void {
    const parent = stack.at(-1);
    const list = kind === "list";

    if (parent === undefined) {
      if (lines) {
        if (done && tokenLine === doneLine) invalid("each line holds only one value");
        if (kind !== "object") unfit("each line must be an object");
        openRecord();
        return;
      }
      if (done) {
        invalid(
          "there is more text after the end of the JSON value (a file with one object per line is JSON Lines, .jsonl)",
        );
      }
      if (kind === "scalar") unfit("the file must hold a list of objects or an object");
      if (path.length > 0) push(list, "path", 0);
      else if (list) {
        found = true;
        push(true, "rows", 0);
      } else {
        rootIsObject = true;
        push(false, "root", 0);
      }
      return;
    }

    const ready = parent.list
      ? parent.expect === "first" || parent.expect === "item"
      : parent.expect === "value";
    if (!ready) invalid(missing(parent.expect));
    parent.expect = "after";

    if (parent.role === "rows") {
      if (kind !== "object") unfit("each row must be an object");
      openRecord();
      return;
    }
    if (parent.role === "record" || parent.role === "inner") {
      recordSize += 1;
      if (recordSize > MAX_ROW_VALUES) {
        unfit(
          `a row has more than ${MAX_ROW_VALUES} values, counting those inside lists and objects`,
        );
      }
      const child = kind === "scalar" ? null : push(list, "inner", 0);
      const stored: JsonNode = child === null ? node : (child.object ?? child.items ?? null);
      if (parent.object !== null) parent.object.set(parent.key, stored);
      else parent.items?.push(stored);
      return;
    }
    if (parent.role === "path") {
      const matches = (parent.list ? String(parent.index) : parent.key) === path[parent.level];
      if (matches) {
        if (matched.has(parent.level)) unfit("a property on the way to the rows is repeated");
        matched.add(parent.level);
        const last = parent.level === path.length - 1;
        if (kind === "scalar") {
          // Un nulo en el camino es una lista sin filas, como en el conector de API.
          if (node !== null) unfit(`there is no list at "${path.join(".")}"`);
          found = true;
        } else if (!last) {
          push(list, "path", parent.level + 1);
        } else if (list) {
          found = true;
          push(true, "rows", 0);
        } else {
          unfit(`"${path.join(".")}" is an object, not a list`);
        }
        return;
      }
    }
    if (parent.role === "root" && list && candidates.length < MAX_CANDIDATES) {
      candidates.push(parent.key.replace(/\p{Cc}/gu, " ").slice(0, 63));
    }
    if (kind !== "scalar") push(list, "skip", 0);
  }

  function close(list: boolean): void {
    const frame = stack.at(-1);
    if (frame === undefined || frame.list !== list) invalid(`unexpected "${list ? "]" : "}"}"`);
    if (frame.expect !== "first" && frame.expect !== "after") {
      invalid(`a value is missing before "${list ? "]" : "}"}"`);
    }
    stack.pop();
    if (frame.role === "record" && frame.object !== null) {
      onRecord({ values: frame.object, chars: tokenAt + 1 - recordStart, size: recordSize });
    }
    if (stack.length === 0) {
      done = true;
      doneLine = tokenLine;
    }
  }

  /** Lo que se comprueba antes de cada pieza: la fila no es demasiado larga ni cambia de línea. */
  function inRecord(): void {
    const top = stack.at(-1);
    if (top === undefined || (top.role !== "record" && top.role !== "inner")) return;
    if (tokenAt - recordStart > MAX_ROW_CHARS) {
      unfit(`a row is longer than ${MAX_ROW_CHARS} characters`);
    }
    if (lines && tokenLine !== recordLine) invalid("a row must be written on a single line");
  }

  function punctuation(char: string): void {
    inRecord();
    const top = stack.at(-1);
    if (char === "{") value("object", null);
    else if (char === "[") value("list", null);
    else if (char === "}") close(false);
    else if (char === "]") close(true);
    else if (char === ":") {
      if (top === undefined || top.expect !== "colon") invalid('unexpected ":"');
      top.expect = "value";
    } else {
      if (top === undefined || top.expect !== "after") invalid('unexpected ","');
      top.expect = top.list ? "item" : "key";
      top.index += 1;
    }
  }

  function isKeyNext(): boolean {
    const top = stack.at(-1);
    return top !== undefined && !top.list && (top.expect === "first" || top.expect === "key");
  }

  function text(content: string): void {
    inRecord();
    if (!isKeyNext()) {
      value("scalar", content);
      return;
    }
    const top = stack.at(-1) as Frame;
    if (top.object?.has(content)) unfit("a property is repeated in the same row");
    top.key = content;
    top.expect = "colon";
  }

  function scalar(node: JsonNode): void {
    inRecord();
    if (isKeyNext()) invalid("expected a property name in quotes");
    value("scalar", node);
  }

  // ── Piezas ───────────────────────────────────────────────────────────────────────────

  function append(piece: string): void {
    if (!keep || piece === "") return;
    pending += piece;
    if (pending.length > MAX_CELL_CHARS) {
      unfit(`a value is longer than ${MAX_CELL_CHARS} characters`);
    }
  }

  function finishNumber(): void {
    mode = Mode.Between;
    if (!NUMBER.test(pending)) invalid("a number is not written as JSON writes numbers");
    scalar(new JsonNumber(ownText(pending)));
  }

  function finishWord(): void {
    mode = Mode.Between;
    if (pending === "true") scalar(true);
    else if (pending === "false") scalar(false);
    else if (pending === "null") scalar(null);
    else invalid("expected a value: text goes in quotes, and NaN and Infinity are not JSON");
  }

  /** Lee lo que sigue de un texto entre comillas. Devuelve por dónde seguir. */
  function readText(chunk: string, from: number): number {
    let i = from;
    while (i < chunk.length) {
      if (escaping === "\\") {
        const char = chunk.charAt(i);
        i += 1;
        if (char === "u") {
          escaping = "u";
          hex = "";
          continue;
        }
        const plain = ESCAPES[char];
        if (plain === undefined) here(i, "invalid escape in text");
        append(plain);
        escaping = "";
        continue;
      }
      if (escaping === "u") {
        const taken = chunk.slice(i, i + 4 - hex.length);
        hex += taken;
        i += taken.length;
        if (hex.length < 4) continue;
        if (!HEX.test(hex)) here(i, "invalid \\u escape in text");
        append(String.fromCharCode(Number.parseInt(hex, 16)));
        escapedUnicode = true;
        escaping = "";
        continue;
      }
      STRING_RUN.lastIndex = i;
      STRING_RUN.exec(chunk);
      const end = STRING_RUN.lastIndex;
      append(chunk.slice(i, end));
      i = end;
      if (i >= chunk.length) break;
      const char = chunk.charAt(i);
      i += 1;
      if (char === "\\") {
        escaping = "\\";
        continue;
      }
      if (char !== '"') here(i, "a text value has a line break or control character in it");
      mode = Mode.Between;
      // Solo un `\u` puede dejar media pareja suelta: el archivo se lee como texto válido.
      if (escapedUnicode && LONE_SURROGATE.test(pending)) {
        unfit("a text value has half of a character pair (\\ud800 to \\udfff alone)");
      }
      text(ownText(pending));
      return i;
    }
    return i;
  }

  /** Falla en la posición que se está leyendo dentro de un texto, no donde empezó. */
  function here(index: number, why: string): never {
    tokenLine = line;
    tokenColumn = base + index - lineStart;
    invalid(why);
  }

  return {
    push(chunk) {
      let i = 0;
      while (i < chunk.length) {
        if (mode === Mode.Text) {
          i = readText(chunk, i);
          continue;
        }
        if (mode === Mode.Number || mode === Mode.Word) {
          const run = mode === Mode.Number ? NUMBER_RUN : WORD_RUN;
          run.lastIndex = i;
          run.exec(chunk);
          const end = run.lastIndex;
          pending += chunk.slice(i, end);
          if (pending.length > MAX_CELL_CHARS) {
            unfit(`a value is longer than ${MAX_CELL_CHARS} characters`);
          }
          i = end;
          if (i < chunk.length) {
            if (mode === Mode.Number) finishNumber();
            else finishWord();
          }
          continue;
        }
        const char = chunk.charAt(i);
        if (char === " " || char === "\t") {
          afterReturn = false;
          i += 1;
          continue;
        }
        if (char === "\n" || char === "\r") {
          // `\r\n` es un solo salto de línea.
          if (char === "\r" || !afterReturn) line += 1;
          afterReturn = char === "\r";
          i += 1;
          lineStart = base + i;
          continue;
        }
        afterReturn = false;
        tokenLine = line;
        tokenAt = base + i;
        tokenColumn = tokenAt - lineStart + 1;
        if (
          char === "{" ||
          char === "}" ||
          char === "[" ||
          char === "]" ||
          char === ":" ||
          char === ","
        ) {
          i += 1;
          punctuation(char);
          continue;
        }
        pending = "";
        if (char === '"') {
          i += 1;
          mode = Mode.Text;
          escaping = "";
          escapedUnicode = false;
          // Lo que no son filas se revisa sin guardarlo; las claves del camino sí se guardan.
          const top = stack.at(-1);
          keep =
            top === undefined ||
            top.role === "record" ||
            top.role === "inner" ||
            (top.role !== "rows" && top.role !== "skip" && isKeyNext());
        } else if (char === "-" || (char >= "0" && char <= "9")) {
          mode = Mode.Number;
        } else if (/[A-Za-z]/.test(char)) {
          mode = Mode.Word;
        } else {
          invalid("a character that cannot be here");
        }
      }
      base += chunk.length;
    },

    end() {
      if (mode === Mode.Number) finishNumber();
      else if (mode === Mode.Word) finishWord();
      tokenLine = line;
      tokenColumn = base - lineStart + 1;
      if (mode === Mode.Text) invalid("the file ends inside a text value");
      if (stack.length > 0) invalid("the file ends before the JSON is complete");
      if (lines) return;
      if (!done) invalid("the file is empty");
      if (found) return;
      if (path.length === 0 && rootIsObject) {
        const where =
          candidates.length === 0
            ? "it has no list inside"
            : `write in "where the rows are" the property that holds them, such as ${candidates
                .map((name) => `"${name}"`)
                .join(" or ")}`;
        throw new SourceError("configuration", "The JSON file does not hold rows as expected", {
          sourceMessage: `the file is an object, not a list of rows: ${where}`,
        });
      }
      throw new SourceError("configuration", "The JSON file does not hold rows as expected", {
        sourceMessage: `there is no list at "${path.join(".")}"`,
      });
    },
  };
}
