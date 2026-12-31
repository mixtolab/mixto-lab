/**
 * Clock changes in two configured zones, one from each hemisphere, against Node's zone data. The
 * zones are test data: the product never fixes one.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { timeKey, timeReader } from "./compare-times";

/** It springs forward at night, at 02:00; falls back at 03:00. */
const NORTH = "Europe/Madrid";
/** It springs forward and falls back at midnight. */
const SOUTH = "America/Santiago";

const read = (zone: string, value: string) => timeReader(zone)(value);

describe("cambios de hora", () => {
  it.each<[string, string, string, string, string, 0 | 1, boolean]>([
    [
      "norte, antes de adelantar",
      NORTH,
      "2031-03-30T00:00:00Z",
      "2031-03-30",
      "01:00:00",
      0,
      false,
    ],
    [
      "norte, las 02:00 no existen",
      NORTH,
      "2031-03-30T01:00:00Z",
      "2031-03-30",
      "03:00:00",
      0,
      false,
    ],
    ["norte, primera 02:00", NORTH, "2031-10-26T00:00:00Z", "2031-10-26", "02:00:00", 0, false],
    ["norte, segunda 02:00", NORTH, "2031-10-26T01:00:00Z", "2031-10-26", "02:00:00", 1, false],
    [
      "norte, después ya no se repite",
      NORTH,
      "2031-10-26T02:00:00Z",
      "2031-10-26",
      "03:00:00",
      0,
      false,
    ],
    [
      "norte, medianoche del día corto",
      NORTH,
      "2031-03-29T23:00:00Z",
      "2031-03-30",
      "00:00:00",
      0,
      true,
    ],
    ["sur, primeras 23:00", SOUTH, "2031-04-06T02:00:00Z", "2031-04-05", "23:00:00", 0, false],
    ["sur, segundas 23:00", SOUTH, "2031-04-06T03:00:00Z", "2031-04-05", "23:00:00", 1, false],
    [
      "sur, un día que parte a la 01:00",
      SOUTH,
      "2031-09-07T04:00:00Z",
      "2031-09-07",
      "01:00:00",
      0,
      true,
    ],
    [
      "sur, la 01:00 de un día normal",
      SOUTH,
      "2031-09-09T04:00:00Z",
      "2031-09-09",
      "01:00:00",
      0,
      false,
    ],
    ["sur, medianoche en verano", SOUTH, "2031-12-10T03:00:00Z", "2031-12-10", "00:00:00", 0, true],
    [
      "sur, medianoche en invierno",
      SOUTH,
      "2031-06-10T04:00:00Z",
      "2031-06-10",
      "00:00:00",
      0,
      true,
    ],
  ])("%s", (_name, zone, instant, date, time, turn, dayStart) => {
    expect(read(zone, instant)).toEqual({ date, time, turn, dayStart });
  });

  it("el mismo instante cae en días distintos según la zona configurada", () => {
    const instant = "2031-06-01T02:30:00Z";
    expect(read(NORTH, instant)?.date).toBe("2031-06-01");
    expect(read(SOUTH, instant)?.date).toBe("2031-05-31");
  });

  it("las dos vueltas de una hora repetida no comparten llave", () => {
    const keys = ["2031-10-26T00:00:00Z", "2031-10-26T01:00:00Z"].map((instant) => {
      const point = read(NORTH, instant);
      return point === null || point === undefined ? null : timeKey(point, point.date, false);
    });
    expect(keys).toEqual(["2031-10-26 02:00:00 0", "2031-10-26 02:00:00 1"]);
  });

  it("una hora de reloj se lee tal cual, sin pasar por la zona", () => {
    // The zone does not exist: if it were used, it would fail.
    expect(read("Mar/Inventado", "2031-03-30T02:00:00")).toEqual({
      date: "2031-03-30",
      time: "02:00:00",
      turn: 0,
      dayStart: false,
    });
    expect(read("Mar/Inventado", "2031-03-30T00:00:00.000")?.dayStart).toBe(true);
    expect(read("Mar/Inventado", "2031-03-30")).toEqual({
      date: "2031-03-30",
      time: "",
      turn: 0,
      dayStart: true,
    });
  });

  it("los ceros de más en la fracción no cambian el punto", () => {
    expect(read(NORTH, "2031-06-01T10:00:00.500")?.time).toBe("10:00:00.5");
    expect(read(NORTH, "2031-06-01T10:00:00.000Z")?.time).toBe("12:00:00");
    expect(read(NORTH, "2031-05-31T22:00:00.001Z")?.dayStart).toBe(false);
  });

  // With the zeros removed by a regular expression this took many seconds, past the time limit of the
  // test: it tries from each zero and takes the square of the length.
  it("a long run of zeros inside the fraction is read at once", () => {
    const fraction = `${"0".repeat(200_000)}1`;
    expect(read(NORTH, `2031-06-01T10:00:00.${fraction}000`)?.time).toBe(`10:00:00.${fraction}`);
  });

  it("lo que no es una fecha ni una hora no se adivina", () => {
    for (const bad of ["2031-02-29", "2031-06-01 10:00:00", "junio", "2031-06-01T10:00:00+02:00"]) {
      expect(read(NORTH, bad)).toBeNull();
    }
  });

  it("un instante del primer día del calendario se lee, aunque el día antes no tenga fecha", () => {
    // Before, it asked about one day earlier, of year 1 BC, and threw date_out_of_range.
    expect(read("UTC", "0001-01-01T00:00:00Z")).toEqual({
      date: "0001-01-01",
      time: "00:00:00",
      turn: 0,
      dayStart: true,
    });
    expect(read("UTC", "0001-01-01T10:00:00Z")?.date).toBe("0001-01-01");
    expect(read(NORTH, "0001-01-01T12:00:00Z")?.date).toBe("0001-01-01");
    expect(read("UTC", "9999-12-31T23:59:59Z")).toEqual({
      date: "9999-12-31",
      time: "23:59:59",
      turn: 0,
      dayStart: false,
    });
  });

  it("fuera de los años 0001 a 9999 en la zona es date_out_of_range", () => {
    const reason = (zone: string, value: string) => {
      try {
        read(zone, value);
      } catch (error) {
        return isAppError(error) ? error.details.reason : error;
      }
      return "no error";
    };
    // It is already year 10000 in the east, and still year 1 BC in the west.
    expect(reason("+05:30", "9999-12-31T20:00:00Z")).toBe("date_out_of_range");
    expect(reason(SOUTH, "0001-01-01T01:00:00Z")).toBe("date_out_of_range");
  });

  it("una zona que no existe es un error al leer un instante", () => {
    let seen: unknown = "no error";
    try {
      read("Mar/Inventado", "2031-06-01T10:00:00Z");
    } catch (error) {
      seen = isAppError(error) ? error.details.reason : error;
    }
    expect(seen).toBe("invalid_timezone");
  });
});
