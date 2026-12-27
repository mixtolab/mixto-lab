/**
 * Leer una hoja de un libro de Excel (`.xlsx`) como filas de texto: las mismas filas que daría la
 * hoja guardada como CSV, para que de ahí en adelante la lectura sea la misma que la de un archivo
 * de texto (los tipos se infieren y los valores se convierten con `cells.ts`). Así un libro da la
 * misma tabla subido o leído de afuera, y una columna de fechas de una hoja es una columna de
 * fechas igual que en un CSV.
 *
 * Un libro es un zip de partes XML (`zip.ts`). Se lee entero en memoria, con su tope
 * (`MAX_WORKBOOK_BYTES`), porque el índice de un zip está al final. Lo que se descomprime no se
 * guarda: la hoja se recorre de a pedazos con un lector de XML en continuo (`saxes`), una vez para
 * inferir los tipos y otra para entregar las filas. Lo único que queda en memoria aparte del libro
 * son los textos compartidos de la hoja (`sharedStrings.xml`), también con topes.
 *
 * Cómo se lee cada celda:
 * - Un texto (compartido, en línea o el resultado de texto de una fórmula), tal cual, con los
 *   escapes `_xHHHH_` resueltos. Las lecturas fonéticas (`rPh`) no son parte del valor.
 * - Un número, como lo escribió la planilla (siempre con punto: el separador decimal elegido no
 *   aplica a un libro). Si su formato es de fecha u hora, se escribe como fecha (`AAAA-MM-DD`),
 *   fecha y hora (`AAAA-MM-DD HH:mm:ss`) u hora (`HH:mm:ss`), sin zona: la planilla no la guarda.
 *   Se respeta si el libro cuenta los días desde 1900 o desde 1904.
 * - Un booleano, como `true` o `false`. Un error de fórmula, como su texto (`#DIV/0!`).
 * - Una fórmula vale lo que la planilla guardó como resultado. No se calcula nada: una fórmula sin
 *   resultado guardado es una celda vacía.
 * - Una celda sin valor es vacía. Una fila sin ningún valor no es una fila, como una línea en
 *   blanco de un CSV.
 *
 * Cuál hoja: la que se nombra, o si no se nombra ninguna la primera visible. Las hojas de gráficos
 * no tienen celdas.
 *
 * Todo el trabajo es de memoria (no espera a la red ni al disco), así que cada tanto cede el turno:
 * si no, una hoja grande no dejaría correr nada más, ni la cancelación.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { ByteCollector, SourceError, type UploadedContent } from "@mixto/connectors";
import { SaxesParser } from "saxes";
import { untilAborted } from "./http";
import {
  type Cell,
  MAX_BATCH_CHARS,
  MAX_CELL_CHARS,
  MAX_ROW_CELLS,
  MAX_ROW_CHARS,
  PARSED_BATCH_ROWS,
  type TextRow,
} from "./limits";
import { ownText } from "./own-text";
import { entryContent, type ZipEntry, ZipError, zipEntries } from "./zip";

/** Lo más que pesa un libro, comprimido: se tiene entero en memoria mientras se lee. */
export const MAX_WORKBOOK_BYTES = 100 * 1024 * 1024;
/** Lo más que pesa, descomprimida, una hoja. Se recorre de a pedazos, dos veces. */
export const MAX_SHEET_XML_BYTES = 1024 * 1024 * 1024;
/** Lo más que pesa, descomprimida, una parte que describe el libro (sus hojas, sus estilos). */
export const MAX_PART_XML_BYTES = 16 * 1024 * 1024;
/** Lo más que pesan, descomprimidos, los textos compartidos. */
export const MAX_SHARED_STRINGS_XML_BYTES = 256 * 1024 * 1024;
/** Cuántos textos distintos puede traer un libro: se tienen todos en memoria. */
export const MAX_SHARED_STRINGS = 1_000_000;
/** Cuánto suman esos textos, en caracteres. */
export const MAX_SHARED_STRING_CHARS = 32 * 1024 * 1024;
/** Cuántos formatos de celda puede declarar un libro. */
export const MAX_CELL_STYLES = 100_000;
/**
 * Lo más que el lector de XML puede tener junto sin entregarlo: un texto, una etiqueta con sus
 * atributos, un comentario, una sección CDATA, una instrucción o un tipo de documento. El lector
 * junta cada uno entero antes de entregarlo, y sin este tope uno de un gigabyte estaría entero en
 * memoria. Es también lo más que suman los nombres y atributos de los elementos que están abiertos
 * a la vez, que el lector guarda hasta que se cierran.
 */
export const MAX_MARKUP_RUN_CHARS = MAX_ROW_CHARS;
/**
 * Lo más hondo que se anidan los elementos de una parte. Una planilla no pasa de una decena de
 * niveles; el lector de XML guarda cada elemento abierto hasta que se cierra, y sin este tope una
 * parte de puros elementos abiertos, que comprimida pesa unos pocos kilobytes, ocupa gigabytes.
 */
export const MAX_XML_DEPTH = 100;
/**
 * Cuánto XML se le da al lector de una vez. Un empuje del descompresor puede entregar megabytes;
 * entre un pedazo y el siguiente se mira cuánto tiene junto el lector y si ya hay un lote de
 * filas, así ni lo uno ni lo otro depende del tamaño en que salga lo descomprimido.
 */
export const XML_PUSH_CHARS = 64 * 1024;
/** Cada cuánto XML leído se cede el turno y se mira si se canceló. */
const YIELD_EVERY_BYTES = 512 * 1024;

/** La columna más a la derecha que puede tener una hoja (`XFD`). */
const MAX_SHEET_COLUMNS = 16_384;

// ── Errores ────────────────────────────────────────────────────────────────────────────

/** Qué hacer con un libro que no se lee: guardarlo de nuevo o exportar la hoja. */
const WAY_OUT = "save it again as .xlsx, or export the sheet as CSV";

function notWorkbook(detail: string): SourceError {
  return new SourceError("configuration", "The file is not an Excel workbook", {
    sourceMessage: `${detail}: the file is not an .xlsx workbook`,
  });
}

function unsupported(detail: string): SourceError {
  return new SourceError("configuration", "The workbook uses a form this reader does not read", {
    sourceMessage: `${detail}: ${WAY_OUT}`,
  });
}

function damaged(detail: string): SourceError {
  return new SourceError("configuration", "The workbook is damaged", {
    sourceMessage: `${detail}: ${WAY_OUT}`,
  });
}

function tooLarge(detail: string): SourceError {
  return new SourceError("configuration", "The workbook is larger than this reader holds", {
    sourceMessage: `${detail}: export the sheet as CSV`,
  });
}

function tooLong(): SourceError {
  return new SourceError("configuration", "A value is longer than allowed", {
    sourceMessage: `a value of the sheet is longer than ${MAX_CELL_CHARS} characters`,
  });
}

function tooHeavy(line: number): SourceError {
  return new SourceError("configuration", "A row is longer than allowed", {
    sourceMessage: `row ${line} of the sheet is longer than ${MAX_ROW_CHARS} characters`,
  });
}

function tooWide(line: number): SourceError {
  return new SourceError("configuration", "A row has more values than allowed", {
    sourceMessage: `row ${line} of the sheet has a value past column ${MAX_ROW_CELLS}`,
  });
}

/** Un problema del zip, como error de la lectura. */
function fromZip(error: unknown): unknown {
  if (!(error instanceof ZipError)) return error;
  switch (error.problem) {
    case "not_zip":
      return notWorkbook(error.detail);
    case "unsupported":
      return unsupported(error.detail);
    case "too_large":
      return tooLarge(error.detail);
    default:
      return damaged(error.detail);
  }
}

// ── El libro en memoria ────────────────────────────────────────────────────────────────

/** Los bytes del libro, con su tope. */
async function collect(
  upload: UploadedContent,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const over = () =>
    tooLarge(`the workbook is larger than ${maxBytes} bytes, the most this reader holds`);
  if (upload.size !== undefined && upload.size > maxBytes) throw over();
  const iterator = upload.stream()[Symbol.asyncIterator]();
  const collected = new ByteCollector(maxBytes);
  let finished = false;
  try {
    for (;;) {
      const step = await untilAborted(iterator.next(), signal);
      if (step.done === true) break;
      if (!collected.add(step.value)) throw over();
    }
    finished = true;
  } finally {
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
  return collected.bytes();
}

// ── XML ────────────────────────────────────────────────────────────────────────────────

/** El nombre de un elemento o atributo sin su prefijo (`x:row` es `row`). */
function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}

/** El valor de un atributo por su nombre sin prefijo. */
function attribute(
  attributes: Readonly<Record<string, string>>,
  local: string,
): string | undefined {
  if (Object.hasOwn(attributes, local)) return attributes[local];
  for (const [name, value] of Object.entries(attributes)) {
    if (localName(name) === local) return value;
  }
  return undefined;
}

/** El valor de un atributo con prefijo (`r:id`), que no es el que se llama igual sin prefijo. */
function prefixedAttribute(
  attributes: Readonly<Record<string, string>>,
  local: string,
): string | undefined {
  for (const [name, value] of Object.entries(attributes)) {
    if (name.includes(":") && localName(name) === local) return value;
  }
  return undefined;
}

interface XmlHandlers {
  open(name: string, attributes: Readonly<Record<string, string>>): void;
  close(name: string): void;
  text(text: string): void;
}

/** Lo que pesan el nombre y los atributos de un elemento: lo que el lector guarda mientras está abierto. */
function tagChars(name: string, attributes: Readonly<Record<string, string>>): number {
  let chars = name.length;
  for (const key in attributes) chars += key.length + (attributes[key]?.length ?? 0);
  return chars;
}

/**
 * Un lector de XML en continuo, con tope para todo lo que guarda:
 *
 * - **Lo que junta antes de entregarlo.** El lector entrega un texto, una etiqueta, un comentario,
 *   una sección CDATA, una instrucción o un tipo de documento recién cuando termina, y hasta
 *   entonces lo tiene entero. Se cuenta lo escrito desde la última vez que entregó un elemento o
 *   un texto: contar por los `<` no alcanza, porque dentro de un comentario, de una sección CDATA
 *   o de una instrucción un `<` no corta nada.
 * - **Los elementos abiertos.** Los guarda hasta que se cierran, con su nombre y sus atributos:
 *   tienen tope de hondura y de lo que suman.
 *
 * Lo que se le escribe se le da de a pedazos de `XML_PUSH_CHARS`, y antes de cada uno se mira la
 * cuenta: el lector nunca llega a tener junto más que el tope.
 */
function xmlReader(part: string, handlers: XmlHandlers) {
  const parser = new SaxesParser<{ xmlns: false; position: false }>({
    xmlns: false,
    position: false,
  });
  // Si el lector entregó algo desde que empezó el pedazo en curso: entonces soltó lo que juntaba.
  let delivered = false;
  // Lo escrito desde la última entrega, contando los pedazos anteriores.
  let run = 0;
  // Lo que pesa cada elemento abierto, y lo que suman.
  const open: number[] = [];
  let openChars = 0;
  parser.on("opentag", (tag) => {
    delivered = true;
    const chars = tagChars(tag.name, tag.attributes);
    open.push(chars);
    openChars += chars;
    if (open.length > MAX_XML_DEPTH) {
      throw unsupported(
        `the part "${part}" nests elements deeper than ${MAX_XML_DEPTH} levels, more than a workbook does`,
      );
    }
    if (openChars > MAX_MARKUP_RUN_CHARS) throw tooLong();
    handlers.open(localName(tag.name), tag.attributes);
  });
  parser.on("closetag", (tag) => {
    delivered = true;
    openChars -= open.pop() ?? 0;
    handlers.close(localName(tag.name));
  });
  const text = (value: string) => {
    delivered = true;
    handlers.text(value);
  };
  parser.on("text", text);
  parser.on("cdata", text);
  // Un comentario o una instrucción que termina no reinicia la cuenta: sigue hasta el elemento o
  // el texto que venga después. En una planilla son pocos y cortos, y así la cuenta nunca queda
  // corta. (Escuchar esos avisos del lector, además, lo hace más de dos veces más lento: medido
  // en la revisión de la tarea 22 con una hoja de 200.000 filas.)
  // Una planilla no declara tipos de documento. Uno que lo hace no se lee: es por donde entran
  // las entidades que crecen sin fin.
  parser.on("doctype", () => {
    throw damaged(`the part "${part}" declares a document type`);
  });
  parser.on("error", (error) => {
    throw damaged(`the part "${part}" is not valid XML: ${error.message}`);
  });
  return {
    write(text: string): void {
      for (const piece of xmlPieces(text)) {
        // Antes de escribir: con este pedazo, lo que tendría junto podría pasar el tope. La cuenta
        // nunca queda corta, así que un trecho más largo que el tope se rechaza siempre, y el
        // lector nunca llega a tenerlo; uno que queda a menos de dos pedazos del tope puede
        // rechazarse también.
        if (run + piece.length > MAX_MARKUP_RUN_CHARS) throw tooLong();
        delivered = false;
        parser.write(piece);
        // Si entregó algo, lo que le queda junto es a lo más este pedazo; si no, se suma.
        run = delivered ? piece.length : run + piece.length;
      }
    },
    close(): void {
      parser.close();
    },
  };
}

/** Un texto en pedazos de `XML_PUSH_CHARS`, para escribirlos de a uno en el lector de XML. */
function* xmlPieces(text: string): Generator<string> {
  if (text.length <= XML_PUSH_CHARS) {
    if (text !== "") yield text;
    return;
  }
  for (let from = 0; from < text.length; from += XML_PUSH_CHARS) {
    yield text.slice(from, from + XML_PUSH_CHARS);
  }
}

type Decoder = InstanceType<typeof TextDecoder>;

/** Elige el decodificador por la marca del comienzo: una parte puede venir en UTF-16. */
function decoderFor(head: Uint8Array): Decoder {
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true });
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true });
  return new TextDecoder("utf-8", { fatal: true });
}

/**
 * El texto de una parte, de a pedazos, y cada tanto cede el turno y mira si se canceló. Los
 * problemas del zip salen como errores de la lectura.
 */
async function* partText(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
  signal: AbortSignal,
): AsyncGenerator<string> {
  let decoder: Decoder | undefined;
  let sinceTurn = 0;
  const decode = (chunk: Uint8Array, last: boolean): string => {
    try {
      decoder ??= decoderFor(chunk);
      return decoder.decode(chunk, { stream: !last });
    } catch {
      throw damaged(`the part "${entry.name}" is not valid text`);
    }
  };
  const content = entryContent(bytes, entry, maxBytes);
  for (;;) {
    let step: IteratorResult<Uint8Array>;
    try {
      step = content.next();
    } catch (error) {
      throw fromZip(error);
    }
    if (step.done === true) break;
    yield decode(step.value, false);
    sinceTurn += step.value.byteLength;
    if (sinceTurn >= YIELD_EVERY_BYTES) {
      sinceTurn = 0;
      await nextTurn();
      signal.throwIfAborted();
    }
  }
  const rest = decode(new Uint8Array(0), true);
  if (rest !== "") yield rest;
}

/** Lee una parte entera con estos manejadores. */
async function readPart(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
  signal: AbortSignal,
  handlers: XmlHandlers,
): Promise<void> {
  const reader = xmlReader(entry.name, handlers);
  for await (const text of partText(bytes, entry, maxBytes, signal)) reader.write(text);
  reader.close();
}

// ── Las partes del libro ───────────────────────────────────────────────────────────────

interface Relationship {
  readonly type: string;
  readonly target: string;
}

/** La carpeta de una parte, con su `/` final (`xl/` de `xl/workbook.xml`). */
function folderOf(part: string): string {
  const slash = part.lastIndexOf("/");
  return slash < 0 ? "" : part.slice(0, slash + 1);
}

/** El nombre de la parte a que apunta una relación, en minúsculas, como lo indexa `zipEntries`. */
function resolvePart(source: string, target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // Un destino mal escrito se busca tal cual: si no existe, la parte falta.
  }
  const path = decoded.startsWith("/") ? decoded.slice(1) : `${folderOf(source)}${decoded}`;
  const parts: string[] = [];
  for (const piece of path.split("/")) {
    if (piece === "" || piece === ".") continue;
    if (piece === "..") parts.pop();
    else parts.push(piece);
  }
  return parts.join("/").toLowerCase();
}

/** Dónde están las relaciones de una parte (`xl/_rels/workbook.xml.rels`). */
function relationshipsPartOf(part: string): string {
  const folder = folderOf(part);
  return `${folder}_rels/${part.slice(folder.length)}.rels`.toLowerCase();
}

/** El tipo de una relación sin el espacio de nombres: el mismo en las dos variantes del formato. */
function relationKind(type: string): string {
  return type.slice(type.lastIndexOf("/") + 1);
}

async function readRelationships(
  bytes: Uint8Array,
  entries: ReadonlyMap<string, ZipEntry>,
  part: string,
  signal: AbortSignal,
): Promise<Map<string, Relationship>> {
  const relations = new Map<string, Relationship>();
  const entry = entries.get(relationshipsPartOf(part));
  if (entry === undefined) return relations;
  await readPart(bytes, entry, MAX_PART_XML_BYTES, signal, {
    open(name, attributes) {
      if (name !== "Relationship") return;
      if (attribute(attributes, "TargetMode") === "External") return;
      const id = attribute(attributes, "Id");
      const type = attribute(attributes, "Type");
      const target = attribute(attributes, "Target");
      if (id === undefined || type === undefined || target === undefined) return;
      relations.set(id, { type: relationKind(type), target: resolvePart(part, target) });
    },
    close() {},
    text() {},
  });
  return relations;
}

interface SheetEntry {
  readonly name: string;
  readonly visible: boolean;
  /** La parte de la hoja, o `null` si no es una hoja de celdas (una de gráficos). */
  readonly part: string | null;
}

interface WorkbookDescription {
  readonly sheets: SheetEntry[];
  readonly date1904: boolean;
  readonly sharedStrings: string | null;
  readonly styles: string | null;
}

async function describeWorkbook(
  bytes: Uint8Array,
  entries: ReadonlyMap<string, ZipEntry>,
  signal: AbortSignal,
): Promise<WorkbookDescription> {
  const root = await readRelationships(bytes, entries, "", signal);
  const main = [...root.values()].find((relation) => relation.type === "officeDocument");
  if (main === undefined) throw notWorkbook("it has no main document");
  const workbook = entries.get(main.target);
  if (workbook === undefined) throw damaged("the main document is missing");
  const relations = await readRelationships(bytes, entries, workbook.name, signal);

  const sheets: { name: string; visible: boolean; relation: string | undefined }[] = [];
  let date1904 = false;
  await readPart(bytes, workbook, MAX_PART_XML_BYTES, signal, {
    open(name, attributes) {
      if (name === "workbookPr") {
        const value = attribute(attributes, "date1904");
        date1904 = value === "1" || value === "true";
      } else if (name === "sheet") {
        const state = attribute(attributes, "state");
        sheets.push({
          name: attribute(attributes, "name") ?? "",
          visible: state === undefined || state === "visible",
          relation: prefixedAttribute(attributes, "id"),
        });
      }
    },
    close() {},
    text() {},
  });

  const ofKind = (kind: string) =>
    [...relations.values()].find((relation) => relation.type === kind)?.target ?? null;
  return {
    sheets: sheets.map((sheet) => {
      const relation = sheet.relation === undefined ? undefined : relations.get(sheet.relation);
      return {
        name: sheet.name,
        visible: sheet.visible,
        part: relation?.type === "worksheet" ? relation.target : null,
      };
    }),
    date1904,
    sharedStrings: ofKind("sharedStrings"),
    styles: ofKind("styles"),
  };
}

/**
 * Resuelve los escapes de un texto de la planilla (`_x000D_` es un retorno de carro) y lo devuelve
 * copiado: el texto sale de un trozo del XML y lo retendría entero (ADR 0181). La copia va siempre,
 * también con `_x`: si ningún escape calza, `replace` devuelve el mismo texto, todavía cortado del
 * trozo.
 */
function unescapeText(text: string): string {
  if (!text.includes("_x")) return ownText(text);
  return ownText(
    text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    ),
  );
}

async function readSharedStrings(
  bytes: Uint8Array,
  entry: ZipEntry | undefined,
  signal: AbortSignal,
): Promise<string[]> {
  const strings: string[] = [];
  if (entry === undefined) return strings;
  let chars = 0;
  let current: string | null = null;
  let inText = false;
  // Las lecturas fonéticas traen su propio `<t>`, que no es parte del valor.
  let phonetic = 0;
  await readPart(bytes, entry, MAX_SHARED_STRINGS_XML_BYTES, signal, {
    open(name) {
      if (name === "si") {
        if (strings.length >= MAX_SHARED_STRINGS) {
          throw tooLarge(`the workbook has more than ${MAX_SHARED_STRINGS} distinct texts`);
        }
        current = "";
      } else if (name === "rPh") {
        phonetic += 1;
      } else if (name === "t" && current !== null && phonetic === 0) {
        inText = true;
      }
    },
    close(name) {
      if (name === "t") {
        inText = false;
      } else if (name === "rPh") {
        phonetic -= 1;
      } else if (name === "si" && current !== null) {
        strings.push(unescapeText(current));
        current = null;
      }
    },
    text(text) {
      if (!inText || current === null) return;
      current += text;
      chars += text.length;
      if (current.length > MAX_CELL_CHARS) throw tooLong();
      if (chars > MAX_SHARED_STRING_CHARS) {
        throw tooLarge(
          `the texts of the workbook add up to more than ${MAX_SHARED_STRING_CHARS} characters`,
        );
      }
    },
  });
  return strings;
}

// ── Fechas ─────────────────────────────────────────────────────────────────────────────

/**
 * Qué escribe un formato de número:
 * - `date`, `datetime`, `time`: una fecha, una fecha con hora o una hora del día.
 * - `elapsed`: un tiempo transcurrido (`[h]:mm`), que puede pasar de 24 horas.
 */
type DateKind = "date" | "datetime" | "time" | "elapsed";

/** Los formatos que trae la planilla sin declararlos, por su número. */
const BUILT_IN_FORMATS = new Map<number, DateKind>([
  [14, "date"],
  [15, "date"],
  [16, "date"],
  [17, "date"],
  [18, "time"],
  [19, "time"],
  [20, "time"],
  [21, "time"],
  [22, "datetime"],
  [45, "time"],
  [46, "elapsed"],
  [47, "time"],
  // Las fechas de los idiomas de Asia oriental.
  ...Array.from({ length: 10 }, (_, index) => [27 + index, "date"] as const),
  ...Array.from({ length: 9 }, (_, index) => [50 + index, "date"] as const),
]);

/**
 * Qué escribe un formato de número propio, por su código. Se mira solo la primera sección (la de
 * los números positivos), sin los textos entre comillas, los caracteres escapados ni lo que va
 * entre corchetes (colores, idioma, condiciones), salvo `[h]`, `[m]` o `[s]`, que dicen tiempo
 * transcurrido.
 */
export function formatKind(code: string): DateKind | null {
  let plain = "";
  let elapsed = false;
  for (let i = 0; i < code.length; i += 1) {
    const char = code.charAt(i);
    if (char === ";") break;
    if (char === '"') {
      const close = code.indexOf('"', i + 1);
      i = close < 0 ? code.length : close;
    } else if (char === "\\" || char === "_" || char === "*") {
      i += 1;
    } else if (char === "[") {
      const close = code.indexOf("]", i + 1);
      const inside = code.slice(i + 1, close < 0 ? code.length : close);
      if (/^(?:h+|m+|s+)$/i.test(inside)) elapsed = true;
      i = close < 0 ? code.length : close;
    } else {
      plain += char;
    }
  }
  if (elapsed) return "elapsed";
  const meridiem = /AM\/PM|A\/P/i.test(plain);
  const tokens = plain
    .replace(/AM\/PM|A\/P/gi, "")
    .replace(/general/gi, "")
    .toLowerCase();
  const hasTime = meridiem || /[hs]/.test(tokens);
  const hasDate = /[yd]/.test(tokens) || (!hasTime && tokens.includes("m"));
  if (hasDate && hasTime) return "datetime";
  if (hasDate) return "date";
  if (hasTime) return "time";
  return null;
}

/** Qué escribe cada formato de celda del libro, por su número de estilo (`s`). */
async function readStyles(
  bytes: Uint8Array,
  entry: ZipEntry | undefined,
  signal: AbortSignal,
): Promise<(DateKind | null)[]> {
  if (entry === undefined) return [];
  const custom = new Map<number, DateKind | null>();
  const formats: number[] = [];
  let inCellFormats = false;
  await readPart(bytes, entry, MAX_PART_XML_BYTES, signal, {
    open(name, attributes) {
      if (name === "numFmt") {
        const id = Number(attribute(attributes, "numFmtId"));
        if (Number.isInteger(id))
          custom.set(id, formatKind(attribute(attributes, "formatCode") ?? ""));
      } else if (name === "cellXfs") {
        inCellFormats = true;
      } else if (name === "xf" && inCellFormats) {
        if (formats.length >= MAX_CELL_STYLES) {
          throw tooLarge(`the workbook declares more than ${MAX_CELL_STYLES} cell formats`);
        }
        const id = Number(attribute(attributes, "numFmtId") ?? "0");
        formats.push(Number.isInteger(id) ? id : 0);
      }
    },
    close(name) {
      if (name === "cellXfs") inCellFormats = false;
    },
    text() {},
  });
  return formats.map((id) =>
    custom.has(id) ? (custom.get(id) ?? null) : (BUILT_IN_FORMATS.get(id) ?? null),
  );
}

const DAY_MS = 86_400_000;
/** El día 1 de los libros que cuentan desde 1900 es el 1 de enero de 1900. */
const EPOCH_1900 = Date.UTC(1899, 11, 31);
/** El día 0 de los libros que cuentan desde 1904 es el 1 de enero de 1904. */
const EPOCH_1904 = Date.UTC(1904, 0, 1);
/** El último día que se escribe como fecha: el 31 de diciembre de 9999. */
const LAST_DAY = Date.UTC(9999, 11, 31);

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

function clockOf(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${millis === 0 ? "" : `.${pad(millis, 3)}`}`;
}

/**
 * Un número de serie de la planilla escrito como fecha u hora, o `null` si no es una fecha que
 * exista (negativo, el 0 de enero de 1900, el 29 de febrero de 1900 que la planilla cuenta y no
 * existió, o pasado el año 9999). Las cuentas son de calendario: no hay zona.
 */
export function serialText(serial: number, kind: DateKind, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const total = Math.round(serial * DAY_MS);
  if (kind === "elapsed") return clockOf(total);
  let day = Math.floor(total / DAY_MS);
  const clock = total - day * DAY_MS;
  if (kind === "time") return clockOf(clock);
  let at: number;
  if (date1904) {
    at = EPOCH_1904 + day * DAY_MS;
  } else {
    if (day < 1 || day === 60) return null;
    // La planilla cuenta un 29 de febrero de 1900: desde el 1 de marzo, un día menos.
    if (day > 60) day -= 1;
    at = EPOCH_1900 + day * DAY_MS;
  }
  if (at > LAST_DAY) return null;
  const date = new Date(at);
  const text = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return kind === "date" ? text : `${text} ${clockOf(clock)}`;
}

// ── Las filas de una hoja ──────────────────────────────────────────────────────────────

const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const CELL_REFERENCE = /^([A-Za-z]{1,3})(\d{1,7})$/;

/** La columna de una referencia (`C7` es la 2), o `null` si no es una referencia. */
function columnOf(reference: string): number | null {
  const match = CELL_REFERENCE.exec(reference);
  if (match === null) return null;
  let column = 0;
  for (const letter of (match[1] ?? "").toUpperCase()) {
    column = column * 26 + (letter.charCodeAt(0) - 64);
  }
  return column >= 1 && column <= MAX_SHEET_COLUMNS ? column - 1 : null;
}

interface SheetContext {
  readonly bytes: Uint8Array;
  readonly entry: ZipEntry;
  readonly sharedStrings: readonly string[];
  readonly styles: readonly (DateKind | null)[];
  readonly date1904: boolean;
}

/** Las filas de una hoja, en lotes como los del lector de texto. */
async function* sheetRows(sheet: SheetContext, signal: AbortSignal): AsyncGenerator<TextRow[]> {
  const { sharedStrings, styles, date1904 } = sheet;
  let pending: TextRow[] = [];
  let pendingChars = 0;
  let yielded = false;
  let done = false;

  let inSheetData = false;
  let line = 0;
  let values: Cell[] = [];
  let width = 0;
  let rowChars = 0;
  // Cuántos valores tiene la fila: los demás lugares, hasta `width`, van vacíos.
  let filled = 0;
  let column = -1;
  let type = "n";
  let style = 0;
  let value: string | null = null;
  let inline: string | null = null;
  let inValue = false;
  let inInline = false;
  let inText = false;
  let phonetic = 0;

  const cellValue = (): Cell => {
    switch (type) {
      case "s": {
        const index = value === null ? Number.NaN : Number(value.trim());
        const text = Number.isInteger(index) ? sharedStrings[index] : undefined;
        if (text === undefined) throw damaged("a cell points to a text the workbook does not have");
        return text;
      }
      case "inlineStr":
        // Sin `<is>`, el valor de `<v>` tal como viene, copiado como los demás (ADR 0181).
        if (inline !== null) return unescapeText(inline);
        return value === null ? null : ownText(value);
      case "str":
        return value === null ? null : unescapeText(value);
      case "b":
        if (value === null) return null;
        return value.trim() === "1" ? "true" : value.trim() === "0" ? "false" : ownText(value);
      case "e":
      case "d":
        return value === null ? null : ownText(value);
      default: {
        if (value === null) return null;
        const number = value.trim();
        if (number === "") return null;
        const kind = styles[style] ?? null;
        if (kind === null || !NUMBER.test(number)) return ownText(number);
        return serialText(Number(number), kind, date1904) ?? ownText(number);
      }
    }
  };

  const reader = xmlReader(sheet.entry.name, {
    open(name, attributes) {
      if (done) return;
      if (name === "sheetData") {
        inSheetData = true;
      } else if (!inSheetData) {
        return;
      } else if (name === "row") {
        const number = Number(attribute(attributes, "r"));
        line = Number.isInteger(number) && number > 0 ? number : line + 1;
        values = [];
        width = 0;
        rowChars = 0;
        filled = 0;
        column = -1;
      } else if (name === "c") {
        const reference = attribute(attributes, "r");
        if (reference === undefined) {
          column += 1;
        } else {
          const at = columnOf(reference);
          if (at === null) throw damaged("a cell has a reference that is not valid");
          column = at;
        }
        type = attribute(attributes, "t") ?? "n";
        const index = Number(attribute(attributes, "s") ?? "0");
        style = Number.isInteger(index) ? index : 0;
        value = null;
        inline = null;
      } else if (name === "v") {
        inValue = true;
        value = "";
      } else if (name === "is") {
        inInline = true;
        inline = "";
      } else if (name === "rPh") {
        phonetic += 1;
      } else if (name === "t" && inInline && phonetic === 0) {
        inText = true;
      }
    },
    close(name) {
      if (done || !inSheetData) return;
      if (name === "v") {
        inValue = false;
      } else if (name === "t") {
        inText = false;
      } else if (name === "rPh") {
        phonetic -= 1;
      } else if (name === "is") {
        inInline = false;
      } else if (name === "c") {
        const cell = cellValue();
        if (cell === null) return;
        if (column >= MAX_ROW_CELLS) throw tooWide(line);
        if (cell.length > MAX_CELL_CHARS) throw tooLong();
        if (values[column] === undefined) filled += 1;
        values[column] = cell;
        width = Math.max(width, column + 1);
        rowChars += cell.length + 1;
        if (rowChars > MAX_ROW_CHARS) throw tooHeavy(line);
      } else if (name === "row") {
        // Una fila sin valores no es una fila: la planilla escribe filas vacías con formato.
        if (width === 0) return;
        const cells: Cell[] = new Array<Cell>(width);
        for (let index = 0; index < width; index += 1) cells[index] = values[index] ?? null;
        // La fila pesa lo que pesaría como línea de un CSV: sus valores y un separador por cada
        // lugar, también los vacíos. Una fila con un solo valor en la columna mil ocupa mil
        // lugares, y un lote se mide por lo que ocupa.
        const chars = rowChars + (width - filled);
        pending.push({ cells, chars, line });
        pendingChars += chars;
        values = [];
      } else if (name === "sheetData") {
        // Lo que sigue a las celdas (celdas combinadas, formato condicional) no hace falta.
        done = true;
      }
    },
    text(text) {
      if (done) return;
      if (inValue && value !== null) {
        value += text;
        if (value.length > MAX_CELL_CHARS) throw tooLong();
      } else if (inText && inline !== null) {
        inline += text;
        if (inline.length > MAX_CELL_CHARS) throw tooLong();
      }
    },
  });

  // La parte se recorre hasta el final aunque las celdas terminen antes: solo al terminarla se
  // sabe si pesa lo que dijo su índice y si su CRC-32 coincide (`entryContent`). Lo que sigue a las
  // celdas no se le da al lector de XML. Las filas van saliendo por lotes a medida que se leen, y
  // una hoja dañada falla al final, antes del último lote: quien la carga entera recibe el error
  // (la primera vuelta, la que mira los tipos, la recorre toda antes de entregar una fila).
  for await (const text of partText(sheet.bytes, sheet.entry, MAX_SHEET_XML_BYTES, signal)) {
    if (done) continue;
    // De a pedazos: entre uno y otro se mira si ya hay un lote, así lo que espera no depende del
    // tamaño en que sale lo descomprimido (un empuje puede dar megabytes de filas).
    for (const piece of xmlPieces(text)) {
      reader.write(piece);
      if (
        pending.length >= (yielded ? PARSED_BATCH_ROWS : 1) ||
        (pending.length > 0 && pendingChars >= MAX_BATCH_CHARS)
      ) {
        const batch = pending;
        pending = [];
        pendingChars = 0;
        yielded = true;
        yield batch;
      }
      if (done) break;
    }
  }
  if (!done) reader.close();
  if (pending.length > 0) yield pending;
}

// ── Abrir una hoja ─────────────────────────────────────────────────────────────────────

export interface OpenSheetRequest {
  readonly upload: UploadedContent;
  /** El nombre de la hoja, o `null` para la primera visible. */
  readonly sheet: string | null;
  /** Lo más que se lee del libro, si es menos que `MAX_WORKBOOK_BYTES`. */
  readonly maxBytes?: number;
  readonly signal: AbortSignal;
}

/** Una hoja lista para recorrer: cada `rows()` la recorre de nuevo, desde el comienzo. */
export interface OpenedSheet {
  readonly name: string;
  rows(signal: AbortSignal): AsyncGenerator<TextRow[]>;
}

/**
 * Lee el libro, sus hojas, sus textos y sus formatos, y deja lista la hoja elegida. Falla con
 * `configuration` si no es un libro que se lea, si pasa algún tope o si la hoja no está.
 */
export async function openSheet(request: OpenSheetRequest): Promise<OpenedSheet> {
  const { signal } = request;
  const maxBytes = Math.min(MAX_WORKBOOK_BYTES, request.maxBytes ?? MAX_WORKBOOK_BYTES);
  const bytes = await collect(request.upload, maxBytes, signal);
  let entries: Map<string, ZipEntry>;
  try {
    entries = zipEntries(bytes);
  } catch (error) {
    throw fromZip(error);
  }
  const book = await describeWorkbook(bytes, entries, signal);
  const chosen =
    request.sheet === null
      ? book.sheets.find((sheet) => sheet.visible && sheet.part !== null)
      : book.sheets.find((sheet) => sheet.name === request.sheet);
  if (chosen === undefined) {
    throw request.sheet === null
      ? new SourceError("configuration", "The workbook has no sheet with cells", {
          sourceMessage: "no visible sheet of the workbook has cells",
        })
      : new SourceError("configuration", "The workbook has no sheet with that name", {
          sourceMessage: `the workbook has ${book.sheets.length} sheets, and none has that name: names are compared exactly`,
        });
  }
  if (chosen.part === null) {
    throw new SourceError("configuration", "That sheet has no cells", {
      sourceMessage: "the sheet is a chart or another kind of sheet without cells",
    });
  }
  const entry = entries.get(chosen.part);
  if (entry === undefined) throw damaged("a sheet of the workbook is missing");
  const at = (part: string | null) => (part === null ? undefined : entries.get(part));
  const sharedStrings = await readSharedStrings(bytes, at(book.sharedStrings), signal);
  const styles = await readStyles(bytes, at(book.styles), signal);
  const context: SheetContext = { bytes, entry, sharedStrings, styles, date1904: book.date1904 };
  return { name: chosen.name, rows: (rowSignal) => sheetRows(context, rowSignal) };
}
