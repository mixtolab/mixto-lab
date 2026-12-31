/**
 * Reading text separated by a character (CSV and the like), as it arrives, without having the whole
 * file in memory. Rules:
 * - A value may go in double quotes. Inside, the separator and line breaks are part of the value,
 *   and two quotes in a row are one quote. Line breaks inside the quotes are kept as they come.
 * - A quote in the middle of a value without quotes is one more character.
 * - A row ends with `\n`, `\r\n` or `\r`. A blank line is not a row.
 * - A value without quotes and empty is a null value (`null`); in quotes and empty (`""`) it is an
 *   empty text. That way an empty text and missing data are not confused.
 */
import { SourceError } from "@mixto/connectors";
import { type Cell, MAX_CELL_CHARS, MAX_ROW_CELLS, MAX_ROW_CHARS } from "./limits";
import { ownText } from "./own-text";

const QUOTE = 34;
const CR = 13;
const LF = 10;

// What a cell is and the caps of a text table live in `@mixto/source-kit/limits`: every connector
// that builds a table from text shares them. They are exported again for whoever reads them from
// here.
export { type Cell, MAX_CELL_CHARS, MAX_ROW_CELLS, MAX_ROW_CHARS };

/** At which point of a value the reading is. */
const State = { Start: 0, Unquoted: 1, Quoted: 2, AfterQuote: 3 } as const;
type State = (typeof State)[keyof typeof State];

/**
 * Receives each whole row. `chars` is how much text of the file was read to reach it since the
 * previous row ended: the row with its separators, quotes and line break, plus the blank lines
 * there were before. The sum of all is the file, up to its last row. (The `\n` of a `\r\n` that
 * arrives split between two chunks is counted to the next row.)
 */
export type RowListener = (cells: Cell[], chars: number) => void;

export interface CsvParser {
  /** Reads another piece of text. Each whole row it completes is delivered to `onRow`. */
  push(text: string): void;
  /** There is no more text: it delivers the last row if one was left half done. */
  end(): void;
  /** Whether what was read so far stops inside a quoted value. */
  insideQuotes(): boolean;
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

/** `delimiter` is a single character. */
export function createCsvParser(delimiter: string, onRow: RowListener): CsvParser {
  const delimiterCode = delimiter.charCodeAt(0);
  let state: State = State.Start;
  let cells: Cell[] = [];
  let current = "";
  let quoted = false;
  // A row ended in `\r` at the end of a chunk: if the next chunk starts with `\n`, it is the same
  // line break.
  let skipLineFeed = false;
  // How much text the current line carries from previous chunks, and how much the blank lines took
  // since the last delivered row.
  let lineChars = 0;
  let blankChars = 0;

  /** `chars`: what the line has read up to this value, with its separator. */
  const endField = (chars: number) => {
    if (cells.length >= MAX_ROW_CELLS) throw tooWide();
    if (chars > MAX_ROW_CHARS) throw tooHeavy();
    // The cell is copied: a text cut from the chunk retains the whole chunk (ADR 0181).
    cells.push(quoted || current !== "" ? ownText(current) : null);
    current = "";
    quoted = false;
  };

  /** `chars`: what the whole line took up, with its break. */
  const endRow = (chars: number) => {
    endField(chars);
    const only = cells.length === 1 ? cells[0] : undefined;
    const row = cells;
    cells = [];
    // A blank line is not a row: what it took up is counted to the row that comes.
    if (row.length === 1 && only === null) {
      blankChars += chars;
      return;
    }
    const span = blankChars + chars;
    blankChars = 0;
    onRow(row, span);
  };

  return {
    insideQuotes: () => state === State.Quoted,

    push(text) {
      const length = text.length;
      let i = 0;
      if (skipLineFeed && length > 0) {
        if (text.charCodeAt(0) === LF) {
          // The `\n` of a `\r\n` split between two chunks: it belongs to the break of the previous
          // row.
          i = 1;
          blankChars += 1;
        }
        skipLineFeed = false;
      }
      // Where, in this chunk, the current line starts.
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
          // The quote closed the value. What follows is read as in a value without quotes.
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
      // What was left of the current line goes on in the chunk that comes.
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
/** Ranks above any number of values that a row can have next to the count of rows. */
const QUOTE_OPENED = 999;

/**
 * Which separator a text uses, looking at its first rows: the one that splits the rows into the
 * same number of values, and more than one. If none serves, the comma.
 *
 * `complete` says whether `sample` is the whole file. If it is, it is read to the end (`end()`)
 * before deciding: the last row, without a line break, counts. If it is only the beginning, its
 * last piece may be half done and does not count, unless there is no whole row (a first line longer
 * than the sample): that half row is the only thing there is to decide with. Even if it ends with a
 * quoted value that is not closed, that does not discard the separator: the earlier rows have
 * already spoken.
 *
 * With no whole row, a separator that stops inside a quoted value, after other values, is the one
 * that opened that quote: for the rest it is one more character, and what they split is the text
 * inside it. It goes above any reading of a single row, and below two rows that agree (ADR 0345).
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
      // With this separator the text cannot be read: it is not the chosen one.
      continue;
    }
    const cutInQuotes = !complete && rows === 0 && parser.insideQuotes();
    if (complete || rows === 0) {
      try {
        // The quote is closed only to count the values of the half row.
        if (cutInQuotes) parser.push('"');
        parser.end();
      } catch {
        // A last row with unclosed quotes, or too wide, is not counted. What was read before still
        // holds.
      }
    }
    let score = 0;
    for (const [width, count] of widths) {
      if (width < 2) continue;
      const reading = count * 1000 + (cutInQuotes ? QUOTE_OPENED : width);
      if (reading > score) score = reading;
    }
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
