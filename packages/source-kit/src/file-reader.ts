/**
 * Reading a file with rows and columns (of text, an Excel workbook or a JSON): its text rows, in batches, and
 * from there the typed rows. It is the same read for a file a person uploads and for one read from outside (a
 * link, a cloud folder, an object store): the same content gives the same table by both paths.
 *
 * A file is walked once when the type of each column is known (the person chose them in the preview) and
 * twice when it is not: the first to find them out by looking at all the values, the second to deliver the
 * rows. The whole file is never held in memory: what is retained is a batch of rows and what each column
 * knows of itself.
 */
import {
  type ColumnInfo,
  type CommonType,
  cursorFromBatches,
  type ExecutionLimits,
  HeadCollector,
  looksLikeText,
  type ResultCursor,
  type Row,
  SourceError,
  type UploadedContent,
} from "@mixto/connectors";
import {
  type CellOptions,
  type ColumnReading,
  columnNames,
  createRowConverter,
  createTypeInferrer,
} from "./cells";
import { type Cell, createCsvParser, detectDelimiter } from "./csv";
import {
  DEFAULT_FLATTEN_DEPTH,
  type Delimiter,
  ENCODINGS,
  type FileKind,
  type FileOptions,
} from "./file-options";
import { createJsonParser, type JsonRecord, MAX_ROW_VALUES } from "./json";
import { createJsonColumns } from "./json-table";
import { MAX_BATCH_CHARS, PARSED_BATCH_ROWS, type TextRow } from "./limits";
import { openSheet } from "./workbook";

/**
 * How much text is looked at to know which separator the file uses: exactly this much, however the
 * file is split into chunks (ADR 0345).
 */
const SAMPLE_CHARS = 64 * 1024;

// The cap of what a batch weighs lives in `limits.ts`, with the other caps.
export { MAX_BATCH_CHARS, PARSED_BATCH_ROWS, type TextRow };
/**
 * How much text is given to the reader at once. Between one piece and the next it is looked at
 * whether there is already a batch: that way what waits does not depend on the size of the chunks
 * in which the file arrives (a 4 MB chunk of one-character rows is two million rows).
 */
export const PUSH_CHARS = 64 * 1024;

const DELIMITER_CHARS: Readonly<Record<Exclude<Delimiter, "auto">, string>> = {
  comma: ",",
  semicolon: ";",
  tab: "\t",
  pipe: "|",
};

/** Waits for a promise, but ends as soon as it is cancelled. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * The same content, checked as the platform checks it on completing an upload (ADR 0079 and 0100):
 * its beginning has to be text in one of the encodings this reader knows how to read (`ENCODINGS`,
 * those the file connector declares). That way what the upload rejects as "not text" is not loaded
 * by another path either.
 *
 * Each time the content is asked for, its first bytes are gathered, checked and only then
 * delivered: whoever reads receives nothing of a content that did not pass. If it does not pass, it
 * fails with `configuration`.
 */
export function textChecked(upload: UploadedContent): UploadedContent {
  return {
    name: upload.name,
    size: upload.size,
    async *stream() {
      const iterator = upload.stream()[Symbol.asyncIterator]();
      let finished = false;
      try {
        const head = new HeadCollector();
        const held: Uint8Array[] = [];
        let ended = false;
        while (head.missing > 0) {
          const step = await iterator.next();
          if (step.done === true) {
            ended = true;
            break;
          }
          head.add(step.value);
          held.push(step.value);
        }
        if (!looksLikeText(head.head(), ENCODINGS)) {
          throw new SourceError("configuration", "The file is not text", {
            sourceMessage: `the start of the file is not text in ${ENCODINGS.join(" or ")}`,
          });
        }
        yield* held;
        held.length = 0;
        while (!ended) {
          const step = await iterator.next();
          if (step.done === true) break;
          yield step.value;
        }
        finished = true;
      } finally {
        if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
      }
    },
  };
}

function decoderFor(options: FileOptions) {
  // `fatal`: a byte that is not of the encoding is reported, not changed for a question mark
  // without anyone knowing.
  return new TextDecoder(options.encoding, { fatal: true });
}

function notText(options: FileOptions, cause: unknown): SourceError {
  return new SourceError("configuration", "The file is not valid text in this encoding", {
    sourceMessage: `the file is not valid ${options.encoding} text: try another encoding`,
    cause,
  });
}

/**
 * The text rows of a file, in batches. It is cancelled with `signal` and on stopping reading them.
 *
 * A batch comes out when it gathers `PARSED_BATCH_ROWS` rows or `MAX_BATCH_CHARS` of read text, and
 * that is looked at every `PUSH_CHARS`, not every chunk: what waits is at most that cap plus a
 * piece and a row, whatever the size of the chunks the file arrives in. The first comes out as soon
 * as there is a row.
 */
export async function* textRows(
  upload: UploadedContent,
  options: FileOptions,
  signal: AbortSignal,
): AsyncGenerator<TextRow[]> {
  const iterator = upload.stream()[Symbol.asyncIterator]();
  const decoder = decoderFor(options);
  let pending: TextRow[] = [];
  // The text read since the last batch: the most the waiting rows can weigh.
  let pendingChars = 0;
  // The first batch comes out as soon as there is a row: whoever reads needs the header to go on.
  let yielded = false;
  let parser: ReturnType<typeof createCsvParser> | undefined;
  const startParser = (delimiter: string) =>
    createCsvParser(delimiter, (cells, chars) => {
      pending.push({ cells, chars });
    });
  /** Reads a text in pieces and delivers each batch that completes. */
  function* feed(reader: ReturnType<typeof createCsvParser>, text: string): Generator<TextRow[]> {
    for (let from = 0; from < text.length; from += PUSH_CHARS) {
      const piece = text.slice(from, from + PUSH_CHARS);
      pendingChars += piece.length;
      reader.push(piece);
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
    }
  }
  const decode = (chunk: Uint8Array, last: boolean): string => {
    try {
      return decoder.decode(chunk, { stream: !last });
    } catch (cause) {
      throw notText(options, cause);
    }
  };
  let finished = false;
  try {
    // Until there is something to decide the separator with, the chunks wait.
    const head: string[] = [];
    let headChars = 0;
    let ended = false;
    let first = "";
    while (parser === undefined) {
      const step = await untilAborted(iterator.next(), signal);
      if (step.done === true) {
        ended = true;
      } else {
        const piece = decode(step.value, false);
        head.push(piece);
        headChars += piece.length;
      }
      if (ended || options.delimiter !== "auto" || headChars > SAMPLE_CHARS) {
        if (ended) head.push(decode(new Uint8Array(0), true));
        const text = head.join("");
        // When the sample is the whole file, its last row (without a line break) also counts.
        // If not, it was cut anywhere and the last row is half done.
        const delimiter =
          options.delimiter === "auto"
            ? detectDelimiter(text.slice(0, SAMPLE_CHARS), ended && text.length <= SAMPLE_CHARS)
            : DELIMITER_CHARS[options.delimiter];
        parser = startParser(delimiter);
        first = text;
      }
    }
    yield* feed(parser, first);
    // What was already read is not kept: this function lives as long as the reading.
    first = "";
    head.length = 0;
    while (!ended) {
      const step = await untilAborted(iterator.next(), signal);
      if (step.done === true) {
        // What the decoder kept of a split character, if anything was left.
        parser.push(decode(new Uint8Array(0), true));
        ended = true;
      } else {
        yield* feed(parser, decode(step.value, false));
      }
    }
    parser.end();
    finished = true;
    if (pending.length > 0) yield pending;
  } finally {
    // If reading stopped before the end (or it was cancelled), the file is released without
    // waiting.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

/** What each value of a JSON row weighs, so that a batch full of them is one at its cap. */
const VALUE_WEIGHT = Math.ceil(MAX_BATCH_CHARS / MAX_ROW_VALUES);

/**
 * What a JSON row weighs when building batches: its text, or its values if they are many and short.
 * Already read, a `{}` takes up a hundred times its three characters: counting only the text, a
 * batch of such rows went past 1 GB.
 */
const weightOf = (record: JsonRecord): number => Math.max(record.chars, record.size * VALUE_WEIGHT);

/**
 * The rows of a JSON, in batches. Like `textRows`: it is cancelled with `signal` and on stopping
 * reading them, and a batch comes out when it gathers `PARSED_BATCH_ROWS` rows or `MAX_BATCH_CHARS`
 * of weight (`weightOf`).
 */
export async function* jsonRecords(
  upload: UploadedContent,
  options: FileOptions,
  lines: boolean,
  signal: AbortSignal,
): AsyncGenerator<JsonRecord[]> {
  const path = options.recordsPath?.split(".") ?? [];
  if (!lines && path.some((key) => key === "")) {
    throw new SourceError("configuration", "The path to the rows is not valid", {
      sourceMessage: `"${options.recordsPath}" has an empty part: write the properties separated by one dot`,
    });
  }
  const iterator = upload.stream()[Symbol.asyncIterator]();
  const decoder = decoderFor(options);
  let pending: JsonRecord[] = [];
  let pendingChars = 0;
  const parser = createJsonParser({
    lines,
    path,
    onRecord: (record) => {
      pending.push(record);
      pendingChars += weightOf(record);
    },
  });
  const decode = (chunk: Uint8Array, last: boolean): string => {
    try {
      return decoder.decode(chunk, { stream: !last });
    } catch (cause) {
      throw notText(options, cause);
    }
  };
  let finished = false;
  try {
    let ended = false;
    while (!ended) {
      const step = await untilAborted(iterator.next(), signal);
      ended = step.done === true;
      const text = decode(step.done === true ? new Uint8Array(0) : step.value, ended);
      for (let from = 0; from < text.length; from += PUSH_CHARS) {
        parser.push(text.slice(from, from + PUSH_CHARS));
        if (pending.length >= PARSED_BATCH_ROWS || pendingChars >= MAX_BATCH_CHARS) {
          const batch = pending;
          pending = [];
          pendingChars = 0;
          yield batch;
        }
      }
    }
    parser.end();
    finished = true;
    if (pending.length > 0) yield pending;
  } finally {
    // If reading stopped before the end (or it was cancelled), the file is released without
    // waiting.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

export interface ReadFileRequest {
  readonly upload: UploadedContent;
  /** How it is read: text, Excel workbook, JSON or JSON Lines. Without saying it, it is text. */
  readonly kind?: FileKind;
  readonly options: FileOptions;
  readonly typeOverrides: Readonly<Record<string, CommonType>>;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Called once when the result is closed. */
  readonly onClose: () => void;
}

/** The data rows of a file: the header was already taken out. */
async function* dataRows(
  batches: AsyncGenerator<TextRow[]>,
  header: boolean,
  first: TextRow[],
): AsyncGenerator<{ row: Cell[]; chars: number; number: number }[]> {
  // `number` is that of the row in the file, counting the header, as a spreadsheet sees it. A sheet
  // of a workbook brings its own (`line`): its rows without values do not arrive.
  let number = header ? 1 : 0;
  const lift = (rows: TextRow[]) =>
    rows.map(({ cells, chars, line }) => {
      number = line ?? number + 1;
      return { row: cells, chars, number };
    });
  if (first.length > 0) yield lift(first);
  for await (const rows of batches) yield lift(rows);
}

/** Where the text rows come from: each call walks the file from the beginning. */
interface RowSource {
  open(): AsyncGenerator<TextRow[]>;
  readonly cellOptions: CellOptions;
  /** What the error of a file without rows says. */
  readonly empty: string;
}

const cellOptionsOf = (options: FileOptions): CellOptions => ({
  decimalSeparator: options.decimalSeparator,
  dateOrder: options.dateOrder,
  nullText: options.nullText,
});

/**
 * Opens the file and delivers its columns with their type and its rows in batches. It fails with a
 * `configuration` error if the file is empty, is not read as text (or as a workbook) or a value
 * does not fit in its type.
 *
 * An Excel workbook gives text rows (`workbook.ts`) and from there everything is the same: the same
 * inferred types, the same conversion, the same batches. Its numbers are always written with a
 * point, so the chosen decimal mark is not applied; the text that means empty is.
 */
export async function readFile(request: ReadFileRequest): Promise<ResultCursor> {
  const { upload, options, signal } = request;
  if (request.kind === "json" || request.kind === "jsonl") {
    return readJson(request, request.kind === "jsonl");
  }
  if (request.kind === "workbook") {
    const sheet = await openSheet({
      upload,
      sheet: options.sheet,
      ...(request.limits.maxBytesRead === undefined
        ? {}
        : { maxBytes: request.limits.maxBytesRead }),
      signal,
    });
    return readRows(request, {
      open: () => sheet.rows(signal),
      cellOptions: {
        decimalSeparator: "canonical",
        dateOrder: options.dateOrder,
        nullText: options.nullText,
      },
      empty: "the sheet has no values",
    });
  }
  return readRows(request, {
    open: () => textRows(upload, options, signal),
    cellOptions: cellOptionsOf(options),
    empty: "the file is empty",
  });
}

/**
 * A JSON is always walked twice, also with the types already chosen: the columns come from all the
 * rows, so they all have to be seen before delivering the first.
 */
async function readJson(request: ReadFileRequest, lines: boolean): Promise<ResultCursor> {
  const { upload, options, typeOverrides, signal } = request;
  const open = () => jsonRecords(upload, options, lines, signal);
  const cellOptions = cellOptionsOf(options);
  const seen = createJsonColumns({
    depth: options.flattenDepth ?? DEFAULT_FLATTEN_DEPTH,
    cells: cellOptions,
  });
  let count = 0;
  for await (const batch of open()) {
    signal.throwIfAborted();
    for (const record of batch) seen.observe(record.values);
    count += batch.length;
  }
  if (count === 0) {
    throw new SourceError("configuration", "The file has no rows", {
      sourceMessage: "the file has no rows",
    });
  }
  const table = seen.table(typeOverrides);

  async function* rows(): AsyncGenerator<{ row: Cell[]; chars: number; number: number }[]> {
    let number = 0;
    for await (const batch of open()) {
      yield batch.map((record) => {
        number += 1;
        return { row: table.cellsOf(record.values), chars: weightOf(record), number };
      });
    }
  }

  // The text that means empty was already applied, and only to texts.
  return typedCursor(
    request,
    table.columns,
    rows(),
    { ...cellOptions, nullText: null },
    table.readings,
  );
}

async function readRows(request: ReadFileRequest, source: RowSource): Promise<ResultCursor> {
  const { options, typeOverrides } = request;
  const { cellOptions } = source;
  /**
   * Do the values have to be looked at to know how a column of this already chosen type is read?
   */
  const asksFile = (type: CommonType | undefined): boolean =>
    type === "date" || type === "datetime"
      ? cellOptions.dateOrder === "auto"
      : (type === "integer" || type === "decimal" || type === "float") &&
        cellOptions.decimalSeparator === "auto";

  let opened = source.open();
  const next = await opened.next();
  const firstBatch = next.done === true ? [] : next.value;
  const firstRow = firstBatch[0]?.cells;
  if (firstRow === undefined) {
    await opened.return(undefined);
    throw new SourceError("configuration", "The file has no rows", {
      sourceMessage: source.empty,
    });
  }
  const width = firstRow.length;
  const names = options.header
    ? columnNames(firstRow, width)
    : Array.from({ length: width }, (_, index) => `column_${index + 1}`);
  // What comes after the header in the first batch.
  const afterHeader = options.header ? firstBatch.slice(1) : firstBatch;

  const known = names.map((name) =>
    Object.hasOwn(typeOverrides, name) ? typeOverrides[name] : undefined,
  );
  let types: CommonType[];
  let readings: readonly ColumnReading[] | undefined;
  let rows: AsyncGenerator<{ row: Cell[]; chars: number; number: number }[]>;
  if (known.every((type) => type !== undefined) && !known.some((type) => asksFile(type))) {
    types = known as CommonType[];
    rows = dataRows(opened, options.header, afterHeader);
  } else {
    // First pass: look at all the values to know the type of the columns not chosen.
    const inferrer = createTypeInferrer(width, cellOptions);
    try {
      for (const row of afterHeader) inferrer.observe(row.cells);
      for await (const batch of opened) for (const row of batch) inferrer.observe(row.cells);
    } finally {
      await opened.return(undefined);
    }
    const inferred = inferrer.resolve();
    types = inferred.types.map((type, index) => known[index] ?? type);
    readings = inferred.readings;
    // Second pass: the file again, to deliver it.
    opened = source.open();
    const again = await opened.next();
    const rest = again.done === true ? [] : again.value;
    rows = dataRows(opened, options.header, options.header ? rest.slice(1) : rest);
  }

  const columns: ColumnInfo[] = names.map((name, index) => ({
    name,
    type: types[index] ?? "text",
  }));
  return typedCursor(request, columns, rows, cellOptions, readings);
}

/** The text rows converted to the types of their columns, in batches. */
function typedCursor(
  request: ReadFileRequest,
  columns: ColumnInfo[],
  rows: AsyncGenerator<{ row: Cell[]; chars: number; number: number }[]>,
  cellOptions: CellOptions,
  readings?: readonly ColumnReading[],
): ResultCursor {
  const { limits, signal } = request;
  const convert = createRowConverter(columns, cellOptions, readings);
  const batchRows = Math.max(1, limits.maxBatchRows);

  async function* typedBatches(): AsyncGenerator<Row[]> {
    let delivered = 0;
    let batch: Row[] = [];
    let batchChars = 0;
    let batchText = 0;
    try {
      scan: for await (const group of rows) {
        signal.throwIfAborted();
        for (const { row, chars, number } of group) {
          // With the rows that were asked for, nothing more is read: what is left of the file does
          // not matter.
          if (delivered >= limits.maxRows) break scan;
          // The batch is measured by what the already converted values weigh, not only by the file
          // text: a `1e999` is five raw characters and a thousand once converted. And also by the
          // text its rows take up: a short text value retains the piece it came from, so a light
          // batch of long rows in the file would hold the whole file.
          const converted = convert(row, number);
          batch.push(converted.values);
          batchChars += converted.chars;
          batchText += chars;
          delivered += 1;
          if (
            batch.length >= batchRows ||
            batchChars >= MAX_BATCH_CHARS ||
            batchText >= MAX_BATCH_CHARS
          ) {
            const full = batch;
            batch = [];
            batchChars = 0;
            batchText = 0;
            yield full;
          }
        }
      }
      if (batch.length > 0) yield batch;
    } finally {
      await rows.return(undefined);
    }
  }

  return cursorFromBatches(columns, typedBatches(), { onClose: request.onClose });
}
