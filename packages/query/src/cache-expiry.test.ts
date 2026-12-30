/**
 * When a saved result expires (task 10 of F1, ADR 0041): the four policies, and the time of day in
 * several zones, with the clock jumps.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { cacheExpiresAt, instantsAtLocalTime } from "./cache-expiry";

const at = (text: string) => new Date(text);
const iso = (date: Date | null) => (date === null ? null : date.toISOString());

describe("sin caché, duración y manual", () => {
  const stored = at("2031-06-10T15:00:00.000Z");

  it("sin caché vence en el mismo instante: nunca vale", () => {
    expect(cacheExpiresAt({ kind: "none" }, stored, "UTC")).toEqual(stored);
  });

  it("una duración se suma al instante de guardado", () => {
    expect(iso(cacheExpiresAt({ kind: "duration", seconds: 90 }, stored, "UTC"))).toBe(
      "2031-06-10T15:01:30.000Z",
    );
    expect(iso(cacheExpiresAt({ kind: "duration", seconds: 3 * 3600 }, stored, "UTC"))).toBe(
      "2031-06-10T18:00:00.000Z",
    );
  });

  it("la duración no depende de la zona ni de los cambios de hora", () => {
    // Four hours before the New York clock jump: it is still half a day of clock.
    const before = at("2031-03-09T03:00:00.000Z");
    expect(
      iso(cacheExpiresAt({ kind: "duration", seconds: 43_200 }, before, "America/New_York")),
    ).toBe("2031-03-09T15:00:00.000Z");
  });

  it("manual no vence", () => {
    expect(cacheExpiresAt({ kind: "manual" }, stored, "UTC")).toBeNull();
  });
});

describe("hasta una hora del día", () => {
  const policy = { kind: "daily_at", time: "06:00" } as const;

  it("antes de la hora, vale hasta hoy a esa hora; después, hasta mañana", () => {
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T05:59:59.000Z"), "UTC"))).toBe(
      "2031-06-10T06:00:00.000Z",
    );
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T06:00:00.000Z"), "UTC"))).toBe(
      "2031-06-11T06:00:00.000Z",
    );
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T23:00:00.000Z"), "UTC"))).toBe(
      "2031-06-11T06:00:00.000Z",
    );
  });

  it("la hora es la del reloj de la zona del espacio, no la del servidor", () => {
    // 06:00 in Calcutta (+05:30) is 00:30 UTC.
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T00:00:00.000Z"), "Asia/Kolkata"))).toBe(
      "2031-06-10T00:30:00.000Z",
    );
    // In Los Angeles (-07:00 in summer) it is 13:00 UTC.
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T12:00:00.000Z"), "America/Los_Angeles"))).toBe(
      "2031-06-10T13:00:00.000Z",
    );
    // At 05:00 UTC 06:00 in Berlin (+02:00) of the day after Los Angeles' has already passed.
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T05:00:00.000Z"), "Europe/Berlin"))).toBe(
      "2031-06-11T04:00:00.000Z",
    );
  });

  it("el día depende de la zona: la misma hora UTC es otro día en otra parte", () => {
    // 2031-06-10T23:00Z is already the 11th in Kiritimati (+14:00): the next 06:00 is the 12th at
    // 16:00Z.
    expect(iso(cacheExpiresAt(policy, at("2031-06-10T23:00:00.000Z"), "Pacific/Kiritimati"))).toBe(
      "2031-06-11T16:00:00.000Z",
    );
  });

  it("una zona que no existe es un error del servidor, no un valor", () => {
    try {
      cacheExpiresAt(policy, at("2031-06-10T05:00:00.000Z"), "Marte/Olimpo");
      throw new Error("se esperaba un error");
    } catch (error) {
      expect(isAppError(error) && error.details.reason).toBe("invalid_timezone");
    }
  });

  describe("el reloj salta una hora adelante (Nueva York, 2031-03-09 a las 07:00 UTC)", () => {
    it("una hora que sí existe sigue siendo esa hora", () => {
      const early = { kind: "daily_at", time: "04:00" } as const;
      // 04:00 EDT on the 9th is 08:00 UTC.
      expect(iso(cacheExpiresAt(early, at("2031-03-09T05:00:00.000Z"), "America/New_York"))).toBe(
        "2031-03-09T08:00:00.000Z",
      );
    });

    it("una hora que no existe ese día vence cuando termina el salto, a las 03:00", () => {
      const gap = { kind: "daily_at", time: "02:30" } as const;
      // There is no 02:30 on the 9th: the clock goes from 02:00 to 03:00 (07:00 UTC). It expires at
      // 03:00 EDT, the first time that exists after the jump.
      expect(iso(cacheExpiresAt(gap, at("2031-03-09T05:00:00.000Z"), "America/New_York"))).toBe(
        "2031-03-09T07:00:00.000Z",
      );
      // The next day it exists again.
      expect(iso(cacheExpiresAt(gap, at("2031-03-09T08:00:00.000Z"), "America/New_York"))).toBe(
        "2031-03-10T06:30:00.000Z",
      );
    });

    it("el borde del salto: un segundo antes vence a las 03:00; justo a las 03:00, al otro día", () => {
      const gap = { kind: "daily_at", time: "02:30" } as const;
      expect(iso(cacheExpiresAt(gap, at("2031-03-09T06:59:59.000Z"), "America/New_York"))).toBe(
        "2031-03-09T07:00:00.000Z",
      );
      expect(iso(cacheExpiresAt(gap, at("2031-03-09T07:00:00.000Z"), "America/New_York"))).toBe(
        "2031-03-10T06:30:00.000Z",
      );
    });

    it("toda hora dentro del salto vence a las 03:00, y las 03:00 siguen siendo las 03:00", () => {
      const stored = at("2031-03-09T05:00:00.000Z");
      for (const time of ["02:00", "02:01", "02:30", "02:59", "03:00"]) {
        const policy = { kind: "daily_at", time } as const;
        expect(iso(cacheExpiresAt(policy, stored, "America/New_York")), time).toBe(
          "2031-03-09T07:00:00.000Z",
        );
      }
      expect(
        instantsAtLocalTime("America/New_York", "2031-03-09", 150).map((ms) =>
          new Date(ms).toISOString(),
        ),
      ).toEqual(["2031-03-09T07:00:00.000Z"]);
    });
  });

  describe("el reloj retrocede una hora (Nueva York, 2031-11-02 a las 06:00 UTC)", () => {
    const twice = { kind: "daily_at", time: "01:30" } as const;

    it("la hora que ocurre dos veces vale en la primera si no pasó", () => {
      expect(iso(cacheExpiresAt(twice, at("2031-11-02T04:00:00.000Z"), "America/New_York"))).toBe(
        "2031-11-02T05:30:00.000Z",
      );
    });

    it("y en la segunda si ya pasó la primera", () => {
      expect(iso(cacheExpiresAt(twice, at("2031-11-02T05:45:00.000Z"), "America/New_York"))).toBe(
        "2031-11-02T06:30:00.000Z",
      );
    });

    it("pasadas las dos, vale hasta el día siguiente", () => {
      expect(iso(cacheExpiresAt(twice, at("2031-11-02T06:45:00.000Z"), "America/New_York"))).toBe(
        "2031-11-03T06:30:00.000Z",
      );
    });

    it("los instantes de una hora doble salen ordenados", () => {
      expect(
        instantsAtLocalTime("America/New_York", "2031-11-02", 90).map((ms) =>
          new Date(ms).toISOString(),
        ),
      ).toEqual(["2031-11-02T05:30:00.000Z", "2031-11-02T06:30:00.000Z"]);
    });
  });

  it("en Europa los saltos caen en otra fecha y a otra hora, y también se respetan", () => {
    const night = { kind: "daily_at", time: "02:30" } as const;
    // 2031-03-30: at 01:00 UTC the Berlin clock goes from 02:00 to 03:00. 02:30 does not exist: it
    // expires at 03:00, which is 01:00 UTC.
    expect(iso(cacheExpiresAt(night, at("2031-03-29T22:00:00.000Z"), "Europe/Berlin"))).toBe(
      "2031-03-30T01:00:00.000Z",
    );
    // 2031-10-26: at 01:00 UTC it goes back from 03:00 to 02:00; 02:30 happens twice.
    expect(iso(cacheExpiresAt(night, at("2031-10-25T22:00:00.000Z"), "Europe/Berlin"))).toBe(
      "2031-10-26T00:30:00.000Z",
    );
    expect(iso(cacheExpiresAt(night, at("2031-10-26T00:45:00.000Z"), "Europe/Berlin"))).toBe(
      "2031-10-26T01:30:00.000Z",
    );
  });

  describe("saltos de otra duración: el cálculo no supone una hora", () => {
    it("un salto de media hora (Lord Howe, 2031-10-05: de 02:00 a 02:30)", () => {
      const gap = { kind: "daily_at", time: "02:15" } as const;
      // 02:15 does not exist: it expires at 02:30 (+11:00), which is 15:30 UTC on the 4th.
      expect(iso(cacheExpiresAt(gap, at("2031-10-04T14:00:00.000Z"), "Australia/Lord_Howe"))).toBe(
        "2031-10-04T15:30:00.000Z",
      );
    });

    it("un día entero que no existe (Apia, 2011-12-30) vence cuando empieza el día siguiente", () => {
      const daily = { kind: "daily_at", time: "10:00" } as const;
      // Saved on the 29th at 11:00 (-10:00). The clock went from the 29th at 24:00 to the 31st at
      // 00:00 (+14:00): 10:00 on the 30th does not exist, and it expires at 00:00 on the 31st,
      // 10:00 UTC on the 30th.
      expect(iso(cacheExpiresAt(daily, at("2011-12-29T21:00:00.000Z"), "Pacific/Apia"))).toBe(
        "2011-12-30T10:00:00.000Z",
      );
    });
  });
});

const isoOf = (instant: number) => new Date(instant).toISOString();

/**
 * What `Intl` says the zone's clock shows at an instant: a reader apart from the product, written
 * here, so as not to check the reader with itself.
 */
function wallText(timeZone: string, instant: number): string {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone,
    hourCycle: "h23",
    era: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((found) => found.type === type)?.value ?? "";
  const year = part("year").padStart(4, "0");
  return `${part("era")} ${year}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

describe("los primeros años del calendario", () => {
  it("una fecha de los años 1 a 99 no se lee como del siglo veinte", () => {
    // Before, `Date.UTC` read year 50 as 1950 and the instant came out shifted.
    expect(instantsAtLocalTime("+05:30", "0050-06-15", 10 * 60).map(isoOf)).toEqual([
      "0050-06-15T04:30:00.000Z",
    ]);
    const [instant] = instantsAtLocalTime("America/Santiago", "0050-06-15", 10 * 60);
    expect(instant !== undefined && wallText("America/Santiago", instant)).toBe(
      "AD 0050-06-15 10:00:00",
    );
  });

  it("la medianoche del 0001-01-01 es la de la zona, con su adelanto de entonces", () => {
    // Before, the previous day, of year 1 BC, was read as of year 1 AD.
    expect(instantsAtLocalTime("+05:30", "0001-01-01", 0).map(isoOf)).toEqual([
      "0000-12-31T18:30:00.000Z",
    ]);
    for (const zone of ["Asia/Kolkata", "America/Santiago"]) {
      const found = instantsAtLocalTime(zone, "0001-01-01", 0);
      expect(found).toHaveLength(1);
      const [first = Number.NaN] = found;
      expect([wallText(zone, first), wallText(zone, first - 1000)]).toEqual([
        "AD 0001-01-01 00:00:00",
        "BC 0001-12-31 23:59:59",
      ]);
    }
  });
});

describe("los cambios de hora en el sur (Santiago, 2031)", () => {
  const zone = "America/Santiago";

  it("las 23:30 del 5 de abril ocurren dos veces: a las 02:30 y a las 03:30 UTC", () => {
    expect(instantsAtLocalTime(zone, "2031-04-05", 23 * 60 + 30).map(isoOf)).toEqual([
      "2031-04-06T02:30:00.000Z",
      "2031-04-06T03:30:00.000Z",
    ]);
  });

  it("las 00:30 del 7 de septiembre no existen: vencen a la 01:00, cuando termina el salto", () => {
    expect(instantsAtLocalTime(zone, "2031-09-07", 30).map(isoOf)).toEqual([
      "2031-09-07T04:00:00.000Z",
    ]);
  });
});
