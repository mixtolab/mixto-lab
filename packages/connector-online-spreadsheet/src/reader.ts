/**
 * De la hoja ya leída a un resultado con tipos.
 *
 * El adaptador entrega el rango entero de una vez (con la comprobación de que no cambió mientras
 * lo armaba, ADR 0128), así que la inferencia mira todas las filas de esa misma lectura y las
 * filas se entregan de esa misma lectura: no hay segunda vuelta a la fuente, y una planilla que
 * cambia mientras se lee no puede dar una tabla cuyos tipos no calcen con sus filas. Los tipos se infieren y se convierten con lo de la tarea 17
 * (`@mixto/source-kit/cells`): los mismos tipos, los mismos nombres de columna, el mismo
 * error cuando un valor no cabe en el tipo que la persona eligió.
 *
 * - Las filas se leen tal como vienen, en el orden de la hoja. Una fila vacía queda como fila de
 *   nulos: no se omite nada en silencio.
 * - El proveedor omite las celdas vacías del final de cada fila: el ancho de la tabla es el de la
 *   fila más ancha, y lo que falta es nulo.
 * - Con encabezados, la primera fila da los nombres: los vacíos y los repetidos reciben uno propio.
 * - Una celda vacía es nulo en todo tipo, también en texto.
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
 * Lo más ancha que puede ser una hoja que se lee: las columnas de la fila más ancha. Es el tope de
 * una tabla de texto (`MAX_ROW_CELLS`, el mismo número que cuida el lector de archivos al leer
 * cada fila); aquí no pasa por ese lector, así que se cuida aquí y falla como error de la fuente,
 * no del almacén.
 */
export const MAX_COLUMNS = MAX_ROW_CELLS;

/** Los números de una planilla llegan con punto, sin más texto que sus cifras. */
const CELL_OPTIONS: CellOptions = { decimalSeparator: "canonical", nullText: null };

export interface ReadGridRequest {
  readonly grid: Grid;
  /** Si la primera fila trae los nombres de las columnas. */
  readonly header: boolean;
  /** Los tipos que la persona corrigió, por nombre de columna. */
  readonly typeOverrides: Readonly<Record<string, CommonType>>;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Se llama una vez cuando el resultado se cierra. */
  readonly onClose: () => void;
}

/** Abre el resultado de una hoja. Falla con `configuration` si el rango no trae nada. */
export function readGrid(request: ReadGridRequest): ResultCursor {
  const { grid, header, typeOverrides, limits, signal } = request;
  const { rows } = grid;
  if (rows.length === 0) {
    throw new SourceError("configuration", "The range has no data", {
      sourceMessage: "the sheet or the range is empty",
    });
  }
  // Un bucle y no `Math.max(...)`: una hoja de medio millón de filas no cabe como argumentos.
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
  // La fila 1 es la primera del rango, con o sin encabezado, como la ve quien mira la planilla.
  const firstNumber = header ? 2 : 1;

  function* batches(): Generator<Row[]> {
    let batch: Row[] = [];
    let batchChars = 0;
    let delivered = 0;
    for (const [index, row] of dataRows.entries()) {
      signal.throwIfAborted();
      // Con las filas que se pidieron, ya no se lee más.
      if (delivered >= limits.maxRows) break;
      // El lote se mide también por lo que pesan los valores ya convertidos (`MAX_BATCH_CHARS`,
      // el tope del lector de archivos), no solo por sus filas: la hoja cabe en el tope de
      // bytes, pero una conversión puede dar un valor mucho más largo que la celda (un `1e999`
      // decimal son mil cifras). El lote se cierra con la fila que lo hace llegar al tope.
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
