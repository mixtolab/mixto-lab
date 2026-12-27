/**
 * Leer un archivo con filas y columnas (de texto, un libro de Excel o un JSON): sus filas de texto,
 * por lotes, y de ahí las filas con tipo. Es la misma lectura para un archivo que sube una persona y para uno que se lee de
 * afuera (un enlace, una carpeta en la nube, un almacén de objetos): el mismo contenido da la misma
 * tabla por los dos caminos.
 *
 * Un archivo se recorre una vez cuando se sabe el tipo de cada columna (la persona los eligió en
 * la vista previa) y dos veces cuando no: la primera para averiguarlos mirando todos los
 * valores, la segunda para entregar las filas. Nunca se tiene el archivo entero en memoria: lo
 * que se retiene es un lote de filas y lo que cada columna sabe de sí misma.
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

/** Cuánto texto se mira para saber qué separador usa el archivo. */
const SAMPLE_BYTES = 64 * 1024;

// El tope de lo que pesa un lote vive en `limits.ts`, con los demás topes.
export { MAX_BATCH_CHARS, PARSED_BATCH_ROWS, type TextRow };
/**
 * Cuánto texto se le da al lector de una vez. Entre un pedazo y el siguiente se mira si ya hay
 * un lote: así lo que espera no depende del tamaño de los trozos en que llegue el archivo (un
 * trozo de 4 MB de filas de un carácter son dos millones de filas).
 */
export const PUSH_CHARS = 64 * 1024;

const DELIMITER_CHARS: Readonly<Record<Exclude<Delimiter, "auto">, string>> = {
  comma: ",",
  semicolon: ";",
  tab: "\t",
  pipe: "|",
};

/** Espera una promesa, pero termina apenas se cancela. */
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
 * El mismo contenido, revisado como lo revisa la plataforma al completar una subida (ADR 0079 y
 * 0100): su comienzo tiene que ser texto en alguna de las codificaciones que este lector sabe leer
 * (`ENCODINGS`, las que declara el conector de archivos). Así lo que la subida rechaza como "no es
 * texto" tampoco se carga por otro camino.
 *
 * Cada vez que se pide el contenido se juntan sus primeros bytes, se revisan y recién entonces se
 * entregan: quien lee no recibe nada de un contenido que no pasó. Si no pasa, falla con
 * `configuration`.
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
  // `fatal`: un byte que no es de la codificación se avisa, no se cambia por un signo de
  // pregunta sin que nadie lo sepa.
  return new TextDecoder(options.encoding, { fatal: true });
}

function notText(options: FileOptions, cause: unknown): SourceError {
  return new SourceError("configuration", "The file is not valid text in this encoding", {
    sourceMessage: `the file is not valid ${options.encoding} text: try another encoding`,
    cause,
  });
}

/**
 * Las filas de texto de un archivo, en lotes. Se cancela con `signal` y al dejar de leerlas.
 *
 * Un lote sale cuando junta `PARSED_BATCH_ROWS` filas o `MAX_BATCH_CHARS` de texto leído, y eso
 * se mira cada `PUSH_CHARS`, no cada trozo: lo que espera es a lo más ese tope más un pedazo y
 * una fila, llegue el archivo en trozos del tamaño que sea. El primero sale apenas hay una fila.
 */
export async function* textRows(
  upload: UploadedContent,
  options: FileOptions,
  signal: AbortSignal,
): AsyncGenerator<TextRow[]> {
  const iterator = upload.stream()[Symbol.asyncIterator]();
  const decoder = decoderFor(options);
  let pending: TextRow[] = [];
  // El texto leído desde el último lote: lo más que pueden pesar las filas que esperan.
  let pendingChars = 0;
  // El primer lote sale apenas hay una fila: quien lee necesita el encabezado para seguir.
  let yielded = false;
  let parser: ReturnType<typeof createCsvParser> | undefined;
  const startParser = (delimiter: string) =>
    createCsvParser(delimiter, (cells, chars) => {
      pending.push({ cells, chars });
    });
  /** Lee un texto de a pedazos y entrega cada lote que se complete. */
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
    // Hasta tener con qué decidir el separador, los trozos esperan.
    const head: string[] = [];
    let headBytes = 0;
    let ended = false;
    let first = "";
    while (parser === undefined) {
      const step = await untilAborted(iterator.next(), signal);
      if (step.done === true) {
        ended = true;
      } else {
        head.push(decode(step.value, false));
        headBytes += step.value.byteLength;
      }
      if (ended || options.delimiter !== "auto" || headBytes >= SAMPLE_BYTES) {
        if (ended) head.push(decode(new Uint8Array(0), true));
        const text = head.join("");
        // `ended`: la muestra es el archivo entero, así que su última fila (sin salto de línea)
        // también cuenta. Si no, se cortó en cualquier parte y la última fila está a medias.
        const delimiter =
          options.delimiter === "auto"
            ? detectDelimiter(text, ended)
            : DELIMITER_CHARS[options.delimiter];
        parser = startParser(delimiter);
        first = text;
      }
    }
    yield* feed(parser, first);
    // Lo ya leído no se guarda: esta función vive lo que dura la lectura.
    first = "";
    head.length = 0;
    while (!ended) {
      const step = await untilAborted(iterator.next(), signal);
      if (step.done === true) {
        // Lo que el decodificador guardaba de un carácter partido, si algo quedó.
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
    // Si se dejó de leer antes del final (o se canceló), el archivo se suelta sin esperar.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

/** Lo que pesa cada valor de una fila de JSON, para que un lote lleno de ellos sea uno en su tope. */
const VALUE_WEIGHT = Math.ceil(MAX_BATCH_CHARS / MAX_ROW_VALUES);

/**
 * Lo que pesa una fila de JSON al armar lotes: su texto, o sus valores si son muchos y cortos. Ya
 * leído, un `{}` ocupa cien veces sus tres caracteres: contando solo el texto, un lote de filas así
 * pasaba de 1 GB.
 */
const weightOf = (record: JsonRecord): number => Math.max(record.chars, record.size * VALUE_WEIGHT);

/**
 * Las filas de un JSON, en lotes. Como `textRows`: se cancela con `signal` y al dejar de leerlas, y
 * un lote sale cuando junta `PARSED_BATCH_ROWS` filas o `MAX_BATCH_CHARS` de peso (`weightOf`).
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
    // Si se dejó de leer antes del final (o se canceló), el archivo se suelta sin esperar.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

export interface ReadFileRequest {
  readonly upload: UploadedContent;
  /** Cómo se lee: texto, libro de Excel, JSON o JSON Lines. Sin decirlo, es de texto. */
  readonly kind?: FileKind;
  readonly options: FileOptions;
  readonly typeOverrides: Readonly<Record<string, CommonType>>;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Se llama una vez cuando el resultado se cierra. */
  readonly onClose: () => void;
}

/** Las filas de datos de un archivo: el encabezado ya se sacó. */
async function* dataRows(
  batches: AsyncGenerator<TextRow[]>,
  header: boolean,
  first: TextRow[],
): AsyncGenerator<{ row: Cell[]; chars: number; number: number }[]> {
  // `number` es el de la fila en el archivo, contando el encabezado, como lo ve una planilla. Una
  // hoja de un libro trae el suyo (`line`): sus filas sin valores no llegan.
  let number = header ? 1 : 0;
  const lift = (rows: TextRow[]) =>
    rows.map(({ cells, chars, line }) => {
      number = line ?? number + 1;
      return { row: cells, chars, number };
    });
  if (first.length > 0) yield lift(first);
  for await (const rows of batches) yield lift(rows);
}

/** De dónde salen las filas de texto: cada llamada recorre el archivo desde el comienzo. */
interface RowSource {
  open(): AsyncGenerator<TextRow[]>;
  readonly cellOptions: CellOptions;
  /** Lo que dice el error de un archivo sin filas. */
  readonly empty: string;
}

const cellOptionsOf = (options: FileOptions): CellOptions => ({
  decimalSeparator: options.decimalSeparator,
  dateOrder: options.dateOrder,
  nullText: options.nullText,
});

/**
 * Abre el archivo y entrega sus columnas con su tipo y sus filas por lotes. Falla con un error de
 * `configuration` si el archivo está vacío, no se lee como texto (o como libro) o un valor no cabe
 * en su tipo.
 *
 * Un libro de Excel da filas de texto (`workbook.ts`) y desde ahí todo es igual: los mismos tipos
 * inferidos, la misma conversión, los mismos lotes. Sus números siempre se escriben con punto,
 * así que la marca decimal elegida no se aplica; el texto que significa vacío, sí.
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
 * Un JSON se recorre siempre dos veces, también con los tipos ya elegidos: las columnas salen de
 * todas las filas, así que hay que verlas todas antes de entregar la primera.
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

  // El texto que significa vacío ya se aplicó, y solo a los textos.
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
  /** ¿Hay que mirar los valores para saber cómo se lee una columna de este tipo ya elegido? */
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
  // Lo que viene después del encabezado en el primer lote.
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
    // Primera vuelta: mirar todos los valores para saber el tipo de las columnas sin elegir.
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
    // Segunda vuelta: el archivo otra vez, para entregarlo.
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

/** Las filas de texto convertidas a los tipos de sus columnas, por lotes. */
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
          // Con las filas que se pidieron, ya no se lee más: lo que quede del archivo no importa.
          if (delivered >= limits.maxRows) break scan;
          // El lote se mide por lo que pesan los valores ya convertidos, no solo por el texto del
          // archivo: un `1e999` son cinco caracteres crudos y mil ya convertido. Y también por el
          // texto que ocupan sus filas: un valor corto de texto retiene el trozo de donde salió,
          // así que un lote liviano de filas largas en el archivo tendría el archivo entero.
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
