/**
 * Dates, times and dates with time of a spreadsheet: from the serial number to the text the type
 * inference reads (ADR 0128).
 *
 * A spreadsheet stores a date as a number: the days since 30 December 1899 (the year 1900 counts as
 * common, so that is the epoch and there is no correction), and the decimal part is the time as a
 * fraction of the day. The number brings no zone: it is what the spreadsheet's clock shows. That is
 * why a date with time comes out as a clock time without a zone (`YYYY-MM-DDTHH:mm:ss`, the same
 * form in which a `timestamp` without a zone from another source arrives at Mixto Lab): an instant
 * is not invented.
 *
 * Which cell is a date is not said by the number but by the cell format (`DATE`, `TIME`,
 * `DATE_TIME`): the adapter gives it, which here only converts.
 */

/** The cell formats that say their number is a date, a time or both. */
export type DateKind = "DATE" | "TIME" | "DATE_TIME";

const DAY_MS = 86_400_000;
/** 00:00 of 30 December 1899 (UTC), the epoch of serial numbers. */
const EPOCH_MS = Date.UTC(1899, 11, 30);
/** The first and last day that fit in a `date` type: 0001-01-01 and 9999-12-31. */
const FIRST_DAY_MS = -62_135_596_800_000;
const LAST_DAY_MS = 253_402_214_400_000;

const pad = (n: number, size = 2) => String(n).padStart(size, "0");

/**
 * `.123`, without trailing zeros, or nothing if there is no fraction: that way it is written in one
 * single way.
 */
function fractionOf(ms: number): string {
  return ms === 0 ? "" : `.${pad(ms, 3).replace(/0+$/, "")}`;
}

/** `HH:mm:ss[.fraction]` of the milliseconds of a day (0 to 86,399,999). */
function clockOf(msOfDay: number): string {
  const hours = Math.floor(msOfDay / 3_600_000);
  const minutes = Math.floor((msOfDay % 3_600_000) / 60_000);
  const seconds = Math.floor((msOfDay % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${fractionOf(msOfDay % 1000)}`;
}

/**
 * The text of a cell with a date format, or `null` if its number does not fit as what the format
 * says and it has to be left as is (the value is never lost):
 * - `DATE` with a whole day is `YYYY-MM-DD`; with a time, it comes out with the time (if not, it
 *   would be lost).
 * - `DATE_TIME` is always a date with time, even if it is midnight.
 * - `TIME` from 00:00 to 24:00 (not reaching it) is `HH:mm:ss`. A duration (`[h]:mm`, which may go
 *   over a day or be negative) comes out as elapsed hours, `36:00:00`: text, as before.
 * - A day outside years 1 to 9999 fits in none: `null`.
 *
 * The fraction is rounded to the millisecond (08:15:30 is not exact in a floating point number),
 * and what is left less than half a millisecond from midnight moves to the next day.
 */
export function textOfSerial(serial: number, kind: DateKind): string | null {
  if (!Number.isFinite(serial)) return null;
  const total = Math.round(serial * DAY_MS);
  if (!Number.isSafeInteger(total)) return null;
  const days = Math.floor(total / DAY_MS);
  const msOfDay = total - days * DAY_MS;

  if (kind === "TIME") {
    if (days === 0) return clockOf(msOfDay);
    const elapsed = Math.abs(total);
    const hours = Math.floor(elapsed / 3_600_000);
    const rest = clockOf(elapsed % 3_600_000).slice(3);
    return `${total < 0 ? "-" : ""}${pad(hours)}:${rest}`;
  }

  const dayMs = EPOCH_MS + days * DAY_MS;
  if (dayMs < FIRST_DAY_MS || dayMs > LAST_DAY_MS) return null;
  const day = new Date(dayMs);
  const date = `${pad(day.getUTCFullYear(), 4)}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
  if (kind === "DATE" && msOfDay === 0) return date;
  return `${date}T${clockOf(msOfDay)}`;
}

// ── The rectangle of a read, in A1 notation ────────────────────────────────────────────

/** The letters of a column (0 is `A`, 26 is `AA`). */
export function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Where a read starts: row and column, from zero. */
export interface Corner {
  readonly row: number;
  readonly column: number;
}

/**
 * The range the person wrote, in the only form in which it is known where it starts: columns and
 * rows from lowest to highest (`D10:A1` is `A1:D10`, `20:3` is `3:20`, `D5:B` is `B5:D`), with the
 * letters in uppercase and the rows without leading zeros. That way the corner does not depend on
 * the provider ordering or not a range written backwards: formats are requested of the same cells
 * the values arrive from.
 *
 * `null` if it cannot be located: a row zero, or a first side without a row with a second one with
 * a row (`A:D5`, which may as well be `A1:D5` as `A5:D`). That range is rejected before asking
 * anything.
 */
export function canonicalRange(range: string): string | null {
  const rows = /^([0-9]+):([0-9]+)$/.exec(range);
  if (rows !== null) {
    const from = Number(rows[1]);
    const to = Number(rows[2]);
    if (from < 1 || to < 1) return null;
    return `${Math.min(from, to)}:${Math.max(from, to)}`;
  }
  const cells = /^([A-Za-z]+)([0-9]*)(?::([A-Za-z]+)([0-9]*))?$/.exec(range);
  if (cells === null) return null;
  const [, firstLetters = "", firstDigits = "", secondLetters, secondDigits = ""] = cells;
  if (
    (firstDigits !== "" && Number(firstDigits) < 1) ||
    (secondDigits !== "" && Number(secondDigits) < 1)
  ) {
    return null;
  }
  if (secondLetters === undefined) {
    return `${firstLetters.toUpperCase()}${firstDigits === "" ? "" : Number(firstDigits)}`;
  }
  // Without a row on the first side and with a row on the second it is not known where it starts.
  if (firstDigits === "" && secondDigits !== "") return null;
  const left = columnLetters(Math.min(columnIndex(firstLetters), columnIndex(secondLetters)));
  const right = columnLetters(Math.max(columnIndex(firstLetters), columnIndex(secondLetters)));
  if (firstDigits === "") return `${left}:${right}`;
  if (secondDigits === "") return `${left}${Number(firstDigits)}:${right}`;
  const top = Math.min(Number(firstDigits), Number(secondDigits));
  const bottom = Math.max(Number(firstDigits), Number(secondDigits));
  return `${left}${top}:${right}${bottom}`;
}

/**
 * The top left corner of a range already ordered by `canonicalRange` (`B2`, `A1:D500`, `A:D`,
 * `3:20`). Without a range, or without a row or a column on its first side, it starts at the first
 * one. The values of a read start there, as the documentation says: they are delivered from the
 * first cell of the range.
 */
export function cornerOf(range: string | null): Corner {
  if (range === null) return { row: 0, column: 0 };
  const first = range.split(":")[0] ?? "";
  const match = /^([A-Za-z]*)([0-9]*)$/.exec(first);
  const letters = match?.[1] ?? "";
  const digits = match?.[2] ?? "";
  return {
    row: digits === "" ? 0 : Math.max(0, Number(digits) - 1),
    column: letters === "" ? 0 : columnIndex(letters),
  };
}

/**
 * The rectangle the rows read take up, in A1 notation with the sheet between quotes: from the
 * corner of the range, `rows` rows and `width` columns. It is the only thing that has to be
 * requested to know the format of the cells that arrived.
 */
export function rectangleOf(
  sheetName: string,
  corner: Corner,
  rows: number,
  width: number,
): string {
  const name = `'${sheetName.replaceAll("'", "''")}'`;
  const from = `${columnLetters(corner.column)}${corner.row + 1}`;
  const to = `${columnLetters(corner.column + width - 1)}${corner.row + rows}`;
  return `${name}!${from}:${to}`;
}
