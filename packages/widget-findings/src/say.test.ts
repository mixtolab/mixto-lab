import { describe, expect, it } from "vitest";
import type { News } from "./news";
import { NEWS, type NewsKind } from "./options";
import { datesFrom, dimension, knownOf, type Language, measure, resultOf } from "./testing";

const CALM = [100, 104, 99, 103, 98, 105, 99, 104, 101, 103, 99, 102];
const main = resultOf({ A: CALM, B: CALM.map((one) => one * 2) });
const news = (kind: NewsKind, size = 5, all = false): News => ({
  kind,
  size,
  rare: 0.01,
  often: 0,
  all,
});

describe("how what happened is told", () => {
  it("has every phrase, in both languages, against each thing and with each kind of goal", () => {
    const told = new Map<string, string>();
    for (const language of ["en", "es"] as const) {
      for (const against of ["previous", "year"] as const) {
        for (const goalIs of ["reach", "stay"] as const) {
          const { say } = knownOf(main, { against, goalIs }, { language });
          for (const kind of NEWS) {
            for (const all of [true, false]) {
              const said = [say.kind(kind), say.tells(news(kind, 5, all)), say.since(news(kind))];
              expect(said.join(" "), `${language} ${kind}`).not.toMatch(/[{}]|widgets\./);
              expect(said[0], kind).not.toBe("");
              told.set(`${language} ${against} ${goalIs} ${kind} ${all}`, said[1] ?? "");
            }
          }
        }
      }
    }
    expect(told.get("en previous reach highest false")).toBe("The highest in 5 months");
    expect(told.get("es previous reach highest false")).toBe("Lo más alto en 5 meses");
    expect(told.get("es year reach up false")).toBe("5 meses seguidos sobre el año anterior");
    expect(told.get("es previous stay missed false")).toBe(
      "Se pasó de su meta después de 5 meses sin pasarse",
    );
  });

  it("counts the same in the phrase, in the list and over the drawing", () => {
    const { say } = knownOf(main);
    for (const all of [true, false]) {
      const one = news("rise", 22, all);
      const many = all ? "23 months" : "22 months";
      expect(say.tells(one)).toContain(many);
      expect(say.since(one)).toBe(`in ${many}`);
      expect(say.lasts(one)).toBe(many);
    }
  });

  it.each([
    ["day", "3 días seguidos subiendo"],
    ["week", "3 semanas seguidas subiendo"],
    ["month", "3 meses seguidos subiendo"],
    ["quarter", "3 trimestres seguidos subiendo"],
    ["year", "3 años seguidos subiendo"],
  ] as const)("says it by what each time lasts: %s", (every, said) => {
    const dated = resultOf({ A: CALM }, { dates: datesFrom("2020-01-06", 12, every) });
    expect(knownOf(dated, {}, { language: "es" }).say.tells(news("up", 3))).toBe(said);
  });

  it("calls a date by what it lasts, and a week by the day it starts", () => {
    const at = (every: "day" | "week" | "month", language: Language = "es") => {
      const first = every === "month" ? "2025-02-01" : "2026-10-12";
      const dated = resultOf({ A: CALM }, { dates: datesFrom(first, 12, every) });
      const { say, reading } = knownOf(dated, {}, { language });
      const last = reading.times.moments.at(-1);
      if (!last) throw new Error("There are no dates.");
      return [say.on(last), say.shortDate(last), say.tickOfNow(last)];
    };
    expect(at("month")).toEqual(["en enero", "ene 2026", "ene 2026"]);
    expect(at("day", "en")).toEqual(["on Oct 23", "Oct 23", "Oct 23"]);
    expect(at("week", "en")[2]).toBe("Dec 28");
  });
});

describe("how much it changed", () => {
  const changeOf = (
    values: readonly number[],
    column: Parameters<typeof measure>[1],
    options: Record<string, unknown> = {},
  ) => {
    const one = resultOf({ A: values }, { value: measure("made", column) });
    const { say, reading } = knownOf(one, options);
    const [series] = reading.series;
    if (!series) throw new Error("There is nothing.");
    return [say.change(series, values.length - 1), say.fullChange(series, values.length - 1)];
  };

  it("is a percentage of a count, and the figure of what goes under zero", () => {
    expect(changeOf([80, 100], {})).toEqual(["+25.0%", "+20 (+25.0%)"]);
    expect(changeOf([-80, 100], {})).toEqual(["+180", "+180"]);
  });

  it("is in points between two percentages, however the source brings them", () => {
    expect(changeOf([0.11, 0.136], { type: "decimal", format: "percent", agg: "avg" })).toEqual([
      "+2.6 pp",
      "+2.6 pp",
    ]);
    expect(changeOf([11, 13.6], { type: "decimal", unit: "%", agg: "avg" })).toEqual([
      "+2.6 pp",
      "+2.6 pp",
    ]);
  });

  it("is said as somebody chose", () => {
    expect(changeOf([80, 100], {}, { change: "amount" })).toEqual(["+20", "+20"]);
    expect(changeOf([80, 100], {}, { change: "percent", changeDecimals: 0 })).toEqual([
      "+25%",
      "+25%",
    ]);
    expect(changeOf([80, 100], {}, { change: "both" })).toEqual(["+20 (+25.0%)", "+20 (+25.0%)"]);
    expect(changeOf([80, 100], {}, { change: "none" })).toEqual([null, null]);
  });

  it("is not a percentage nobody would read", () => {
    expect(changeOf([2, 900], {})).toEqual(["+898", "+898"]);
    expect(changeOf([0, 900], {})).toEqual(["+900", "+900"]);
  });
});

describe("the names", () => {
  it("are those of the data, and generic when it brings none", () => {
    const unnamed = resultOf(
      { A: CALM },
      { who: dimension("x1"), value: measure("v1"), when: dimension("d1", { type: "date" }) },
    );
    const { say } = knownOf(unnamed);
    expect([say.each, say.measure]).toEqual(["Item", "Value"]);
    expect(knownOf(main).say.measure).toBe("Loans");
    expect(knownOf(main, { valueName: "Books lent" }).say.measure).toBe("Books lent");
  });

  it("are those somebody wrote, for each thing that may happen and for the total", () => {
    const { say, reading } = knownOf(main, {
      news: [{ says: "up", name: "On the rise" }],
      totalName: "The whole network",
    });
    expect(say.kind("up")).toBe("On the rise");
    expect(reading.total && say.name(reading.total.series)).toBe("The whole network");
  });

  it("say that a name is missing", () => {
    const { say, reading } = knownOf(resultOf({ "": CALM, A: CALM }));
    const nobody = reading.series.find(({ who }) => who === "");
    expect(nobody && say.name(nobody)).not.toBe("");
  });
});
