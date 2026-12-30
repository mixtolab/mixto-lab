/**
 * The zone reader (ADR 0169). The clock changes come from Node 24.22.3 (tzdata 2026e):
 * `America/Santiago` goes from -03 to -04 on 2026-04-05T03:00Z and from -04 to -03 on
 * 2026-09-06T04:00Z, when the clock jumps from 23:59 to 01:00. `Pacific/Apia` went from December
 * 29, 2011 to the 31st. The zones are test data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "./errors";
import { isKnownTimeZone, zoneClock, zoneName } from "./zone-clock";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The day number of a date `YYYY-MM-DD`. */
const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const iso = (instant: number) => new Date(instant).toISOString();

function reading(timeZone: string, instant: string) {
  const { wall, offset } = zoneClock(timeZone).at(Date.parse(instant));
  return { wall: iso(wall), hours: offset / HOUR };
}

function reasonOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error instanceof AppError ? error.details?.reason : error;
  }
  return "no lanzó";
}

describe("el lector de zonas", () => {
  it("al atrasar el reloj, la misma hora se lee dos veces con distinto adelanto", () => {
    expect(reading("America/Santiago", "2026-04-05T02:30:00Z")).toEqual({
      wall: "2026-04-04T23:30:00.000Z",
      hours: -3,
    });
    expect(reading("America/Santiago", "2026-04-05T03:30:00Z")).toEqual({
      wall: "2026-04-04T23:30:00.000Z",
      hours: -4,
    });
  });

  it("al adelantar el reloj, salta de las 23:59 a la 01:00", () => {
    expect(reading("America/Santiago", "2026-09-06T03:59:59.999Z")).toEqual({
      wall: "2026-09-05T23:59:59.999Z",
      hours: -4,
    });
    expect(reading("America/Santiago", "2026-09-06T04:00:00Z")).toEqual({
      wall: "2026-09-06T01:00:00.000Z",
      hours: -3,
    });
  });

  it("lee adelantos con media hora y los instantes de antes de 1970 con sus milisegundos", () => {
    expect(reading("Asia/Kolkata", "1969-12-31T23:59:59.250Z")).toEqual({
      wall: "1970-01-01T05:29:59.250Z",
      hours: 5.5,
    });
  });

  it("un día empieza a su medianoche, y sin medianoche, en su primer instante", () => {
    const santiago = zoneClock("America/Santiago");
    const starts = ["2026-04-04", "2026-04-05", "2026-04-06", "2026-09-06", "2026-09-07"];
    expect(starts.map((date) => iso(santiago.startOfDay(day(date))))).toEqual([
      "2026-04-04T03:00:00.000Z",
      // April 4 lasted 25 hours.
      "2026-04-05T04:00:00.000Z",
      "2026-04-06T04:00:00.000Z",
      // At 01:00: there was no midnight. September 6 lasted 23 hours.
      "2026-09-06T04:00:00.000Z",
      "2026-09-07T03:00:00.000Z",
    ]);
    expect(iso(zoneClock("Asia/Kolkata").startOfDay(day("2026-09-06")))).toBe(
      "2026-09-05T18:30:00.000Z",
    );
  });

  it("sin medianoche al este de UTC, también es el primer instante del día", () => {
    // In Beirut on March 29, 2026 the clock jumps from 23:59 to 01:00. East of UTC, subtracting
    // from midnight the offset of that moment would give 23:00 of the previous day.
    expect(iso(zoneClock("Asia/Beirut").startOfDay(day("2026-03-29")))).toBe(
      "2026-03-28T22:00:00.000Z",
    );
  });

  it("una medianoche que se repite es la primera", () => {
    // In Havana on November 1, 2026 the clock goes back from 01:00 to 00:00.
    expect(iso(zoneClock("America/Havana").startOfDay(day("2026-11-01")))).toBe(
      "2026-11-01T04:00:00.000Z",
    );
  });

  it("un día que la zona se saltó entero empieza donde el siguiente", () => {
    const apia = zoneClock("Pacific/Apia");
    expect([
      iso(apia.startOfDay(day("2011-12-30"))),
      iso(apia.startOfDay(day("2011-12-31"))),
    ]).toEqual(["2011-12-30T10:00:00.000Z", "2011-12-30T10:00:00.000Z"]);
  });

  it("una zona que no existe es un AppError con su razón", () => {
    expect(reasonOf(() => zoneClock("Ninguna/Parte"))).toBe("invalid_timezone");
  });

  it("fuera de los años 0001 a 9999 de la zona es un AppError con su razón", () => {
    const west = zoneClock("America/Santiago");
    const east = zoneClock("Asia/Kolkata");
    const first = Date.parse("0001-01-01T00:00:00Z");
    const last = Date.parse("9999-12-31T23:00:00Z");
    expect([
      // To the west, that instant is still of the year before 1; to the east, the last one is
      // already 10000.
      reasonOf(() => west.at(first)),
      reasonOf(() => east.at(last)),
      reasonOf(() => east.at(9e15)),
      reasonOf(() => east.at(Number.NaN)),
      reasonOf(() => east.startOfDay(day("0001-01-01") - 1)),
      reasonOf(() => east.startOfDay(day("9999-12-31") + 1)),
    ]).toEqual(Array(6).fill("date_out_of_range"));
    expect(iso(east.at(first).wall).slice(0, 4)).toBe("0001");
    expect(iso(west.at(last).wall).slice(0, 4)).toBe("9999");
    expect(Number.isFinite(east.startOfDay(day("0001-01-01")))).toBe(true);
    expect(Number.isFinite(west.startOfDay(day("9999-12-31")))).toBe(true);
  });
});

/** A date and time `YYYY-MM-DDTHH:MM`, as clock time. */
const wallOf = (text: string) => Date.parse(`${text}:00Z`);

describe("los instantes de una hora de reloj", () => {
  it("en el norte, la hora que se repite da dos y la que no existe, el fin del salto", () => {
    // In Madrid, on October 25, 2026 at 01:00 UTC the clock goes back from 03:00 to 02:00, and on
    // March 29 at 01:00 UTC it jumps from 02:00 to 03:00.
    const madrid = zoneClock("Europe/Madrid");
    expect(madrid.instantsAt(wallOf("2026-10-25T02:30")).map(iso)).toEqual([
      "2026-10-25T00:30:00.000Z",
      "2026-10-25T01:30:00.000Z",
    ]);
    expect(madrid.instantsAt(wallOf("2026-03-29T02:30")).map(iso)).toEqual([
      "2026-03-29T01:00:00.000Z",
    ]);
    expect(madrid.instantsAt(wallOf("2026-03-29T03:00")).map(iso)).toEqual([
      "2026-03-29T01:00:00.000Z",
    ]);
    expect(madrid.instantsAt(wallOf("2026-06-01T10:00") + 500).map(iso)).toEqual([
      "2026-06-01T08:00:00.500Z",
    ]);
  });

  it("en el sur, también: la hora repetida de abril y la medianoche que no existe en septiembre", () => {
    const santiago = zoneClock("America/Santiago");
    expect(santiago.instantsAt(wallOf("2026-04-04T23:30")).map(iso)).toEqual([
      "2026-04-05T02:30:00.000Z",
      "2026-04-05T03:30:00.000Z",
    ]);
    expect(santiago.instantsAt(wallOf("2026-09-06T00:30")).map(iso)).toEqual([
      "2026-09-06T04:00:00.000Z",
    ]);
    expect(santiago.instantsAt(wallOf("2026-09-06T01:00")).map(iso)).toEqual([
      "2026-09-06T04:00:00.000Z",
    ]);
  });

  it("una hora de un día que la zona se saltó es el comienzo del siguiente", () => {
    expect(zoneClock("Pacific/Apia").instantsAt(wallOf("2011-12-30T10:00")).map(iso)).toEqual([
      "2011-12-30T10:00:00.000Z",
    ]);
  });

  it("en los bordes del calendario lee lo que hay alrededor sin fecha propia", () => {
    const kolkata = zoneClock("Asia/Kolkata");
    const [first = Number.NaN] = kolkata.instantsAt(wallOf("0001-01-01T00:00"));
    expect(kolkata.at(first).wall).toBe(wallOf("0001-01-01T00:00"));
    expect(reasonOf(() => kolkata.at(first - 1))).toBe("date_out_of_range");
    const [last = Number.NaN] = zoneClock("America/Santiago").instantsAt(
      wallOf("9999-12-31T23:59"),
    );
    expect(zoneClock("America/Santiago").at(last).wall).toBe(wallOf("9999-12-31T23:59"));
    expect([
      reasonOf(() => kolkata.instantsAt(wallOf("0001-01-01T00:00") - 1)),
      reasonOf(() => kolkata.instantsAt(wallOf("9999-12-31T23:59") + 60_000)),
      reasonOf(() => kolkata.instantsAt(0.5)),
    ]).toEqual(Array(3).fill("date_out_of_range"));
  });
});

describe("la fecha de un instante", () => {
  it("es la del reloj de la zona, con cuatro cifras de año", () => {
    const instant = Date.parse("2026-06-01T02:30:00Z");
    expect(zoneClock("America/Santiago").dateAt(instant)).toBe("2026-05-31");
    expect(zoneClock("Asia/Kolkata").dateAt(instant)).toBe("2026-06-01");
    expect(zoneClock("Asia/Kolkata").dateAt(Date.parse("0000-12-31T20:00:00Z"))).toBe("0001-01-01");
  });

  it("antes de Cristo, en el año 10000 o en un instante que Date no cuenta, no hay fecha", () => {
    const utc = zoneClock("UTC");
    expect([
      reasonOf(() => utc.dateAt(Date.parse("0000-12-31T12:00:00Z"))),
      reasonOf(() => utc.dateAt(Date.parse("+010000-01-01T00:00:00Z"))),
      reasonOf(() => utc.dateAt(Number.NaN)),
    ]).toEqual(Array(3).fill("date_out_of_range"));
  });
});

describe("una zona conocida", () => {
  it("es la que el lector puede armar", () => {
    expect(["America/Santiago", "UTC", "+05:30", "Ninguna/Parte", ""].map(isKnownTimeZone)).toEqual(
      [true, true, true, false, false],
    );
  });
});

describe("el lector de series", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ZONES: [string, string][] = [
    ["America/Santiago", "2026"],
    ["Europe/Madrid", "2026"],
    ["Australia/Lord_Howe", "2026"],
    ["America/Havana", "2026"],
    ["Asia/Beirut", "2026"],
    ["Asia/Kolkata", "2026"],
    ["Pacific/Apia", "2011"],
  ];

  it.each(ZONES)(
    "lee lo mismo que el lector suelto en %s, cambios de hora incluidos",
    (zone, year) => {
      const plain = zoneClock(zone);
      const series = zoneClock(zone, { series: true });
      const start = Date.parse(`${year}-01-01T00:00:00Z`);
      const end = Date.parse(`${Number(year) + 1}-01-01T00:00:00Z`);
      for (let instant = start; instant < end; instant += 53 * 60_000 + 7) {
        expect(series.at(instant)).toEqual(plain.at(instant));
      }
      for (let first = start / DAY; first < end / DAY; first += 1) {
        expect(series.startOfDay(first)).toBe(plain.startOfDay(first));
        const wall = first * DAY + 2.5 * HOUR;
        expect(series.instantsAt(wall)).toEqual(plain.instantsAt(wall));
      }
    },
  );

  it("una serie densa pregunta a Intl por hora, no por instante", () => {
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const series = zoneClock("America/Santiago", { series: true });
    // One instant per minute for two days, with the clock change of April 5 inside.
    const start = Date.parse("2026-04-04T00:00:00Z");
    const count = 2 * 24 * 60;
    for (let minute = 0; minute < count; minute += 1) series.at(start + minute * 60_000);
    expect(formatted.mock.calls.length).toBeGreaterThan(0);
    expect(formatted.mock.calls.length).toBeLessThan(count / 20);
  });

  it("recuerda lo que leyó mientras vive: una serie revuelta de más de 10.000 horas no vuelve a preguntar", () => {
    // Two and a half years of Santiago hours, with five clock changes, in a shuffled order with a
    // fixed seed: that is how a series the query does not sort arrives. For each instant, what the
    // period comparison asks (`compare-times.ts`): the hour, its instants and the start of the day.
    const start = Date.parse("2025-01-01T00:00:00Z");
    const count = 22_000;
    const hours = Array.from({ length: count }, (_, hour) => start + hour * HOUR);
    let seed = 647;
    for (let i = hours.length - 1; i > 0; i -= 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      const j = seed % (i + 1);
      [hours[i], hours[j]] = [hours[j] ?? 0, hours[i] ?? 0];
    }
    const series = zoneClock("America/Santiago", { series: true });
    const read = (instant: number) => {
      const { wall } = series.at(instant);
      series.instantsAt(wall);
      series.startOfDay(Math.floor(wall / DAY));
    };
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    for (const instant of hours) read(instant);
    // Each hour edge it touches, once.
    expect(formatted.mock.calls.length).toBeLessThan(2 * count);
    formatted.mockClear();
    // The second round only asks inside the hours of a change, which are not remembered: above all
    // the binary search for the midnight that does not exist (some 640). With a cap that forgets
    // the oldest, it asks again for almost everything (some 190,000).
    for (const instant of hours) read(instant);
    expect(formatted.mock.calls.length).toBeLessThan(count / 10);
  });
});

describe("un instante leído entero (revisión)", () => {
  it("dice la fecha, la hora, la vuelta y si empieza el día, en el norte y en el sur", () => {
    const point = (zone: string, instant: string) => {
      const { date, time, turn, dayStart } = zoneClock(zone).point(Date.parse(instant));
      return { date, time, turn, dayStart };
    };
    expect([
      // Madrid: 02:30 of October 25, 2026, twice; on March 29, from 02:00 to 03:00.
      point("Europe/Madrid", "2026-10-25T00:30:00Z"),
      point("Europe/Madrid", "2026-10-25T01:30:00Z"),
      point("Europe/Madrid", "2026-03-29T01:00:00Z"),
      point("Europe/Madrid", "2026-03-28T23:00:00Z"),
      // Santiago: 23:30 of April 4, twice; September 6 starts at 01:00.
      point("America/Santiago", "2026-04-05T02:30:00Z"),
      point("America/Santiago", "2026-04-05T03:30:00Z"),
      point("America/Santiago", "2026-09-06T04:00:00Z"),
      point("America/Santiago", "2026-09-06T04:00:00.500Z"),
    ]).toEqual([
      { date: "2026-10-25", time: "02:30:00", turn: 0, dayStart: false },
      { date: "2026-10-25", time: "02:30:00", turn: 1, dayStart: false },
      { date: "2026-03-29", time: "03:00:00", turn: 0, dayStart: false },
      { date: "2026-03-29", time: "00:00:00", turn: 0, dayStart: true },
      { date: "2026-04-04", time: "23:30:00", turn: 0, dayStart: false },
      { date: "2026-04-04", time: "23:30:00", turn: 1, dayStart: false },
      { date: "2026-09-06", time: "01:00:00", turn: 0, dayStart: true },
      { date: "2026-09-06", time: "01:00:00", turn: 0, dayStart: false },
    ]);
  });

  it("en los bordes del calendario se lee, aunque el día antes no tenga fecha", () => {
    expect(zoneClock("UTC").point(Date.parse("0001-01-01T00:00:00Z"))).toMatchObject({
      date: "0001-01-01",
      time: "00:00:00",
      turn: 0,
      dayStart: true,
    });
    expect(zoneClock("UTC").point(Date.parse("9999-12-31T23:59:59Z")).date).toBe("9999-12-31");
    expect(reasonOf(() => zoneClock("+05:30").point(Date.parse("9999-12-31T20:00:00Z")))).toBe(
      "date_out_of_range",
    );
  });

  it.each([
    ["America/Santiago", "2026"],
    ["Europe/Madrid", "2026"],
    ["Australia/Lord_Howe", "2026"],
    ["America/Havana", "2026"],
    ["Asia/Beirut", "2026"],
    ["Pacific/Apia", "2011"],
  ])("la vuelta y el comienzo del día son los de instantsAt y startOfDay en %s", (zone, year) => {
    // The same rule lives in two places: `point` looks around the instant, and `instantsAt` and
    // `startOfDay` search from the clock time. They have to say the same.
    const series = zoneClock(zone, { series: true });
    const start = Date.parse(`${year}-01-01T00:00:00Z`);
    const end = Date.parse(`${Number(year) + 1}-01-01T00:00:00Z`);
    for (let instant = start; instant < end; instant += 15 * 60_000) {
      const { wall, turn, dayStart } = series.point(instant);
      const [first = Number.NaN] = series.instantsAt(wall);
      expect(turn).toBe(first < instant ? 1 : 0);
      expect(dayStart).toBe(series.startOfDay(Math.floor(wall / DAY)) === instant);
    }
  });
});

describe("the name of a zone", () => {
  it("is one for all the names it has", () => {
    expect(zoneName("America/Argentina/Buenos_Aires")).toBe(zoneName("America/Buenos_Aires"));
    expect(zoneName("Asia/Kolkata")).toBe(zoneName("Asia/Calcutta"));
    expect(zoneName("America/Santiago")).not.toBe(zoneName("America/Buenos_Aires"));
  });

  it("does not exist for a zone the machine does not know", () => {
    expect(() => zoneName("not a zone")).toThrow(RangeError);
  });
});
