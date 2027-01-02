import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL_KEYS, type ControlWords, periodSummary } from "./control-text";

/** The app texts, the same a person sees. */
const controls = (language: "es" | "en"): unknown =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
    ) as { widgets: { controls: unknown } }
  ).widgets.controls;

const at = (tree: unknown, key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        typeof node === "object" && node !== null ? Reflect.get(node, part) : undefined,
      tree,
    );

describe("las claves de los textos de los controles", () => {
  it("cada una que leen las funciones está en es y en en, como texto", () => {
    for (const language of ["es", "en"] as const) {
      const missing = CONTROL_KEYS.filter((key) => typeof at(controls(language), key) !== "string");
      expect(missing, language).toEqual([]);
    }
  });
});

describe("el nombre de un período en la ficha", () => {
  const t: ControlWords = (key, values) => (key === "range.week" ? `S${values?.week}` : key);
  const write = () => (value: unknown) => String(value);
  const monday = { locale: "en", weekStart: 1, today: "2026-12-28" };
  const of = (from: string, to: string, calendar = monday) =>
    periodSummary({ kind: "fixed", from, to }, t, write, calendar);

  it("una semana entera se llama por su número, con sus fechas al lado", () => {
    const week = of("2026-12-14", "2026-12-20");
    expect(week.title).toBe("S51");
    expect(week.detail).toContain("Dec");
    expect(week.detail).toContain("14");
    expect(week.detail).toContain("20");
    expect(week.detail).not.toContain("2026");
  });

  it("la semana es la del espacio: la que empieza el domingo, también", () => {
    const sunday = { ...monday, weekStart: 7 };
    expect(of("2026-12-13", "2026-12-19", sunday).title).toBe("S50");
    // With Sunday weeks, Monday to Sunday is not a week: it is said by its dates.
    expect(of("2026-12-14", "2026-12-20", sunday).detail).toBeNull();
  });

  it("un mes y un año enteros se llaman por su nombre", () => {
    expect(of("2026-12-01", "2026-12-31")).toEqual({ title: "December 2026", detail: null });
    expect(of("2026-02-01", "2026-02-28").title).toBe("February 2026");
    expect(of("2026-01-01", "2026-12-31")).toEqual({ title: "2026", detail: null });
  });

  it("varios meses o años enteros, también: día por día ocupan media línea", () => {
    expect(of("2025-01-01", "2026-12-31")).toEqual({ title: "2025–2026", detail: null });
    expect(of("2026-01-01", "2026-06-30").title).toMatch(/^Jan\W+Jun 2026$/);
    expect(of("2025-11-01", "2026-02-28").title).toBe("Nov 2025 – Feb 2026");
    // One day short of whole, it is said by its dates.
    expect(of("2026-01-01", "2026-06-29").title).toContain("29");
  });

  it("lo demás va con sus fechas, y con el año si no es el de hoy", () => {
    const short = of("2026-12-03", "2026-12-09");
    expect(short.title).toContain("Dec");
    expect(short.title).not.toContain("2026");
    expect(of("2025-12-03", "2025-12-09").title).toContain("2025");
    expect(of("2026-12-28", "2027-01-05").title).toContain("2027");
  });

  it("un atajo relativo, o lo que no es un rango de días, se lee como antes", () => {
    const relative = {
      kind: "relative",
      preset: "this_month",
      days: null,
      previous: false,
    } as const;
    expect(periodSummary(relative, t, write, monday)).toEqual({
      title: "range.thisMonth",
      detail: null,
    });
    // One that ends today says so, and so does the one before it, which an address may bring.
    for (const [preset, now, before] of [
      ["week_to_date", "range.weekToDate", "range.lastWeekToDate"],
      ["month_to_date", "range.monthToDate", "range.lastMonthToDate"],
      ["year_to_date", "range.yearToDate", "range.lastYearToDate"],
    ] as const) {
      const said = (previous: boolean) =>
        periodSummary({ ...relative, preset, previous }, t, write, monday).title;
      expect([said(false), said(true)]).toEqual([now, before]);
    }
    // A reversed range is not given a made-up name.
    expect(of("2026-12-20", "2026-12-14").title).toBe("range.fixed");
  });
});
