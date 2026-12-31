/**
 * The own month sheet and picker (ADR 0292): day counts without a time zone, the week that starts
 * where the workspace says, and the browser control that stays underneath for the form.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Calendar } from "./calendar";
import {
  addDays,
  addMonths,
  clampDay,
  dayNumber,
  monthWeeks,
  weekday,
  weekNumber,
  weekStartOf,
} from "./calendar-days";
import { DateInput } from "./date-input";
import { readSelectOptions, SelectInput } from "./select-input";

const labels = { previousMonth: "Mes anterior", nextMonth: "Mes siguiente" };

describe("las cuentas de días", () => {
  it("leen solo días que existen", () => {
    expect(dayNumber("2026-02-28")).not.toBeNull();
    expect(dayNumber("2026-02-29")).toBeNull();
    expect(dayNumber("2028-02-29")).not.toBeNull();
    expect(dayNumber("28-02-2026")).toBeNull();
  });

  it("suman días y meses sin pasar por la zona del navegador", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    // January 31 plus one month is the last day of February.
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", -12)).toBe("2025-12-15");
  });

  it("count the days of the years under 100 as they are written", () => {
    expect(addDays("0001-01-01", 1)).toBe("0001-01-02");
    expect(addDays("0099-12-31", 1)).toBe("0100-01-01");
    expect(addMonths("0050-01-31", 1)).toBe("0050-02-28");
    expect(addMonths("0099-12-15", 1)).toBe("0100-01-15");
    expect(dayNumber("0099-02-29")).toBeNull();
    const weeks = monthWeeks("0050-03-01", 1);
    expect(weeks.flat()).toContain("0050-03-31");
    expect(weeks.every((week) => week.length === 7)).toBe(true);
  });

  it("cuentan la semana de 1 (lunes) a 7 (domingo) y empiezan donde dice el espacio", () => {
    expect(weekday("2026-12-28")).toBe(1);
    expect(weekday("2026-12-27")).toBe(7);
    expect(weekStartOf("2026-12-30", 1)).toBe("2026-12-28");
    expect(weekStartOf("2026-12-30", 7)).toBe("2026-12-27");
  });

  it("la hoja de un mes son semanas enteras que cubren todo el mes", () => {
    for (const weekStart of [1, 6, 7]) {
      const weeks = monthWeeks("2026-02-01", weekStart);
      const all = weeks.flat();
      expect(all).toContain("2026-02-01");
      expect(all).toContain("2026-02-28");
      expect(weeks.every((week) => week.length === 7)).toBe(true);
      expect(weekday(all[0] ?? "")).toBe(weekStart);
    }
  });

  it("un día fuera de los extremos se lleva al más cercano", () => {
    expect(clampDay("2026-01-01", "2026-02-01", "2026-03-01")).toBe("2026-02-01");
    expect(clampDay("2026-04-01", "2026-02-01", "2026-03-01")).toBe("2026-03-01");
    expect(clampDay("2026-02-10")).toBe("2026-02-10");
  });
});

describe("la hoja del mes", () => {
  const html = (weekStart: number) =>
    renderToStaticMarkup(
      <Calendar
        locale="es"
        weekStart={weekStart}
        labels={labels}
        from="2026-12-14"
        to="2026-12-16"
        today="2026-12-28"
        min="2026-12-02"
        onPick={() => undefined}
      />,
    );

  it("marca el rango elegido y hoy, y no deja elegir antes del mínimo", () => {
    const out = html(1);
    const pressed = [...out.matchAll(/data-day="([0-9-]+)"[^>]*aria-pressed="true"/g)].map(
      (m) => m[1],
    );
    expect(pressed).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
    expect(out).toMatch(/data-day="2026-12-28"[^>]*aria-current="date"/);
    expect(out).toMatch(/data-day="2026-12-01"[^>]*disabled=""/);
    // Only one day receives focus with Tab: the chosen one.
    expect(out.match(/tabindex="0"/g)).toHaveLength(1);
    expect(out).toMatch(/data-day="2026-12-14" tabindex="0"/);
  });

  it("la semana empieza en el día del espacio", () => {
    expect(html(1)).toMatch(/<th scope="col" abbr="lunes"/);
    expect(html(7)).toMatch(/<th scope="col" abbr="domingo"/);
  });
});

describe("el selector propio", () => {
  it("lee las opciones como el navegador, también dentro de grupos y listas", () => {
    const options = readSelectOptions(
      <>
        <option value="">Ninguna</option>
        {["a", "b"].map((v) => (
          <option key={v} value={v}>
            Opción {v}
          </option>
        ))}
        <optgroup label="Más" disabled>
          <option>Sin valor</option>
        </optgroup>
      </>,
    );
    expect(options).toEqual([
      { value: "", label: "Ninguna", disabled: false, group: null },
      { value: "a", label: "Opción a", disabled: false, group: null },
      { value: "b", label: "Opción b", disabled: false, group: null },
      { value: "Sin valor", label: "Sin valor", disabled: true, group: "Más" },
    ]);
  });

  it("deja el <select> del navegador escondido para el formulario, y el botón dice lo elegido", () => {
    const out = renderToStaticMarkup(
      <SelectInput id="zona" name="zona" defaultValue="b" required>
        <option value="a">Norte</option>
        <option value="b">Sur</option>
      </SelectInput>,
    );
    expect(out).toMatch(/<select name="zona" required="" tabindex="-1" aria-hidden="true"/);
    expect(out).toMatch(/<option value="b" selected="">Sur<\/option>/);
    expect(out).toMatch(/<button type="button" id="zona" role="combobox"[^>]*>.*Sur.*<\/button>/);
  });

  it("el campo de fecha guarda aaaa-mm-dd y muestra la fecha con el formato del espacio", () => {
    const out = renderToStaticMarkup(
      <DateInput
        id="dia"
        name="dia"
        defaultValue="2026-12-14"
        locale="es"
        weekStart={1}
        labels={labels}
      />,
    );
    expect(out).toMatch(
      /<input type="date"[^>]*aria-hidden="true"[^>]*name="dia" value="2026-12-14"/,
    );
    expect(out).toContain("14 dic 2026");
  });
});

describe("el número de la semana", () => {
  it("con la semana que empieza el lunes es el de ISO 8601", () => {
    expect(weekNumber("2026-12-14", 1)).toBe(51);
    expect(weekNumber("2026-12-20", 1)).toBe(51);
    // 2026 has 53 weeks, and the first days of 2027 fall in the last of them.
    expect(weekNumber("2026-12-28", 1)).toBe(53);
    expect(weekNumber("2027-01-03", 1)).toBe(53);
    expect(weekNumber("2027-01-04", 1)).toBe(1);
  });

  it("sigue al día en que empieza la semana del espacio", () => {
    // With Sunday-to-Saturday weeks, that of January 3 to 9, 2027 is the first of the year.
    expect(weekNumber("2027-01-03", 7)).toBe(1);
    // The previous one starts on December 27: its fourth day is from 2026, and it is the last of
    // that year.
    expect(weekNumber("2027-01-02", 7)).toBe(52);
  });
});
