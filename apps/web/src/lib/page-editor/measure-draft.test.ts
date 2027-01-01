/** A measure written beside the page (ADR 0390), and what it can start from, with several subjects. */
import { describe, expect, it } from "vitest";
import { problemOf } from "@/lib/formula-editor/assist";
import { emptyPageDocument } from "./document";
import {
  draftOf,
  type MeasureDraft,
  type MeasureGround,
  nameProblem,
  newDraft,
  readDraft,
} from "./measure-draft";
import { startersFor } from "./measure-starters";
import { wordsOf } from "./model-words";
import { followedBy } from "./own-columns";
import { measureField, withPageMeasures, withThoseOfPage, writeMeasure } from "./page-measures";
import { LIBRARY, problems, STOCK, SUBJECTS, type Subject, WEATHER } from "./testing/subjects";

const groundOf = (
  { model, seen, datasets }: Subject,
  document = emptyPageDocument("Any"),
): MeasureGround => ({
  published: withThoseOfPage(model, document, seen.id),
  model: withPageMeasures([seen], document)[0] ?? seen,
  datasets,
  currency: "EUR",
});
const typed = (given: Subject, text: string, more: Partial<MeasureDraft> = {}): MeasureDraft => ({
  ...newDraft(given.seen.id),
  label: "Mine",
  text,
  ...more,
});
const readIn = (given: Subject, draft: MeasureDraft, ground = groundOf(given)) =>
  readDraft(ground, draft, wordsOf(ground.model));
/** The place and the reason of what is wrong with that text. */
const wrongIn = (given: Subject, text: string) => {
  const ground = groundOf(given);
  const words = wordsOf(ground.model);
  const { check } = readDraft(ground, typed(given, text), words);
  const found = problemOf(text, words.read, check);
  return found && { reason: found.reason, at: text.slice(found.from, found.to) };
};

describe("a measure while it is written", () => {
  it("is read with the names people see, and comes back the same", () => {
    const text = "SUM([Rain]) / COUNTUNIQUE([Zone])";
    const draft = typed(WEATHER, text, {
      description: "How much falls",
      format: "number",
      decimals: 1,
      unit: "mm",
    });
    const { written, sound } = readIn(WEATHER, draft);
    expect(sound).toBe(true);
    if (written === null) throw new Error("not read");
    const { document, name } = writeMeasure(emptyPageDocument("Any"), WEATHER.seen, null, written);
    expect(problems(WEATHER, document)).toEqual([]);
    const { model } = groundOf(WEATHER, document);
    expect(draftOf(WEATHER.seen.id, name, written, wordsOf(model))).toEqual({ ...draft, name });
  });

  it("says what is wrong where it is", () => {
    expect(wrongIn(WEATHER, "SUM([Rain]) / [Temperature]")?.reason).toBe("mixed_levels");
    expect(wrongIn(WEATHER, "SUM([Rainfall])")).toEqual({
      reason: "unknown_name",
      at: "[Rainfall]",
    });
    expect(wrongIn(WEATHER, "1 + COUNTUNIQUE([secret])")).toEqual({
      reason: "protected_column",
      at: "[secret]",
    });
    expect(wrongIn(LIBRARY, "1 + CHANGE([Average days])")).toEqual({
      reason: "nothing_to_compare",
      at: "CHANGE([Average days])",
    });
    expect(wrongIn(LIBRARY, "[Average days] * 2")).toBeNull();
  });

  it("asks how the dates are put together only of tables that keep pictures", () => {
    const stock = readIn(STOCK, typed(STOCK, "SUM([grams])", { overTime: "average" }));
    expect(stock).toMatchObject({ overDates: true, sound: true });
    expect(stock.written?.overTime).toBe("average");
    const loans = readIn(LIBRARY, typed(LIBRARY, "SUM([Days out])"));
    expect(loans).toMatchObject({ overDates: false, sound: true });
    expect(loans.written).not.toHaveProperty("overTime");
  });

  it("one that is changed is not taken for another", () => {
    const { written } = readIn(LIBRARY, typed(LIBRARY, "COUNTROWS([Loans])"));
    if (written === null) throw new Error("not read");
    const page = writeMeasure(emptyPageDocument("Any"), LIBRARY.seen, null, written);
    const ground = groundOf(LIBRARY, page.document);
    const draft = typed(LIBRARY, "COUNTROWS([Loans]) * 2", { name: page.name });
    expect(readIn(LIBRARY, draft, ground).sound).toBe(true);
    expect(readIn(LIBRARY, { ...draft, text: "[Mine] * 2" }, ground).sound).toBe(false);
    expect(nameProblem(ground.model, draft)).toBeNull();
    expect(nameProblem(ground.model, { ...draft, name: null })).toBe("taken");
    expect(nameProblem(ground.model, { name: null, label: "Average day" })).toBeNull();
    expect(nameProblem(ground.model, { name: null, label: "Ávérage days" })).toBe("taken");
    expect(nameProblem(ground.model, { name: null, label: "  " })).toBe("missing");
  });
});

describe("what a measure can start from", () => {
  it.each(SUBJECTS)("%s: every one can be calculated, and its examples are data", (_, given) => {
    const ground = groundOf(given);
    const words = wordsOf(ground.model);
    const sound = (text: string) => readDraft(ground, typed(given, text), words).sound;
    const found = startersFor(ground.model, words, { valid: sound, profileOf: () => null });
    expect(found.map((one) => one.kind)).toContain("average");
    expect(found.map((one) => one.kind)).toContain("ratio");
    expect(found.map((one) => one.kind)).toContain("distinct");
    for (const { text, examples } of found) {
      expect(sound(text), text).toBe(true);
      expect(examples.length).toBeGreaterThan(0);
      for (const [from, to] of examples) expect(text.slice(from, to)).toMatch(/^\[.+\]$/);
    }
  });

  it("divides what is added up by what its own rows are of, so that it can be followed in time", () => {
    const ground = groundOf(WEATHER);
    const words = wordsOf(ground.model);
    const found = startersFor(ground.model, words, {
      valid: (text) => readDraft(ground, typed(WEATHER, text), words).sound,
      profileOf: () => null,
    });
    const text = found.find((one) => one.kind === "ratio")?.text ?? "";
    expect(text).toBe("SUM([Rain]) / COUNTUNIQUE([station_id])");
    const { written } = readIn(WEATHER, typed(WEATHER, text));
    if (written === null) throw new Error("not read");
    expect(followedBy(ground.model, measureField(ground.model, "any", written))).toMatchObject({
      levels: expect.arrayContaining(["month", "day"]),
    });
  });

  it("starts from what can be followed in time, if there is any", () => {
    const ground = groundOf(LIBRARY);
    const words = wordsOf(ground.model);
    const dated = new Set(
      (ground.model.tables ?? []).flatMap((one) => (one.date ? [one.name] : [])),
    );
    expect(dated.size).toBeGreaterThan(0);
    const found = startersFor(ground.model, words, {
      valid: (text) => readDraft(ground, typed(LIBRARY, text), words).sound,
      profileOf: () => null,
    });
    for (const kind of ["average", "ratio"]) {
      const { written } = readIn(
        LIBRARY,
        typed(LIBRARY, found.find((one) => one.kind === kind)?.text ?? ""),
      );
      if (written === null) throw new Error("not read");
      const { tables } = measureField(ground.model, "any", written);
      expect(tables?.every((one) => dated.has(one))).toBe(true);
    }
  });

  it("counts what repeats the most, written as a text", () => {
    const ground = groundOf(WEATHER);
    const words = wordsOf(ground.model);
    const found = startersFor(ground.model, words, {
      valid: (text) => readDraft(ground, typed(WEATHER, text), words).sound,
      profileOf: (_, name) => ({
        name,
        type: "text",
        filled: 9,
        distinct: 2,
        top: [{ value: 'The "old" one', count: 7 }],
      }),
    });
    expect(found.find((one) => one.kind === "matching")?.text).toBe(
      'COUNTROWS([Stations], [Zone] = "The ""old"" one")',
    );
  });
});
