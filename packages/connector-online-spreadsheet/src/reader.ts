/**
 * From the already read sheet to a result with types.
 *
 * The adapter delivers the whole range at once (with the check that it did not change while it was being
 * assembled, ADR 0128), so the inference looks at all the rows of that same read and the rows are delivered
 * from that same read: there is no second round to the source, and a spreadsheet that changes while being
 * read cannot give a table whose types do not match its rows. The types are inferred and converted with that
 * of task 17 (`@mixto/source-kit/cells`): the same types, the same column names, the same error when a value
 * does not fit the type the person chose.
 *
 * - The rows are read as they come, in sheet order. An empty row stays as a row of nulls: nothing is silently
 *   left out.
 * - The provider omits the empty cells at the end of each row: the table width is that of the widest row, and
 *   what is missing is null.
 * - With headers, the first row gives the names: the empty and repeated ones receive one of their own.
 * - An empty cell is null in every type, also in text.
 */
import {
  type ColumnInfo,
  type CommonType,
  cursorFromBatches,
  type ExecutionLimits,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import {
  type CellOptions,
  columnNames,
  createRowConverter,
  createTypeInferrer,
} from "@mixto/source-kit/cells";
import { MAX_BATCH_CHARS, MAX_ROW_CELLS } from "@mixto/source-kit/limits";
import type { Cell, Grid } from "./provider";

/**
 * The widest a sheet being read can be: the columns of the widest row. It is the cap of a text
 * table (`MAX_ROW_CELLS`, the same number the file reader watches over when reading each row); here
 * it does not go through that reader, so it is watched over here and fails as a source error, not a
 * store one.
 */
export const MAX_COLUMNS = MAX_ROW_CELLS;

/** The numbers of a spreadsheet arrive with a dot, with no more text than their digits. */
const CELL_OPTIONS: CellOptions = { decimalSeparator: "canonical", nullText: null };

export interface ReadGridRequest {
  readonly grid: Grid;
  /** Whether the first row brings the column names. */
  readonly header: boolean;
  /** The types the person corrected, by column name. */
  readonly typeOverrides: Readonly<Record<string, CommonType>>;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Called once when the result is closed. */
  readonly onClose: () => void;
}

/** Opens the result of a sheet. It fails with `configuration` if the range brings nothing. */
export function readGrid(request: ReadGridRequest): ResultCursor {
  const { grid, header, typeOverrides, limits, signal } = request;
  const { rows } = grid;
  if (rows.length === 0) {
    throw new SourceError("configuration", "The range has no data", {
      sourceMessage: "the sheet or the range is empty",
    });
  }
  // A loop and not `Math.max(...)`: a sheet of half a million rows does not fit as arguments.
  let width = 1;
  for (const row of rows) if (row.length > width) width = row.length;
  if (width > MAX_COLUMNS) {
    throw new SourceError("configuration", "The range has more columns than allowed", {
      sourceMessage: `the range is ${width} columns wide, and the most allowed is ${MAX_COLUMNS}`,
    });
  }
  const names = header
    ? columnNames(rows[0] ?? [], width)
    : Array.from({ length: width }, (_, index) => `column_${index + 1}`);
  const dataRows: readonly (readonly Cell[])[] = header ? rows.slice(1) : rows;

  const known = names.map((name) =>
    Object.hasOwn(typeOverrides, name) ? typeOverrides[name] : undefined,
  );
  let types: CommonType[];
  if (known.every((type) => type !== undefined)) {
    types = known as CommonType[];
  } else {
    const inferrer = createTypeInferrer(width, CELL_OPTIONS);
    for (const row of dataRows) inferrer.observe(row);
    types = inferrer.resolve().types.map((type, index) => known[index] ?? type);
  }
  const columns: ColumnInfo[] = names.map((name, index) => ({
    name,
    type: types[index] ?? "text",
  }));
  const convert = createRowConverter(columns, CELL_OPTIONS);
  const batchRows = Math.max(1, limits.maxBatchRows);
  // Row 1 is the first of the range, with or without a header, as whoever looks at the spreadsheet
  // sees it.
  const firstNumber = header ? 2 : 1;

  function* batches(): Generator<Row[]> {
    let batch: Row[] = [];
    let batchChars = 0;
    let delivered = 0;
    for (const [index, row] of dataRows.entries()) {
      signal.throwIfAborted();
      // With the rows that were requested, no more is read.
      if (delivered >= limits.maxRows) break;
      // The batch is also measured by what the already converted values weigh (`MAX_BATCH_CHARS`,
      // the file reader's cap), not only by its rows: the sheet fits in the byte cap, but a
      // conversion can give a value much longer than the cell (a decimal `1e999` is a thousand
      // digits). The batch is closed with the row that makes it reach the cap.
      const converted = convert(row, firstNumber + index);
      batch.push(converted.values);
      batchChars += converted.chars;
      delivered += 1;
      if (batch.length >= batchRows || batchChars >= MAX_BATCH_CHARS) {
        yield batch;
        batch = [];
        batchChars = 0;
      }
    }
    if (batch.length > 0) yield batch;
  }

  return cursorFromBatches(columns, batches(), {
    stats: () => ({ bytesRead: grid.bytes }),
    onClose: request.onClose,
  });
}
