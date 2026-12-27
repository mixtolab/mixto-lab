/**
 * Las fechas de una comparación de período (tarea 7 de F2, ADR 0162): con qué fecha se compara
 * cada fecha, y qué rango hay que pedirle a la fuente. Las dos reglas de alineado:
 *
 * - **Desplazamiento** (`shift`): tantos días, semanas, meses o años atrás.
 * - **Calendario propio** (`calendar`): un dataset del usuario dice qué fecha se compara con cuál.
 *
 * El producto no trae ninguna regla fija: la elige quien arma la página. Aquí no se lee nada, no
 * se mira el reloj y no hay zona horaria escrita: todo llega de quien llama.
 *
 * Una fecha puede no tener con qué compararse (el 31 de marzo contra febrero, el 29 de febrero
 * contra un año sin él): entonces su pareja es `null`. Nunca se toma "la más parecida", porque la
 * misma fecha anterior quedaría contada dos veces.
 */
import { AppError, type DocumentProblem, jsonPointer, MAX_DOCUMENT_PROBLEMS } from "@mixto/core";
import {
  addDays,
  type DateRange,
  dayNumber,
  fromDayNumber,
  isCalendarDate,
  rangeLength,
} from "./dates";

export type ShiftUnit = "day" | "week" | "month" | "year";

export interface ShiftRule {
  readonly kind: "shift";
  /** Cuántas unidades atrás: un entero de 1 en adelante. */
  readonly amount: number;
  readonly unit: ShiftUnit;
}

/** Tope de días de un rango que se compara con un calendario propio: cien años. */
export const CALENDAR_MAX_DAYS = 36_600;

// ── Meses ──────────────────────────────────────────────────────────────────────────────

interface Month {
  readonly year: number;
  readonly month: number;
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

const dateText = ({ year, month }: Month, day: number): string =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

const partsOf = (date: string): Month & { day: number } => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
  day: Number(date.slice(8, 10)),
});

const outOfCalendar = (): AppError =>
  new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
    details: { reason: "date_out_of_range" },
  });

function monthsBack({ year, month }: Month, months: number): Month {
  const index = year * 12 + (month - 1) - months;
  const target = { year: Math.floor(index / 12), month: (((index % 12) + 12) % 12) + 1 };
  if (target.year < 1 || target.year > 9999) throw outOfCalendar();
  return target;
}

function lastDayOf(month: Month): number {
  // El largo del mes lo dice `isCalendarDate`: la regla de los bisiestos vive en un solo lugar.
  for (let day = 31; day > 28; day -= 1) {
    if (isCalendarDate(dateText(month, day))) return day;
  }
  return 28;
}

const isMonthStart = (date: string): boolean => date.endsWith("-01");

const isMonthEnd = (date: string): boolean => partsOf(date).day === lastDayOf(partsOf(date));

/** Meses enteros: del primer día de un mes al último de otro (o del mismo). */
export const isWholeMonths = (range: DateRange): boolean =>
  isMonthStart(range.from) && isMonthEnd(range.to);

// ── Desplazamiento ─────────────────────────────────────────────────────────────────────

function checkShift(rule: ShiftRule): void {
  if (!Number.isSafeInteger(rule.amount) || rule.amount < 1) {
    throw new AppError("validation_failed", "A shift needs a positive whole amount", {
      details: { reason: "invalid_shift" },
    });
  }
}

const monthsOf = (rule: ShiftRule): number => rule.amount * (rule.unit === "year" ? 12 : 1);

const daysOf = (rule: ShiftRule): number => rule.amount * (rule.unit === "week" ? 7 : 1);

/**
 * La fecha con la que se compara `date`, o `null` si no existe. En días y semanas es aritmética de
 * días. En meses y años es el mismo número de día, y `null` si ese mes no lo tiene.
 */
export function shiftDate(date: string, rule: ShiftRule): string | null {
  checkShift(rule);
  if (rule.unit === "day" || rule.unit === "week") return addDays(date, -daysOf(rule));
  const { day } = partsOf(date);
  const target = monthsBack(partsOf(date), monthsOf(rule));
  return day <= lastDayOf(target) ? dateText(target, day) : null;
}

/**
 * El rango que se le pide a la fuente para comparar `range`. Toda pareja que dé `shiftDate` para
 * una fecha de `range` cae dentro de él. `null` si ninguna fecha del rango tiene pareja.
 *
 * Con meses y años, un extremo que no existe se acerca hacia adentro del rango (el principio al mes
 * siguiente, el final al último día del mes). Si el rango son meses enteros, se compara contra meses
 * enteros: febrero entero contra enero entero, aunque enero tenga tres días más. Esos días no tienen
 * fecha actual y quedan en el total de la comparación, no en la serie.
 */
export function shiftRange(range: DateRange, rule: ShiftRule): DateRange | null {
  checkShift(rule);
  if (rangeLength(range) < 1) return null;
  if (rule.unit === "day" || rule.unit === "week") {
    const days = daysOf(rule);
    return { from: addDays(range.from, -days), to: addDays(range.to, -days) };
  }
  const months = monthsOf(rule);
  const first = monthsBack(partsOf(range.from), months);
  const last = monthsBack(partsOf(range.to), months);
  if (isWholeMonths(range)) {
    return { from: dateText(first, 1), to: dateText(last, lastDayOf(last)) };
  }
  const from =
    partsOf(range.from).day <= lastDayOf(first)
      ? dateText(first, partsOf(range.from).day)
      : addDays(dateText(first, lastDayOf(first)), 1);
  const to = dateText(last, Math.min(partsOf(range.to).day, lastDayOf(last)));
  return from <= to ? { from, to } : null;
}

/**
 * El período anterior al rango, como regla de desplazamiento. Meses enteros retroceden tantos meses
 * como tiene el rango (el mes anterior, el trimestre anterior, el año anterior); cualquier otro
 * rango retrocede tantos días como dura.
 */
export function previousPeriodRule(range: DateRange): ShiftRule {
  if (isWholeMonths(range)) {
    const from = partsOf(range.from);
    const to = partsOf(range.to);
    const amount = to.year * 12 + to.month - (from.year * 12 + from.month) + 1;
    return { kind: "shift", amount, unit: "month" };
  }
  return { kind: "shift", amount: rangeLength(range), unit: "day" };
}

// ── Calendario propio ──────────────────────────────────────────────────────────────────

export type CalendarProblemReason =
  /** Un valor que no es una fecha `AAAA-MM-DD`. */
  | "invalid_date"
  /** Una fila sin la fecha actual, o sin la fecha con la que se compara. */
  | "missing_value"
  /** Una fecha actual repetida, o dos fechas del rango contra la misma fecha anterior. */
  | "duplicate_date"
  /** Una fecha del rango pedido que el calendario no trae. */
  | "missing_date"
  /** La pareja no es anterior a su fecha, o está a más de `CALENDAR_MAX_DAYS` días. */
  | "out_of_range"
  | "too_many_problems";

export type CalendarProblem = DocumentProblem<CalendarProblemReason>;

/** Una fila del calendario: la fecha y la fecha con la que se compara, como llegaron. */
export interface CalendarRow {
  readonly date: unknown;
  readonly compareTo: unknown;
}

/** Los nombres de las dos columnas, para que la ruta de un problema diga cuál es. */
export interface CalendarColumns {
  readonly date: string;
  readonly compareTo: string;
}

export interface CalendarAlignment {
  /** Cada fecha del rango → la fecha con la que se compara. */
  readonly pairs: ReadonlyMap<string, string>;
  /** De la más antigua a la más nueva de las fechas de comparación: lo que se le pide a la fuente. */
  readonly range: DateRange;
  /**
   * Las fechas de comparación llenan `range` sin huecos. Si no, el total de la comparación solo es
   * correcto filtrando el resultado a estas fechas.
   */
  readonly contiguous: boolean;
}

export type CalendarCheck =
  | { readonly ok: true; readonly alignment: CalendarAlignment }
  | { readonly ok: false; readonly problems: readonly CalendarProblem[] };

/**
 * Revisa un calendario propio para un rango. Cada problema lleva su ruta: `/rows/<fila>/<columna>`,
 * o `/dates/<fecha>` para una fecha que falta. Con un solo problema no hay alineado: nunca sale un
 * resultado alineado a medias.
 *
 * Las fechas actuales repetidas y los valores que no son fechas se miran en todo el calendario. Que
 * una pareja esté bien puesta y no se repita, solo en las fechas del rango: lo demás no se usa.
 */
export function checkCalendar(
  rows: readonly CalendarRow[],
  range: DateRange,
  columns: CalendarColumns,
): CalendarCheck {
  const length = rangeLength(range);
  if (length < 1 || length > CALENDAR_MAX_DAYS) {
    throw new AppError("validation_failed", "The range cannot be compared with a calendar", {
      details: { reason: "calendar_range_too_long", max: CALENDAR_MAX_DAYS },
    });
  }
  const problems: CalendarProblem[] = [];
  let more = false;
  const report = (
    path: PropertyKey[],
    reason: CalendarProblemReason,
    params: CalendarProblem["params"] = {},
  ) => {
    if (problems.length < MAX_DOCUMENT_PROBLEMS - 1) {
      problems.push({ path: jsonPointer(path), reason, params });
    } else more = true;
  };

  const seen = new Map<string, number>();
  const used = new Map<string, number>();
  const pairs = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    const read = (value: unknown, column: string): string | null => {
      if (value === null || value === undefined) {
        report(["rows", index, column], "missing_value");
        return null;
      }
      if (!isCalendarDate(value)) {
        report(["rows", index, column], "invalid_date");
        return null;
      }
      return value;
    };
    const date = read(row.date, columns.date);
    const compareTo = read(row.compareTo, columns.compareTo);
    if (date === null) continue;
    const first = seen.get(date);
    if (first !== undefined) {
      report(["rows", index, columns.date], "duplicate_date", { date, firstRow: first });
      continue;
    }
    seen.set(date, index);
    if (compareTo === null || date < range.from || date > range.to) continue;
    const back = dayNumber(date) - dayNumber(compareTo);
    if (back < 1 || back > CALENDAR_MAX_DAYS) {
      report(["rows", index, columns.compareTo], "out_of_range", {
        date,
        compareTo,
        maximumDays: CALENDAR_MAX_DAYS,
      });
      continue;
    }
    const taken = used.get(compareTo);
    if (taken !== undefined) {
      report(["rows", index, columns.compareTo], "duplicate_date", {
        date: compareTo,
        firstRow: taken,
      });
      continue;
    }
    used.set(compareTo, index);
    pairs.set(date, compareTo);
  }

  const start = dayNumber(range.from);
  for (let offset = 0; offset < length; offset += 1) {
    const date = fromDayNumber(start + offset);
    if (!seen.has(date)) report(["dates", date], "missing_date", { date });
    // Con la lista llena no hace falta seguir contando.
    if (more) break;
  }

  if (more) problems.push({ path: "", reason: "too_many_problems", params: {} });
  if (problems.length > 0) return { ok: false, problems };

  // Sin problemas, cada fecha del rango tiene su pareja: hay al menos una.
  let from = "9999-12-31";
  let to = "0001-01-01";
  for (const compareTo of pairs.values()) {
    if (compareTo < from) from = compareTo;
    if (compareTo > to) to = compareTo;
  }
  const compared = { from, to };
  return {
    ok: true,
    alignment: { pairs, range: compared, contiguous: rangeLength(compared) === pairs.size },
  };
}
