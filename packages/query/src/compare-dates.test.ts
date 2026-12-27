/**
 * Las fechas difíciles de una comparación de período, una tabla por regla. Las cifras están
 * calculadas a mano.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  CALENDAR_MAX_DAYS,
  type CalendarRow,
  checkCalendar,
  isWholeMonths,
  previousPeriodRule,
  type ShiftRule,
  shiftDate,
  shiftRange,
} from "./compare-dates";
import { addDays, type DateRange, dayNumber, isoWeekday, rangeLength } from "./dates";

const days = (amount: number): ShiftRule => ({ kind: "shift", amount, unit: "day" });
const weeks = (amount: number): ShiftRule => ({ kind: "shift", amount, unit: "week" });
const months = (amount: number): ShiftRule => ({ kind: "shift", amount, unit: "month" });
const years = (amount: number): ShiftRule => ({ kind: "shift", amount, unit: "year" });
const span = (from: string, to: string): DateRange => ({ from, to });

function datesOf(range: DateRange): string[] {
  return Array.from({ length: rangeLength(range) }, (_, offset) => addDays(range.from, offset));
}

const reason = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.details.reason : error;
  }
  return "no error";
};

describe("desplazamiento: la pareja de cada fecha", () => {
  it.each<[string, string, ShiftRule, string | null]>([
    ["29 de febrero contra un año sin él", "2032-02-29", years(1), null],
    ["29 de febrero cuatro años atrás", "2032-02-29", years(4), "2028-02-29"],
    ["29 de febrero doce meses atrás", "2032-02-29", months(12), null],
    ["1900 no fue bisiesto", "1904-02-29", years(4), null],
    ["28 de febrero contra un año bisiesto", "2033-02-28", years(1), "2032-02-28"],
    ["1 de marzo no se corre en año bisiesto", "2033-03-01", years(1), "2032-03-01"],
    ["29 de febrero, 365 días atrás", "2032-02-29", days(365), "2031-03-01"],
    ["31 de marzo contra febrero", "2031-03-31", months(1), null],
    ["29 de marzo contra un febrero de 28", "2031-03-29", months(1), null],
    ["28 de marzo contra febrero", "2031-03-28", months(1), "2031-02-28"],
    ["29 de marzo contra un febrero de 29", "2032-03-29", months(1), "2032-02-29"],
    ["31 de julio contra junio", "2031-07-31", months(1), null],
    ["31 de agosto contra julio", "2031-08-31", months(1), "2031-07-31"],
    ["enero contra diciembre del año anterior", "2031-01-15", months(1), "2030-12-15"],
    ["25 meses atrás", "2031-01-15", months(25), "2028-12-15"],
    ["una semana que cruza el año", "2031-01-03", weeks(1), "2030-12-27"],
    ["un día que cruza el año", "2031-01-01", days(1), "2030-12-31"],
  ])("%s", (_name, date, rule, expected) => {
    expect(shiftDate(date, rule)).toBe(expected);
  });

  it("52 semanas atrás cae el mismo día de la semana; un año atrás, la misma fecha", () => {
    const sameWeekday = shiftDate("2031-11-26", weeks(52));
    const sameDate = shiftDate("2031-11-26", years(1));
    expect(sameWeekday).toBe("2030-11-27");
    expect(isoWeekday("2030-11-27")).toBe(isoWeekday("2031-11-26"));
    expect(sameDate).toBe("2030-11-26");
    expect(isoWeekday("2030-11-26")).not.toBe(isoWeekday("2031-11-26"));
  });

  it("una cantidad que no es un entero positivo es un error", () => {
    for (const amount of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(reason(() => shiftDate("2031-05-05", days(amount)))).toBe("invalid_shift");
      expect(reason(() => shiftRange(span("2031-05-05", "2031-05-06"), months(amount)))).toBe(
        "invalid_shift",
      );
    }
  });

  it("salirse del calendario es un error de quien pide", () => {
    expect(reason(() => shiftDate("0001-01-05", years(1)))).toBe("date_out_of_range");
    expect(reason(() => shiftDate("0001-01-05", days(10)))).toBe("date_out_of_range");
    expect(reason(() => shiftRange(span("0001-01-05", "0001-01-06"), months(1)))).toBe(
      "date_out_of_range",
    );
  });
});

describe("desplazamiento: el rango que se pide", () => {
  it.each<[string, DateRange, ShiftRule, DateRange | null]>([
    [
      "marzo entero contra febrero entero de 28",
      span("2031-03-01", "2031-03-31"),
      months(1),
      span("2031-02-01", "2031-02-28"),
    ],
    [
      "febrero entero contra enero entero: tres días más",
      span("2031-02-01", "2031-02-28"),
      months(1),
      span("2031-01-01", "2031-01-31"),
    ],
    [
      "el mes en curso, aunque esté a medias, contra el mes entero anterior",
      span("2031-11-01", "2031-11-30"),
      months(1),
      span("2031-10-01", "2031-10-31"),
    ],
    [
      "febrero bisiesto contra el febrero anterior",
      span("2032-02-01", "2032-02-29"),
      years(1),
      span("2031-02-01", "2031-02-28"),
    ],
    [
      "un trimestre contra el mismo de un año antes",
      span("2032-01-01", "2032-03-31"),
      years(1),
      span("2031-01-01", "2031-03-31"),
    ],
    [
      "del 1 al 15 contra del 1 al 15",
      span("2031-03-01", "2031-03-15"),
      months(1),
      span("2031-02-01", "2031-02-15"),
    ],
    [
      "fines de marzo contra fines de febrero",
      span("2031-03-25", "2031-03-31"),
      months(1),
      span("2031-02-25", "2031-02-28"),
    ],
    ["solo el 31 de marzo: no hay con qué", span("2031-03-31", "2031-03-31"), months(1), null],
    ["del 29 al 31 de marzo: tampoco", span("2031-03-29", "2031-03-31"), months(1), null],
    ["solo el 29 de febrero, un año atrás", span("2032-02-29", "2032-02-29"), years(1), null],
    [
      "desde el 29 de febrero parte el 1 de marzo",
      span("2032-02-29", "2032-03-06"),
      years(1),
      span("2031-03-01", "2031-03-06"),
    ],
    [
      "una semana que cruza el año",
      span("2030-12-30", "2031-01-05"),
      weeks(1),
      span("2030-12-23", "2030-12-29"),
    ],
    [
      "la misma semana, 52 semanas antes",
      span("2030-12-30", "2031-01-05"),
      weeks(52),
      span("2029-12-31", "2030-01-06"),
    ],
  ])("%s", (_name, range, rule, expected) => {
    expect(shiftRange(range, rule)).toEqual(expected);
  });

  it("toda pareja cae dentro del rango que se pide, y no se repite", () => {
    const rules = [days(1), days(31), weeks(1), weeks(52), months(1), months(11), years(1)];
    // Rangos que empiezan y terminan en cada borde de mes de dos años, uno bisiesto.
    const edges = ["01", "02", "27", "28", "29", "30", "31"];
    const dates = datesOf(span("2031-12-01", "2033-03-31")).filter((date) =>
      edges.includes(date.slice(8)),
    );
    let checked = 0;
    const wrong: unknown[] = [];
    for (const rule of rules) {
      for (const [at, from] of dates.entries()) {
        for (const to of dates.slice(at, at + 12)) {
          const range = span(from, to);
          const fetched = shiftRange(range, rule);
          const pairs = datesOf(range).flatMap((date) => shiftDate(date, rule) ?? []);
          checked += pairs.length;
          if (new Set(pairs).size !== pairs.length) wrong.push({ rule, range, what: "repetida" });
          const outside = pairs.filter(
            (date) => fetched === null || date < fetched.from || date > fetched.to,
          );
          if (outside.length > 0) wrong.push({ rule, range, fetched, outside });
          // Sin meses enteros, el rango no pide de más por sus extremos.
          if (fetched !== null && pairs.length > 0 && !isWholeMonths(range)) {
            if (dayNumber(fetched.from) > dayNumber(pairs[0] as string)) {
              wrong.push({ rule, range, what: "principio" });
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
    expect(wrong).toEqual([]);
  });
});

describe("período anterior", () => {
  it.each<[string, DateRange, DateRange]>([
    ["un día", span("2031-01-01", "2031-01-01"), span("2030-12-31", "2030-12-31")],
    ["siete días", span("2031-03-08", "2031-03-14"), span("2031-03-01", "2031-03-07")],
    [
      "una semana que cruza el año",
      span("2030-12-30", "2031-01-05"),
      span("2030-12-23", "2030-12-29"),
    ],
    ["un mes entero", span("2031-03-01", "2031-03-31"), span("2031-02-01", "2031-02-28")],
    ["febrero bisiesto", span("2032-02-01", "2032-02-29"), span("2032-01-01", "2032-01-31")],
    ["un trimestre", span("2031-01-01", "2031-03-31"), span("2030-10-01", "2030-12-31")],
    ["un año", span("2032-01-01", "2032-12-31"), span("2031-01-01", "2031-12-31")],
    [
      "del 1 al 15 no es un mes entero",
      span("2031-03-01", "2031-03-15"),
      span("2031-02-14", "2031-02-28"),
    ],
  ])("%s", (_name, range, expected) => {
    expect(shiftRange(range, previousPeriodRule(range))).toEqual(expected);
  });
});

const columns = { date: "dia", compareTo: "contra" };
const row = (date: unknown, compareTo: unknown): CalendarRow => ({ date, compareTo });
/** Un calendario comercial inventado: la semana de ofertas se movió de lugar. */
const movedWeek: CalendarRow[] = [
  row("2031-04-07", "2030-04-22"),
  row("2031-04-08", "2030-04-23"),
  row("2031-04-09", "2030-04-24"),
];
const movedRange = span("2031-04-07", "2031-04-09");

describe("calendario propio", () => {
  it("empareja cada fecha y pide el rango que cubre las parejas", () => {
    const check = checkCalendar(movedWeek, movedRange, columns);
    expect(check).toEqual({
      ok: true,
      alignment: {
        pairs: new Map([
          ["2031-04-07", "2030-04-22"],
          ["2031-04-08", "2030-04-23"],
          ["2031-04-09", "2030-04-24"],
        ]),
        range: span("2030-04-22", "2030-04-24"),
        contiguous: true,
      },
    });
  });

  it("parejas con huecos entre ellas no llenan el rango", () => {
    const check = checkCalendar(
      [row("2031-04-07", "2030-04-22"), row("2031-04-08", "2030-04-29")],
      span("2031-04-07", "2031-04-08"),
      columns,
    );
    expect(check.ok && check.alignment.range).toEqual(span("2030-04-22", "2030-04-29"));
    expect(check.ok && check.alignment.contiguous).toBe(false);
  });

  it("acepta parejas desordenadas y en cualquier orden de filas", () => {
    const check = checkCalendar(
      [
        row("2031-04-09", "2030-04-22"),
        row("2031-04-07", "2030-04-24"),
        row("2031-04-08", "2030-04-23"),
      ],
      movedRange,
      columns,
    );
    expect(check.ok && check.alignment.pairs.get("2031-04-07")).toBe("2030-04-24");
    expect(check.ok && check.alignment.contiguous).toBe(true);
  });

  it("las filas fuera del rango pedido no estorban, ni sus parejas", () => {
    const check = checkCalendar(
      [...movedWeek, row("2031-05-01", "2031-05-01"), row("2031-05-02", "2030-04-22")],
      movedRange,
      columns,
    );
    expect(check.ok && check.alignment.pairs.size).toBe(3);
  });

  it.each<[string, CalendarRow[], unknown]>([
    [
      "una fecha repetida",
      [...movedWeek, row("2031-04-08", "2030-04-01")],
      {
        path: "/rows/3/dia",
        reason: "duplicate_date",
        params: { date: "2031-04-08", firstRow: 1 },
      },
    ],
    [
      "una fecha repetida fuera del rango también es un calendario roto",
      [...movedWeek, row("2031-09-01", "2030-09-01"), row("2031-09-01", "2030-09-02")],
      {
        path: "/rows/4/dia",
        reason: "duplicate_date",
        params: { date: "2031-09-01", firstRow: 3 },
      },
    ],
    [
      "dos fechas contra la misma",
      [movedWeek[0] as CalendarRow, movedWeek[1] as CalendarRow, row("2031-04-09", "2030-04-23")],
      {
        path: "/rows/2/contra",
        reason: "duplicate_date",
        params: { date: "2030-04-23", firstRow: 1 },
      },
    ],
    [
      "una fecha que falta",
      [movedWeek[0] as CalendarRow, movedWeek[2] as CalendarRow],
      { path: "/dates/2031-04-08", reason: "missing_date", params: { date: "2031-04-08" } },
    ],
    [
      "una pareja que no es anterior",
      [movedWeek[0] as CalendarRow, movedWeek[1] as CalendarRow, row("2031-04-09", "2031-04-09")],
      {
        path: "/rows/2/contra",
        reason: "out_of_range",
        params: { date: "2031-04-09", compareTo: "2031-04-09", maximumDays: CALENDAR_MAX_DAYS },
      },
    ],
    [
      "una pareja a más de cien años",
      [movedWeek[0] as CalendarRow, movedWeek[1] as CalendarRow, row("2031-04-09", "1830-04-24")],
      {
        path: "/rows/2/contra",
        reason: "out_of_range",
        params: { date: "2031-04-09", compareTo: "1830-04-24", maximumDays: CALENDAR_MAX_DAYS },
      },
    ],
    [
      "un texto que no es una fecha",
      [...movedWeek, row("2031-04-31", "2030-04-30")],
      { path: "/rows/3/dia", reason: "invalid_date", params: {} },
    ],
    [
      "una pareja vacía",
      [...movedWeek, row("2031-07-01", null)],
      { path: "/rows/3/contra", reason: "missing_value", params: {} },
    ],
  ])("%s da su ruta y su razón, y no hay alineado", (_name, rows, expected) => {
    expect(checkCalendar(rows, movedRange, columns)).toEqual({ ok: false, problems: [expected] });
  });

  it("junta los problemas y corta la lista en el tope del documento", () => {
    const check = checkCalendar([], span("2031-01-01", "2031-12-31"), columns);
    expect(check.ok).toBe(false);
    const problems = check.ok ? [] : check.problems;
    expect(problems).toHaveLength(100);
    expect(problems.at(-1)).toEqual({ path: "", reason: "too_many_problems", params: {} });
  });

  it("el nombre de una columna con barra no rompe la ruta", () => {
    const check = checkCalendar([row("no", "2030-01-01")], movedRange, {
      date: "dia/año~",
      compareTo: "contra",
    });
    expect(check.ok ? "" : check.problems[0]?.path).toBe("/rows/0/dia~1año~0");
  });

  it("un rango de más de cien años no se compara con un calendario", () => {
    expect(reason(() => checkCalendar([], span("1800-01-01", "2031-01-01"), columns))).toBe(
      "calendar_range_too_long",
    );
  });
});
