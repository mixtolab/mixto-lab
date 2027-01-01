/**
 * Reading a sheet of an Excel workbook (`.xlsx`) as text rows: the same rows the sheet saved as CSV
 * would give, so that from there on the reading is the same as that of a text file (types are
 * inferred and values are converted with `cells.ts`). That way a workbook gives the same table
 * uploaded or read from outside, and a column of dates of a sheet is a column of dates the same as
 * in a CSV.
 *
 * A workbook is a zip of XML parts (`zip.ts`). It is read whole into memory, with its cap
 * (`MAX_WORKBOOK_BYTES`), because the index of a zip is at the end. What is decompressed is not
 * kept: the sheet is walked in pieces with a streaming XML reader (`saxes`), once to infer the
 * types and another to deliver the rows. The only thing left in memory apart from the workbook are
 * the shared strings of the sheet (`sharedStrings.xml`), also with caps.
 *
 * How each cell is read:
 * - A text (shared, inline or the text result of a formula), as is, with the `_xHHHH_` escapes
 *   resolved. Phonetic readings (`rPh`) are not part of the value.
 * - A number, as the spreadsheet wrote it (always with a point: the chosen decimal separator does
 *   not apply to a workbook). If its format is date or time, it is written as a date
 *   (`YYYY-MM-DD`), date and time (`YYYY-MM-DD HH:mm:ss`) or time (`HH:mm:ss`), without zone: the
 *   spreadsheet does not keep it. Whether the workbook counts days from 1900 or from 1904 is
 *   respected.
 * - A boolean, as `true` or `false`. A formula error, as its text (`#DIV/0!`).
 * - A formula is worth what the spreadsheet kept as result. Nothing is calculated: a formula
 *   without a stored result is an empty cell.
 * - A cell without a value is empty. A row without any value is not a row, like a blank line of a
 *   CSV.
 *
 * Which sheet: the one named, or if none is named the first visible one. Chart sheets have no
 * cells.
 *
 * All the work is in memory (it does not wait for the network or the disk), so every so often it
 * yields the turn: if not, a large sheet would let nothing else run, not even the cancellation.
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

/** The most a workbook weighs, compressed: it is held whole in memory while being read. */
export const MAX_WORKBOOK_BYTES = 100 * 1024 * 1024;
/** The most a sheet weighs, decompressed. It is walked in pieces, twice. */
export const MAX_SHEET_XML_BYTES = 1024 * 1024 * 1024;
/** The most a part that describes the workbook (its sheets, its styles) weighs, decompressed. */
export const MAX_PART_XML_BYTES = 16 * 1024 * 1024;
/** The most the shared strings weigh, decompressed. */
export const MAX_SHARED_STRINGS_XML_BYTES = 256 * 1024 * 1024;
/** How many distinct texts a workbook may bring: all are held in memory. */
export const MAX_SHARED_STRINGS = 1_000_000;
/** How much those texts add up to, in characters. */
export const MAX_SHARED_STRING_CHARS = 32 * 1024 * 1024;
/** How many cell formats a workbook may declare. */
export const MAX_CELL_STYLES = 100_000;
/**
 * The most the XML reader may hold together without delivering it: a text, a tag with its
 * attributes, a comment, a CDATA section, an instruction or a document type. The reader gathers
 * each one whole before delivering it, and without this cap one of a gigabyte would be whole in
 * memory. It is also the most the names and attributes of the elements open at once add up to,
 * which the reader keeps until they close.
 */
export const MAX_MARKUP_RUN_CHARS = MAX_ROW_CHARS;
/**
 * The deepest the elements of a part are nested. A spreadsheet does not go past a dozen levels; the
 * XML reader keeps each open element until it closes, and without this cap a part of pure open
 * elements, which compressed weighs a few kilobytes, takes up gigabytes.
 */
export const MAX_XML_DEPTH = 100;
/**
 * How much XML is given to the reader at once. One push of the decompressor may deliver megabytes;
 * between one piece and the next it is looked at how much the reader holds together and whether
 * there is already a batch of rows, that way neither one nor the other depends on the size in which
 * the decompressed comes out.
 */
export const XML_PUSH_CHARS = 64 * 1024;
/** Every how much XML read the turn is yielded and it is looked at whether it was cancelled. */
const YIELD_EVERY_BYTES = 512 * 1024;

/** The rightmost column a sheet may have (`XFD`). */
const MAX_SHEET_COLUMNS = 16_384;

// ── Errors ────────────────────────────────────────────────────────────────────────────

/** What to do with a workbook that cannot be read: save it again or export the sheet. */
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

/** A zip problem, as a read error. */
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

// ── The workbook in memory ────────────────────────────────────────────────────────────────

/** The bytes of the workbook, with their cap. */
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

/** The name of an element or attribute without its prefix (`x:row` is `row`). */
function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}

/** The value of an attribute by its name without prefix. */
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

/**
 * The value of an attribute with a prefix (`r:id`), which is not the one with the same name without
 * prefix.
 */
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

/** What the name and attributes of an element weigh: what the reader keeps while it is open. */
function tagChars(name: string, attributes: Readonly<Record<string, string>>): number {
  let chars = name.length;
  for (const key in attributes) chars += key.length + (attributes[key]?.length ?? 0);
  return chars;
}

/**
 * A streaming XML reader, with a cap for everything it keeps:
 *
 * - **What it gathers before delivering it.** The reader delivers a text, a tag, a comment, a CDATA
 *   section, an instruction or a document type only when it ends, and until then holds it whole.
 *   What has been written since the last time it delivered an element or a text is counted:
 *   counting by the `<` is not enough, because inside a comment, a CDATA section or an instruction
 *   a `<` cuts nothing.
 * - **The open elements.** It keeps them until they close, with their name and attributes: they
 *   have a cap of depth and of what they add up to.
 *
 * What is written to it is given in pieces of `XML_PUSH_CHARS`, and before each one the count is
 * looked at: the reader never comes to hold together more than the cap.
 */
function xmlReader(part: string, handlers: XmlHandlers) {
  const parser = new SaxesParser<{ xmlns: false; position: false }>({
    xmlns: false,
    position: false,
  });
  // Whether the reader delivered something since the current piece started: then it released what
  // it was gathering.
  let delivered = false;
  // What was written since the last delivery, counting the previous pieces.
  let run = 0;
  // What each open element weighs, and what they add up to.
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
  // A comment or an instruction that ends does not restart the count: it goes on to the element or
  // text that comes afterwards. In a spreadsheet they are few and short, and that way the count is
  // never short. (Listening to those reader notices, besides, makes it more than twice as slow:
  // measured in the review of task 22 with a sheet of 200,000 rows.) A spreadsheet declares no
  // document types. One that does is not read: that is where the entities that grow without end
  // come in.
  parser.on("doctype", () => {
    throw damaged(`the part "${part}" declares a document type`);
  });
  parser.on("error", (error) => {
    throw damaged(`the part "${part}" is not valid XML: ${error.message}`);
  });
  return {
    write(text: string): void {
      for (const piece of xmlPieces(text)) {
        // Before writing: with this piece, what it would hold together could go past the cap. The
        // count is never short, so a stretch longer than the cap is always rejected, and the reader
        // never comes to hold it; one that is within two pieces of the cap may be rejected too.
        if (run + piece.length > MAX_MARKUP_RUN_CHARS) throw tooLong();
        delivered = false;
        parser.write(piece);
        // If it delivered something, what it holds is at most this piece; if not, it adds up.
        run = delivered ? piece.length : run + piece.length;
      }
    },
    close(): void {
      parser.close();
    },
  };
}

/** A text in pieces of `XML_PUSH_CHARS`, to write them one at a time into the XML reader. */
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

/** Picks the decoder by the mark at the beginning: a part may come in UTF-16. */
function decoderFor(head: Uint8Array): Decoder {
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true });
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true });
  return new TextDecoder("utf-8", { fatal: true });
}

/**
 * The text of a part, in pieces, and every so often it yields the turn and looks at whether it was
 * cancelled. Zip problems come out as read errors.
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

/** Reads a whole part with these handlers. */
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

// ── The parts of the workbook ───────────────────────────────────────────────────────────────

interface Relationship {
  readonly type: string;
  readonly target: string;
}

/** The folder of a part, with its final `/` (`xl/` of `xl/workbook.xml`). */
function folderOf(part: string): string {
  const slash = part.lastIndexOf("/");
  return slash < 0 ? "" : part.slice(0, slash + 1);
}

/** The name of the part a relationship points to, in lowercase, as `zipEntries` indexes it. */
function resolvePart(source: string, target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // A badly written target is looked up as is: if it does not exist, the part is missing.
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

/** Where the relationships of a part are (`xl/_rels/workbook.xml.rels`). */
function relationshipsPartOf(part: string): string {
  const folder = folderOf(part);
  return `${folder}_rels/${part.slice(folder.length)}.rels`.toLowerCase();
}

/** The type of a relationship without the namespace: the same in the two variants of the format. */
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
  /** The part of the sheet, or `null` if it is not a cell sheet (a chart one). */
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
 * Resolves the escapes of a spreadsheet text (`_x000D_` is a carriage return) and returns it
 * copied: the text comes from a chunk of the XML and would retain it whole (ADR 0181). The copy
 * always goes, also with `_x`: if no escape matches, `replace` returns the same text, still cut
 * from the chunk.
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
  // Phonetic readings bring their own `<t>`, which is not part of the value.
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

// ── Dates ─────────────────────────────────────────────────────────────────────────────

/**
 * What a number format writes:
 * - `date`, `datetime`, `time`: a date, a date with a time or a time of day.
 * - `elapsed`: an elapsed time (`[h]:mm`), which may go past 24 hours.
 */
type DateKind = "date" | "datetime" | "time" | "elapsed";

/** The formats the spreadsheet brings without declaring them, by their number. */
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
  // The dates of East Asian languages.
  ...Array.from({ length: 10 }, (_, index) => [27 + index, "date"] as const),
  ...Array.from({ length: 9 }, (_, index) => [50 + index, "date"] as const),
]);

/**
 * What a custom number format writes, by its code. Only the first section (that of positive
 * numbers) is looked at, without quoted texts, escaped characters or what goes in square brackets
 * (colors, language, conditions), except `[h]`, `[m]` or `[s]`, which say elapsed time.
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

/** What each cell format of the workbook writes, by its style number (`s`). */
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
/** Day 1 of workbooks that count from 1900 is 1 January 1900. */
const EPOCH_1900 = Date.UTC(1899, 11, 31);
/** Day 0 of workbooks that count from 1904 is 1 January 1904. */
const EPOCH_1904 = Date.UTC(1904, 0, 1);
/** The last day written as a date: 31 December 9999. */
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
 * A spreadsheet serial number written as a date or time, or `null` if it is not a date that exists
 * (negative, 0 January 1900, the 29 February 1900 the spreadsheet counts and did not exist, or past
 * year 9999). The calculations are calendar ones: there is no zone.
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
    // The spreadsheet counts a 29 February 1900: from 1 March, one day less.
    if (day > 60) day -= 1;
    at = EPOCH_1900 + day * DAY_MS;
  }
  if (at > LAST_DAY) return null;
  const date = new Date(at);
  const text = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return kind === "date" ? text : `${text} ${clockOf(clock)}`;
}

// ── The rows of a sheet ──────────────────────────────────────────────────────────────

const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const CELL_REFERENCE = /^([A-Za-z]{1,3})(\d{1,7})$/;

/** The column of a reference (`C7` is 2), or `null` if it is not a reference. */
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

/** The rows of a sheet, in batches like those of the text reader. */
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
  // How many values the row has: the other places, up to `width`, go empty.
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
        // Without an index there is no value, so the cell is empty. `Number("")` is 0, and would
        // give it the first shared text.
        const digits = value?.trim() ?? "";
        if (digits === "") return null;
        const index = Number(digits);
        const text = Number.isInteger(index) ? sharedStrings[index] : undefined;
        if (text === undefined) throw damaged("a cell points to a text the workbook does not have");
        return text;
      }
      case "inlineStr":
        // Without `<is>`, the value of `<v>` as it comes, copied like the others (ADR 0181).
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
        // A row without values is not a row: the spreadsheet writes empty rows with format.
        if (width === 0) return;
        const cells: Cell[] = new Array<Cell>(width);
        for (let index = 0; index < width; index += 1) cells[index] = values[index] ?? null;
        // The row weighs what it would weigh as a line of a CSV: its values and a separator for
        // each place, also the empty ones. A row with a single value in column one thousand takes
        // up a thousand places, and a batch is measured by what it takes up.
        const chars = rowChars + (width - filled);
        pending.push({ cells, chars, line });
        pendingChars += chars;
        values = [];
      } else if (name === "sheetData") {
        // What follows the cells (merged cells, conditional formatting) is not needed.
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

  // The part is walked to the end even if the cells end before: only on finishing it is it known
  // whether it weighs what its index said and whether its CRC-32 matches (`entryContent`). What
  // follows the cells is not given to the XML reader. The rows come out in batches as they are
  // read, and a damaged sheet fails at the end, before the last batch: whoever loads it whole
  // receives the error (the first pass, which looks at types, walks it all before delivering a
  // row).
  for await (const text of partText(sheet.bytes, sheet.entry, MAX_SHEET_XML_BYTES, signal)) {
    if (done) continue;
    // In pieces: between one and another it is looked at whether there is already a batch, that way
    // what waits does not depend on the size in which the decompressed comes out (one push may give
    // megabytes of rows).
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

// ── Opening a sheet ─────────────────────────────────────────────────────────────────────

export interface OpenSheetRequest {
  readonly upload: UploadedContent;
  /** The name of the sheet, or `null` for the first visible one. */
  readonly sheet: string | null;
  /** The most that is read of the workbook, if it is less than `MAX_WORKBOOK_BYTES`. */
  readonly maxBytes?: number;
  readonly signal: AbortSignal;
}

/** A sheet ready to walk: each `rows()` walks it again, from the beginning. */
export interface OpenedSheet {
  readonly name: string;
  rows(signal: AbortSignal): AsyncGenerator<TextRow[]>;
}

/**
 * Reads the workbook, its sheets, its texts and its formats, and leaves the chosen sheet ready. It
 * fails with `configuration` if it is not a workbook that can be read, if it goes past some cap or
 * if the sheet is not there.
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
