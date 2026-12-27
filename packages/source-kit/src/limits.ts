/**
 * Los topes de una tabla que se lee como texto, y qué es una celda. Los comparten los conectores
 * que arman una tabla desde texto (un archivo, una hoja de una planilla en línea): el mismo
 * número en todos, definido una sola vez.
 */

/** Un valor de una celda: su texto, o `null` si venía vacío y sin comillas. */
export type Cell = string | null;

/**
 * Una fila de texto y lo que ocupa en el archivo: lo que pesa mientras espera en un lote. `line`
 * es su número en el archivo, cuando no es el orden en que llega (en una hoja de un libro, una
 * fila sin valores no llega, pero tiene su número).
 */
export interface TextRow {
  readonly cells: Cell[];
  readonly chars: number;
  readonly line?: number;
}

/** Filas de texto que se juntan antes de entregarlas. */
export const PARSED_BATCH_ROWS = 2000;

/** Lo más largo que puede ser un valor. Con una comilla sin cerrar, el archivo entero lo sería. */
export const MAX_CELL_CHARS = 1_000_000;

/**
 * Los valores que puede traer una fila: el ancho de la tabla más ancha que se carga. Sin tope,
 * una línea de puros separadores arma una fila de millones de valores, y todo lo que después se
 * hace por columna (nombres, tipos) cuesta eso mismo por cada fila.
 */
export const MAX_ROW_CELLS = 1000;

/**
 * Lo más que ocupa una fila, en caracteres: tal como viene en el archivo (con sus separadores y
 * comillas) y también ya convertida. Sin este tope, una fila de mil valores de un millón de
 * caracteres son mil millones en memoria de una vez, y lo único que la acotaba era el tamaño que
 * la instalación acepta al subir. Es el mismo tope de un lote: un lote nunca pesa más que dos.
 */
export const MAX_ROW_CHARS = 8 * 1024 * 1024;

/**
 * Lo más que pesa un lote, en caracteres, además del tope de filas. Con filas muy largas, un
 * lote contado solo en filas sería el archivo entero en memoria. Se mide dos veces, y corta lo
 * que llegue primero: lo que pesan los valores ya convertidos y lo que ocupan sus filas en el
 * archivo (un valor de texto es un pedazo del trozo leído, y mientras viva retiene ese trozo).
 */
export const MAX_BATCH_CHARS = 8 * 1024 * 1024;
