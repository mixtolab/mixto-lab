/** What is written of the calendar, by hand: calculating it with `Intl` would compare it with itself. */
import { describe, expect, it } from "vitest";
import { calendarNames, calendarWriter } from "./calendar";

describe("los nombres del calendario", () => {
  it("parte el lunes y en enero, en el idioma pedido", () => {
    const es = calendarNames("es");
    expect(es.weekdays).toHaveLength(7);
    expect(es.months).toHaveLength(12);
    expect([es.weekdays[0], es.weekdays[6]]).toEqual(["lunes", "domingo"]);
    expect([es.months[0], es.months[11]]).toEqual(["enero", "diciembre"]);
    expect(calendarNames("en").weekdays[0]).toBe("Monday");
  });
});

describe("la hoja de un mes", () => {
  it("escribe un día de calendario sin correrlo de día, en el idioma pedido", () => {
    const es = calendarWriter("es");
    // March 1, 2026 was a Sunday: in a zone west of UTC, read as an instant, it would be Saturday.
    expect(es.weekdayLong("2026-03-01")).toBe("domingo");
    expect(es.dayNumber("2026-03-01")).toBe("1");
    expect(es.month("2026-09-14")).toBe("septiembre de 2026");
    expect(calendarWriter("en").month("2026-09-14")).toBe("September 2026");
    expect(es.full("2026-12-14")).toBe("lunes, 14 de diciembre de 2026");
  });

  it("lo que no es un día queda igual, y un idioma mal escrito no rompe la hoja", () => {
    expect(calendarWriter("es").date("14/12/2026")).toBe("14/12/2026");
    expect(calendarWriter("es").date("2026-02-30")).toBe("2026-02-30");
    expect(calendarWriter("no es un idioma").dayNumber("2026-12-14")).toBe("14");
  });
});

it("the months of a period are said without its year, and once if it is only one", () => {
  const { months } = calendarWriter("en");
  expect(months("2026-01-05", "2026-01-31")).toBe("Jan");
  expect(months("2026-01-05", "2026-03-31").replace(/\s/g, " ")).toBe("Jan – Mar");
  expect(months("Q1", "Q2").replace(/\s/g, " ")).toBe("Q1 – Q2");
  // In every language they are two names and a dash, never the words that join two whole dates.
  for (const locale of ["es", "es-CL", "es-MX", "pt-BR", "fr", "de", "ja"]) {
    const { months: joined } = calendarWriter(locale);
    const [first, last] = [joined("2026-01-05", "2026-01-05"), joined("2026-10-05", "2026-10-05")];
    expect(joined("2026-01-05", "2026-10-05").replace(/\s/g, " "), locale).toBe(
      `${first} – ${last}`,
    );
  }
});
