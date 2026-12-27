/**
 * Leer texto separado por un carácter (CSV y parecidos), a medida que llega, sin tener el archivo
 * entero en memoria. Reglas:
 * - Un valor puede ir entre comillas dobles. Dentro, el separador y los saltos de línea son parte
 *   del valor, y dos comillas seguidas son una comilla. Los saltos de línea de dentro de las
 *   comillas se conservan tal como vienen.
 * - Una comilla en medio de un valor sin comillas es un carácter más.
 * - Una fila termina con `\n`, `\r\n` o `\r`. Una línea en blanco no es una fila.
 * - Un valor sin comillas y vacío es un valor nulo (`null`); entre comillas y vacío (`""`) es un
 *   texto vacío. Así un texto vacío y un dato que falta no se confunden.
 */
import { SourceError } from "@mixto/connectors";
import { type Cell, MAX_CELL_CHARS, MAX_ROW_CELLS, MAX_ROW_CHARS } from "./limits";
import { ownText } from "./own-text";

const QUOTE = 34;
const CR = 13;
const LF = 10;

// Qué es una celda y los topes de una tabla de texto viven en `@mixto/source-kit/limits`: los
// comparte todo conector que arma una tabla desde texto. Se vuelven a exportar para quien los lee
// de aquí.
export { type Cell, MAX_CELL_CHARS, MAX_ROW_CELLS, MAX_ROW_CHARS };

/** En qué punto de un valor va la lectura. */
const State = { Start: 0, Unquoted: 1, Quoted: 2, AfterQuote: 3 } as const;
type State = (typeof State)[keyof typeof State];

/**
 * Recibe cada fila entera. `chars` es cuánto texto del archivo se leyó para llegar a ella desde
 * que terminó la fila anterior: la fila con sus separadores, comillas y salto de línea, más las
 * líneas en blanco que hubo antes. La suma de todas es el archivo, hasta su última fila. (El
 * `\n` de un `\r\n` que llega partido entre dos trozos se le cuenta a la fila siguiente.)
 */
export type RowListener = (cells: Cell[], chars: number) => void;

export interface CsvParser {
  /** Lee otro trozo de texto. Cada fila entera que complete se entrega a `onRow`. */
  push(text: string): void;
  /** No hay más texto: entrega la última fila si quedó una a medias. */
  end(): void;
}

function tooLong(): SourceError {
  return new SourceError("configuration", "A value is longer than allowed", {
    sourceMessage: `a value is longer than ${MAX_CELL_CHARS} characters: check for a quote that never closes`,
  });
}

function tooHeavy(): SourceError {
  return new SourceError("configuration", "A row is longer than allowed", {
    sourceMessage: `a row is longer than ${MAX_ROW_CHARS} characters: check the separator and for a quote that never closes`,
  });
}

function tooWide(): SourceError {
  return new SourceError("configuration", "A row has more values than allowed", {
    sourceMessage: `a row has more than ${MAX_ROW_CELLS} values: check the separator`,
  });
}

/** `delimiter` es un solo carácter. */
export function createCsvParser(delimiter: string, onRow: RowListener): CsvParser {
  const delimiterCode = delimiter.charCodeAt(0);
  let state: State = State.Start;
  let cells: Cell[] = [];
  let current = "";
  let quoted = false;
  // Una fila terminó en `\r` al final de un trozo: si el trozo siguiente empieza con `\n`, es el
  // mismo salto de línea.
  let skipLineFeed = false;
  // Cuánto texto lleva la línea en curso de los trozos anteriores, y cuánto ocuparon las líneas
  // en blanco desde la última fila entregada.
  let lineChars = 0;
  let blankChars = 0;

  /** `chars`: lo que la línea lleva leído hasta este valor, con su separador. */
  const endField = (chars: number) => {
    if (cells.length >= MAX_ROW_CELLS) throw tooWide();
    if (chars > MAX_ROW_CHARS) throw tooHeavy();
    // La celda se copia: un texto cortado del trozo retiene el trozo entero (ADR 0181).
    cells.push(quoted || current !== "" ? ownText(current) : null);
    current = "";
    quoted = false;
  };

  /** `chars`: lo que ocupó la línea entera, con su salto. */
  const endRow = (chars: number) => {
    endField(chars);
    const only = cells.length === 1 ? cells[0] : undefined;
    const row = cells;
    cells = [];
    // Una línea en blanco no es una fila: lo que ocupó se le cuenta a la fila que venga.
    if (row.length === 1 && only === null) {
      blankChars += chars;
      return;
    }
    const span = blankChars + chars;
    blankChars = 0;
    onRow(row, span);
  };

  return {
    push(text) {
      const length = text.length;
      let i = 0;
      if (skipLineFeed && length > 0) {
        if (text.charCodeAt(0) === LF) {
          // El `\n` de un `\r\n` partido entre dos trozos: es del salto de la fila anterior.
          i = 1;
          blankChars += 1;
        }
        skipLineFeed = false;
      }
      // Dónde empieza, en este trozo, la línea en curso.
      let from = i;
      while (i < length) {
        if (state === State.Quoted) {
          const at = text.indexOf('"', i);
          if (at === -1) {
            current += text.slice(i);
            if (current.length > MAX_CELL_CHARS) throw tooLong();
            i = length;
            break;
          }
          current += text.slice(i, at);
          if (current.length > MAX_CELL_CHARS) throw tooLong();
          i = at + 1;
          state = State.AfterQuote;
          continue;
        }
        if (state === State.AfterQuote) {
          if (text.charCodeAt(i) === QUOTE) {
            current += '"';
            i += 1;
            state = State.Quoted;
            continue;
          }
          // La comilla cerraba el valor. Lo que siga se lee como en un valor sin comillas.
          state = State.Unquoted;
        } else if (state === State.Start) {
          if (text.charCodeAt(i) === QUOTE) {
            quoted = true;
            state = State.Quoted;
            i += 1;
            continue;
          }
          state = State.Unquoted;
        }
        let j = i;
        while (j < length) {
          const code = text.charCodeAt(j);
          if (code === delimiterCode || code === LF || code === CR) break;
          j += 1;
        }
        if (j > i) {
          current += text.slice(i, j);
          if (current.length > MAX_CELL_CHARS) throw tooLong();
        }
        if (j === length) {
          i = length;
          break;
        }
        const code = text.charCodeAt(j);
        i = j + 1;
        state = State.Start;
        if (code === delimiterCode) {
          endField(lineChars + (i - from));
          continue;
        }
        if (code === CR) {
          if (i < length) {
            if (text.charCodeAt(i) === LF) i += 1;
          } else {
            skipLineFeed = true;
          }
        }
        const chars = lineChars + (i - from);
        lineChars = 0;
        from = i;
        endRow(chars);
      }
      // Lo que quedó de la línea en curso sigue en el trozo que venga.
      lineChars += i - from;
    },

    end() {
      if (state === State.Quoted) {
        throw new SourceError("configuration", "A quoted value is never closed", {
          sourceMessage: "the file ends inside a quoted value",
        });
      }
      const chars = lineChars;
      lineChars = 0;
      if (state !== State.Start || cells.length > 0 || current !== "" || quoted) endRow(chars);
      state = State.Start;
    },
  };
}

const CANDIDATES = [",", ";", "\t", "|"] as const;
const SAMPLE_ROWS = 30;

/**
 * Qué separador usa un texto, mirando sus primeras filas: el que parte las filas en el mismo
 * número de valores, y más de uno. Si ninguno sirve, la coma.
 *
 * `complete` dice si `sample` es el archivo entero. Si lo es, se termina de leer (`end()`) antes de
 * decidir: la última fila, sin salto de línea, cuenta. Si es solo el comienzo, su último trozo
 * puede estar a medias y no cuenta, salvo que no haya ninguna fila entera (una primera línea más
 * larga que la muestra): esa fila a medias es lo único que hay para decidir. Aunque termine con
 * un valor entre comillas que no se cierra, eso no descarta el separador: las filas anteriores ya
 * hablaron.
 */
export function detectDelimiter(sample: string, complete = true): string {
  let best: string = ",";
  let bestScore = 0;
  for (const candidate of CANDIDATES) {
    const widths = new Map<number, number>();
    let rows = 0;
    const parser = createCsvParser(candidate, (cells) => {
      if (rows >= SAMPLE_ROWS) return;
      rows += 1;
      widths.set(cells.length, (widths.get(cells.length) ?? 0) + 1);
    });
    try {
      parser.push(sample);
    } catch {
      // Con este separador el texto no se puede leer: no es el elegido.
      continue;
    }
    if (complete || rows === 0) {
      try {
        parser.end();
      } catch {
        // Una última fila con comillas sin cerrar, o demasiado ancha, no se cuenta. Lo que se
        // leyó antes sigue valiendo.
      }
    }
    let score = 0;
    for (const [width, count] of widths) {
      if (width > 1 && count * 1000 + width > score) score = count * 1000 + width;
    }
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
