/**
 * The measures a page declares over a model (ADR 0390), with data of several subjects: they are used
 * like those of the model, and every page that is left is one the server accepts.
 */
import { parseFormula, withMeasureNames } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { modelGroups } from "./data-list";
import { emptyPageDocument } from "./document";
import { fieldsOf, widgetIn } from "./edit-widget";
import type { DocumentObject, EditorModelField } from "./model";
import { wordsOf } from "./model-words";
import { bringing, goTogether, looseAt } from "./own-columns";
import {
  formulasOver,
  inTheModel,
  leftInModel,
  measureUsers,
  pageMeasures,
  removeMeasure,
  stillToCome,
  type WrittenMeasure,
  withLeft,
  withPageMeasures,
  withThoseOfPage,
  writeMeasure,
} from "./page-measures";
import { type Datum, placesOf, putField, startWith } from "./place-field";
import { LIBRARY, problems, STOCK, type Subject, TYPES, typeOf, WEATHER } from "./testing/subjects";

const formulaOf = (text: string) => {
  const read = parseFormula(text, { kind: "model" });
  if (!read.ok) throw new Error(text);
  return read.formula;
};
const written = (label: string, text: string, more: object = {}): WrittenMeasure => ({
  label,
  formula: formulaOf(text),
  ...more,
});
/** The model as the editor sees it once the page has those measures. */
const seenIn = ({ seen }: Subject, document: DocumentObject) => {
  const [model] = withPageMeasures([seen], document);
  if (model === undefined) throw new Error("no model");
  return model;
};
const measureIn = (given: Subject, document: DocumentObject, name: string): EditorModelField => {
  const found = seenIn(given, document).fields.find((one) => one.name === name);
  if (found === undefined) throw new Error(`${name} is not offered`);
  return found;
};

const EACH: readonly (readonly [string, Subject, string, string])[] = [
  ["Weather", WEATHER, "SUM([readings].[rain]) / COUNTUNIQUE([stations].[zone])", "zone"],
  ["Library", LIBRARY, "SUM([loans].[days]) / COUNTROWS([loans])", "theme"],
  ["Pantry", STOCK, "SUM([jars].[grams]) / COUNTUNIQUE([jars].[jar])", "jar"],
];

describe("a measure of the page", () => {
  it.each(EACH)("%s: it is drawn like one of the model", (_, given, text, by) => {
    const snapshot = given === STOCK ? { overTime: "last" } : {};
    const { document, name } = writeMeasure(
      emptyPageDocument("Any"),
      given.seen,
      null,
      written("Per each one", text, snapshot),
    );
    expect(name).toBe("_per_each_one");
    expect(problems(given, document)).toEqual([]);

    const model = seenIn(given, document);
    const field = measureIn(given, document, name);
    expect(field).toMatchObject({ label: "Per each one", role: "measure", page: true });
    const datum: Datum = { kind: "model", model, field };
    const catalog = { datasets: given.datasets, models: [model] };
    const type = typeOf("bar-chart");
    const made = startWith(document, type, datum, "A chart", TYPES, catalog);
    if (made === null) throw new Error("it does not start");
    expect(problems(given, made.document)).toEqual([]);

    // Anything its tables reach separates it.
    const cut = modelGroups(model, new Map(given.datasets.map((one) => [one.id, one])))
      .flatMap((group) => group.rows)
      .find((row) => row.column === by)?.datum;
    if (!cut) throw new Error(`no ${by}`);
    const place = { slot: "axis", index: 0 };
    const separated = putField(made.document, made.id, type, cut, place);
    if (separated === null) throw new Error("it is not separated");
    expect(problems(given, separated)).toEqual([]);
    expect(placesOf(type, widgetIn(separated, made.id), datum)).toHaveLength(1);
  });

  it("only goes with what its tables reach", () => {
    const { document, name } = writeMeasure(
      emptyPageDocument("Any"),
      WEATHER.seen,
      null,
      written("Rain", "SUM([readings].[rain])"),
    );
    const seen = seenIn(WEATHER, document);
    const separates = (table: string, column: string) => {
      const loose = looseAt(seen, table, column);
      if (loose === null) throw new Error(`no ${table}.${column}`);
      const { model, field } = bringing(seen, loose, null);
      return goTogether(model, measureIn(WEATHER, document, name), field);
    };
    expect(separates("readings", "taken_on")).toBe(true);
    expect(separates("stations", "zone")).toBe(true);
    expect(separates("visits", "day")).toBe(false);
  });

  it("takes the tables and the columns of those it uses", () => {
    const first = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const second = writeMeasure(
      first.document,
      LIBRARY.seen,
      null,
      written("Twice", `[${first.name}] * 2 + [average_days]`),
    );
    const field = measureIn(LIBRARY, second.document, second.name);
    expect(field.tables).toEqual(["loans"]);
    expect(field.columns).toEqual([{ table: "loans", column: "days" }]);
    const model = seenIn(LIBRARY, second.document);
    const { calculation } = field;
    if (calculation?.kind !== "formula") throw new Error("no formula");
    expect(wordsOf(model).write(calculation.formula)).toBe("[Loans] * 2 + [Average days]");
  });

  it("goes hidden with a column kept from everyone, also through another", () => {
    const first = writeMeasure(
      emptyPageDocument("Any"),
      WEATHER.seen,
      null,
      written("Secrets", "COUNTUNIQUE([readings].[secret])"),
    );
    const second = writeMeasure(
      first.document,
      WEATHER.seen,
      null,
      written("More secrets", `[${first.name}] + 1`),
    );
    expect(measureIn(WEATHER, second.document, second.name).hidden).toBe(true);
  });

  it("one that ends up using itself is offered, and does not hang", () => {
    const first = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const { document } = writeMeasure(
      first.document,
      LIBRARY.seen,
      first.name,
      written("Loans", `[${first.name}] + 1`),
    );
    expect(measureIn(LIBRARY, document, first.name).label).toBe("Loans");
    expect(problems(LIBRARY, document)).not.toEqual([]);
  });
});

describe("what is written", () => {
  it("does not take the name of another, nor that of a column a chart brings", () => {
    const base = emptyPageDocument("Any");
    const rain = WEATHER.seen.tables?.[0];
    const column = rain?.columns?.find((one) => one.name === "rain");
    if (!rain || !column) throw new Error("no rain");
    const made = startWith(
      base,
      typeOf("bar-chart"),
      { kind: "loose", model: WEATHER.seen, table: rain, column },
      "Rain",
      TYPES,
      { datasets: WEATHER.datasets, models: [WEATHER.seen] },
    );
    if (made === null) throw new Error("it does not start");
    const [brought] = fieldsOf(widgetIn(made.document, made.id), "values");
    if (brought?.kind !== "model") throw new Error("nothing brought");
    const label = brought.name.slice(1).replaceAll("_", " ");
    const formula = "SUM([readings].[rain])";
    const first = writeMeasure(made.document, WEATHER.seen, null, written(label, formula));
    const second = writeMeasure(first.document, WEATHER.seen, null, written(label, formula));
    expect(new Set([brought.name, first.name, second.name]).size).toBe(3);
    expect(problems(WEATHER, second.document)).toEqual([]);
  });

  it("goes over a page of before, which stays as it was besides", () => {
    const { measures: _measures, ...old } = emptyPageDocument("Any");
    const { document } = writeMeasure(
      { ...old, schemaVersion: 7 },
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    expect(document.schemaVersion).toBe(emptyPageDocument("").schemaVersion);
    expect(problems(LIBRARY, document)).toEqual([]);
  });

  it("is not removed while something uses it, and says what", () => {
    const base = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const more = writeMeasure(
      base.document,
      LIBRARY.seen,
      null,
      written("Twice", `[${base.name}] * 2`),
    );
    const model = seenIn(LIBRARY, more.document);
    const field = measureIn(LIBRARY, more.document, more.name);
    const made = startWith(
      more.document,
      typeOf("bar-chart"),
      { kind: "model", model, field },
      "Loans",
      TYPES,
      { datasets: LIBRARY.datasets, models: [model] },
    );
    if (made === null) throw new Error("it does not start");
    expect(measureUsers(made.document, base.name)).toEqual({ charts: [], measures: ["Twice"] });
    expect(measureUsers(made.document, more.name)).toEqual({ charts: [made.id], measures: [] });
    expect(removeMeasure(made.document, base.name)).toBeNull();
    expect(removeMeasure(made.document, more.name)).toBeNull();
    const left = removeMeasure(more.document, more.name);
    expect([...pageMeasures(left).keys()]).toEqual([base.name]);
  });

  it("once in the model, its charts and the other measures ask the model for it", () => {
    const base = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const more = writeMeasure(
      base.document,
      LIBRARY.seen,
      null,
      written("Twice", `[${base.name}] * 2`),
    );
    const model = seenIn(LIBRARY, more.document);
    const made = startWith(
      more.document,
      typeOf("bar-chart"),
      { kind: "model", model, field: measureIn(LIBRARY, more.document, base.name) },
      "Loans",
      TYPES,
      { datasets: LIBRARY.datasets, models: [model] },
    );
    if (made === null) throw new Error("it does not start");
    const next = inTheModel(made.document, { [base.name]: "loans_2" });
    expect(formulasOver(next, LIBRARY.seen.id)).toEqual({
      [more.name]: { kind: "formula", ...written("Twice", "[loans_2] * 2") },
    });
    expect(JSON.stringify(next)).not.toContain(base.name);
    // The model has it by then: it is what it answers with.
    const { formula } = written("Loans", "COUNTROWS([loans])");
    const loans = { label: "Loans", value: { kind: "formula" as const, formula } };
    const grown = {
      ...LIBRARY,
      model: { ...LIBRARY.model, measures: { ...LIBRARY.model.measures, loans_2: loans } },
    };
    expect(problems(grown, next)).toEqual([]);
  });

  it.each(EACH)(
    "%s: its model offers it since it is left there, before it is read again",
    (...of) => {
      const [, given, text] = of;
      const base = writeMeasure(emptyPageDocument("Any"), given.seen, null, written("One", text));
      const more = writeMeasure(
        base.document,
        given.seen,
        null,
        written("Twice", `[${base.name}] * 2`),
      );
      const names = { [base.name]: "one", [more.name]: "twice" };
      const model = seenIn(given, more.document);
      const left = leftInModel(model, more.document, names);
      expect(left.map((one) => [one.modelId, one.field.name])).toEqual([
        [given.seen.id, "one"],
        [given.seen.id, "twice"],
      ]);
      // The page of after asks the model for them, and has none of its own.
      const [offered] = withPageMeasures(
        withLeft([given.seen], left),
        inTheModel(more.document, names),
      );
      const labels = offered?.fields.flatMap((one) => (one.role === "measure" ? [one.label] : []));
      expect(labels?.filter((one) => one === "One" || one === "Twice")).toEqual(["One", "Twice"]);
      expect(offered?.fields.some((one) => one.page === true)).toBe(false);
      const twice = offered?.fields.find((one) => one.name === "twice");
      expect(twice?.calculation).toEqual({
        kind: "formula",
        formula: withMeasureNames(formulaOf("[x] * 2"), () => "one"),
      });
      // What is published has them as the server leaves them there: the page is accepted with them.
      const grown = {
        ...given.model,
        measures: {
          ...given.model.measures,
          ...Object.fromEntries(left.map(({ field, measure }) => [field.name, measure])),
        },
      };
      expect(grown.measures.twice).toEqual({ label: "Twice", value: twice?.calculation });
      expect(problems({ ...given, model: grown }, inTheModel(more.document, names))).toEqual([]);
      // It comes from the same data, so it goes together with the same.
      const before = measureIn(given, more.document, more.name);
      expect([twice?.tables, twice?.columns]).toEqual([before.tables, before.columns]);
    },
  );

  it("once the model is read again, it is the one that says what it has", () => {
    const made = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const left = leftInModel(LIBRARY.seen, made.document, { [made.name]: "loans_2" });
    const [grown] = withLeft([LIBRARY.seen], left);
    if (grown === undefined) throw new Error("no model");
    const other = { ...WEATHER.seen, id: "0190f0c4-0000-7000-8000-0000000000aa" };
    expect(stillToCome([LIBRARY.seen, other], left)).toEqual(left);
    expect(stillToCome([grown], left)).toEqual([]);
    const models = [grown];
    expect(withLeft(models, left)).toBe(models);
    expect(withLeft([other], left)).toEqual([other]);
  });

  it("is asked with those it uses, over what is published", () => {
    const base = writeMeasure(
      emptyPageDocument("Any"),
      LIBRARY.seen,
      null,
      written("Loans", "COUNTROWS([loans])"),
    );
    const { document, name } = writeMeasure(
      base.document,
      LIBRARY.seen,
      null,
      written("Twice", `[${base.name}] * 2`),
    );
    expect(Object.keys(formulasOver(document, LIBRARY.seen.id, [name])).sort()).toEqual(
      [base.name, name].sort(),
    );
    expect(Object.keys(formulasOver(document, LIBRARY.seen.id, [base.name]))).toEqual([base.name]);
    expect(formulasOver(document, WEATHER.seen.name)).toEqual({});
    const whole = withThoseOfPage(LIBRARY.model, document, LIBRARY.seen.id);
    expect(Object.keys(whole.measures).sort()).toEqual(
      [...Object.keys(LIBRARY.model.measures), base.name, name].sort(),
    );
  });
});
