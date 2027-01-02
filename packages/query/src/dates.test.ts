/**
 * Calendar dates and relative ranges. The time zones are test data: the product never fixes one.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  addDays,
  calendarDateIn,
  dayNumber,
  fromDayNumber,
  isCalendarDate,
  isoWeekday,
  rangeLength,
  resolveDatePreset,
  resolveRangePreset,
} from "./dates";

const reason = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.details.reason : error;
  }
  return "no error";
};

describe("fechas de calendario", () => {
  it("acepta solo fechas que existen, entre los años 0001 y 9999", () => {
    for (const ok of ["2031-01-01", "2032-02-29", "2000-02-29", "0001-01-01", "9999-12-31"]) {
      expect(isCalendarDate(ok)).toBe(true);
    }
    for (const bad of [
      "2031-02-29",
      "1900-02-29",
      "2031-13-01",
      "2031-00-10",
      "2031-04-31",
      "0000-01-01",
      "2031-1-1",
      " 2031-01-01",
      "2031-01-01T00:00:00Z",
      "+02031-01-01",
      20310101,
      null,
    ]) {
      expect(isCalendarDate(bad)).toBe(false);
    }
  });

  it("cuenta días hacia adelante y hacia atrás, años bisiestos incluidos", () => {
    expect(addDays("2031-12-31", 1)).toBe("2032-01-01");
    expect(addDays("2032-03-01", -1)).toBe("2032-02-29");
    expect(addDays("2100-03-01", -1)).toBe("2100-02-28");
    expect(addDays("0001-01-02", -1)).toBe("0001-01-01");
    expect(dayNumber("1970-01-01")).toBe(0);
    expect(fromDayNumber(dayNumber("0050-06-15"))).toBe("0050-06-15");
  });

  it("una fecha fuera del calendario es un error de quien pide", () => {
    expect(reason(() => addDays("0001-01-01", -1))).toBe("date_out_of_range");
    expect(reason(() => addDays("9999-12-31", 1))).toBe("date_out_of_range");
    expect(reason(() => fromDayNumber(Number.NaN))).toBe("date_out_of_range");
  });

  it("sabe el día de la semana", () => {
    expect(isoWeekday("1970-01-01")).toBe(4);
    expect(isoWeekday("2031-06-02")).toBe(1);
    expect(isoWeekday("2031-06-08")).toBe(7);
    expect(isoWeekday("0001-01-01")).toBe(1);
  });
});

describe("qué día es hoy en una zona horaria", () => {
  const instant = new Date("2031-06-01T02:30:00Z");

  it("depende de la zona del espacio de trabajo", () => {
    expect(calendarDateIn("UTC", instant)).toBe("2031-06-01");
    expect(calendarDateIn("America/Los_Angeles", instant)).toBe("2031-05-31");
    expect(calendarDateIn("Pacific/Kiritimati", instant)).toBe("2031-06-01");
    expect(calendarDateIn("Pacific/Pago_Pago", new Date("2031-06-01T10:59:00Z"))).toBe(
      "2031-05-31",
    );
  });

  it("no se corre en los cambios de hora", () => {
    // In the test zone the time changes in the early hours of the last Sunday of March.
    const zone = "Europe/Berlin";
    expect(calendarDateIn(zone, new Date("2031-03-29T22:59:59Z"))).toBe("2031-03-29");
    expect(calendarDateIn(zone, new Date("2031-03-29T23:00:00Z"))).toBe("2031-03-30");
    expect(calendarDateIn(zone, new Date("2031-03-30T21:59:59Z"))).toBe("2031-03-30");
    expect(calendarDateIn(zone, new Date("2031-03-30T22:00:00Z"))).toBe("2031-03-31");
  });

  it("una zona que no existe es un error del servidor", () => {
    expect(reason(() => calendarDateIn("Mar/Inventado", instant))).toBe("invalid_timezone");
    expect(reason(() => calendarDateIn("", instant))).toBe("invalid_timezone");
  });

  it("un instante antes del año 1 no tiene fecha", () => {
    const old = new Date(Date.UTC(0, 0, 1));
    old.setUTCFullYear(-5);
    expect(reason(() => calendarDateIn("UTC", old))).toBe("date_out_of_range");
  });

  it("un instante que Date no puede contar no tiene fecha, como los de fuera del calendario", () => {
    // Before, `Intl`'s RangeError came out, without reason.
    expect(reason(() => calendarDateIn("UTC", new Date(Number.NaN)))).toBe("date_out_of_range");
    expect(reason(() => calendarDateIn("Asia/Kolkata", new Date(Number.NaN)))).toBe(
      "date_out_of_range",
    );
  });
});

describe("rangos relativos", () => {
  // Wednesday.
  const calendar = { today: "2031-06-04", weekStart: 1 };

  it("hoy y ayer", () => {
    expect(resolveDatePreset("today", calendar)).toBe("2031-06-04");
    expect(resolveDatePreset("yesterday", calendar)).toBe("2031-06-03");
    expect(resolveRangePreset({ preset: "today", days: null, previous: false }, calendar)).toEqual({
      from: "2031-06-04",
      to: "2031-06-04",
    });
    expect(
      resolveRangePreset({ preset: "yesterday", days: null, previous: true }, calendar),
    ).toEqual({ from: "2031-06-02", to: "2031-06-02" });
  });

  it("los últimos N días incluyen hoy, y el anterior son los N días antes", () => {
    const last7 = resolveRangePreset({ preset: "last_days", days: 7, previous: false }, calendar);
    expect(last7).toEqual({ from: "2031-05-29", to: "2031-06-04" });
    expect(rangeLength(last7)).toBe(7);
    expect(resolveRangePreset({ preset: "last_days", days: 7, previous: true }, calendar)).toEqual({
      from: "2031-05-22",
      to: "2031-05-28",
    });
  });

  it("los últimos N días necesitan un número entero desde 1", () => {
    for (const days of [null, 0, -1, 1.5, Number.NaN]) {
      expect(
        reason(() => resolveRangePreset({ preset: "last_days", days, previous: false }, calendar)),
      ).toBe("invalid_days");
    }
  });

  it("la semana empieza el día que dice el espacio", () => {
    const week = (weekStart: number, previous = false) =>
      resolveRangePreset({ preset: "this_week", days: null, previous }, { ...calendar, weekStart });
    expect(week(1)).toEqual({ from: "2031-06-02", to: "2031-06-08" });
    expect(week(7)).toEqual({ from: "2031-06-01", to: "2031-06-07" });
    expect(week(3)).toEqual({ from: "2031-06-04", to: "2031-06-10" });
    expect(week(4)).toEqual({ from: "2031-05-29", to: "2031-06-04" });
    expect(week(1, true)).toEqual({ from: "2031-05-26", to: "2031-06-01" });
  });

  it("el mes y el año en curso, enteros, y el anterior", () => {
    const leap = { today: "2032-03-15", weekStart: 1 };
    const month = (previous: boolean, today = leap) =>
      resolveRangePreset({ preset: "this_month", days: null, previous }, today);
    expect(month(false)).toEqual({ from: "2032-03-01", to: "2032-03-31" });
    expect(month(true)).toEqual({ from: "2032-02-01", to: "2032-02-29" });
    expect(month(true, { today: "2031-01-20", weekStart: 1 })).toEqual({
      from: "2030-12-01",
      to: "2030-12-31",
    });
    expect(resolveRangePreset({ preset: "this_year", days: null, previous: true }, leap)).toEqual({
      from: "2031-01-01",
      to: "2031-12-31",
    });
  });

  it("a period up to today ends today, and the one before, on the same day of it", () => {
    const until = (
      preset: "week_to_date" | "month_to_date" | "year_to_date",
      today: string,
      previous = false,
      weekStart = 1,
    ) => {
      const { from, to } = resolveRangePreset(
        { preset, days: null, previous },
        { today, weekStart },
      );
      return `${from}..${to}`;
    };
    expect(until("month_to_date", "2031-06-04")).toBe("2031-06-01..2031-06-04");
    expect(until("month_to_date", "2031-06-04", true)).toBe("2031-05-01..2031-05-04");
    expect(until("week_to_date", "2031-06-04")).toBe("2031-06-02..2031-06-04");
    expect(until("week_to_date", "2031-06-04", true)).toBe("2031-05-26..2031-05-28");
    expect(until("week_to_date", "2031-06-04", false, 4)).toBe("2031-05-29..2031-06-04");
    expect(until("year_to_date", "2031-06-04")).toBe("2031-01-01..2031-06-04");
    expect(until("year_to_date", "2031-06-04", true)).toBe("2030-01-01..2030-06-04");
    // On the first day there is a single one, and the year before is that of December.
    expect(until("month_to_date", "2031-01-01")).toBe("2031-01-01..2031-01-01");
    expect(until("month_to_date", "2031-01-01", true)).toBe("2030-12-01..2030-12-01");
    // A shorter month goes up to its last day, and after a 29 February the day is still the same.
    expect(until("month_to_date", "2031-03-31", true)).toBe("2031-02-01..2031-02-28");
    expect(until("year_to_date", "2032-02-29", true)).toBe("2031-01-01..2031-02-28");
    expect(until("year_to_date", "2032-03-01", true)).toBe("2031-01-01..2031-03-01");
  });

  it("un rango que sale del calendario es un error de quien pide", () => {
    const first = { today: "0001-01-01", weekStart: 1 };
    expect(
      reason(() => resolveRangePreset({ preset: "this_year", days: null, previous: true }, first)),
    ).toBe("date_out_of_range");
    expect(
      reason(() => resolveRangePreset({ preset: "last_days", days: 2, previous: false }, first)),
    ).toBe("date_out_of_range");
  });
});
