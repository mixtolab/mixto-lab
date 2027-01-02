/**
 * Which values are in each set a question looks at (ADR 0430). They are known before calculating
 * anything: the measure the set asks for, cut by its dimension, in the period of the question and in the
 * one it is compared with or, if it says them apart, in those of its own (ADR 0467). It is one more
 * question to the same model, so the paths, the permissions and the snapshots are the usual ones.
 */
import type { CommonValue } from "@mixto/connectors";
import { isAppError } from "@mixto/core";
import {
  DATA_MODEL_QUESTION_LIST_MAX,
  type DataModel,
  type DataModelAnswer,
  type DataModelAnswerSet,
  type DataModelErrorCode,
  type DataModelQuestion,
  type DataModelSet,
  measureSets,
} from "@mixto/core/data-model";
import { addDays, type DateRange, rangeLength } from "../dates";
import { atOnce } from "./at-once";
import { type ComparedPeriod, commonRange, comparedPeriod } from "./compared";
import type { Engine } from "./engine-context";

export type SetFound =
  | { readonly kind: "values"; readonly values: readonly CommonValue[] }
  /** Whoever asks does not see the measure or the dimension: nor, then, what depends on them. */
  | { readonly kind: "restricted" }
  | { readonly kind: "unavailable"; readonly reason: DataModelErrorCode };

export interface SetsRead {
  /** By their name in the model. */
  readonly found: ReadonlyMap<string, SetFound>;
  readonly told: readonly DataModelAnswerSet[];
}

/** An answer, and whether its figure or its cut do not reach whoever asks. */
export interface SetAnswer {
  readonly answer: DataModelAnswer;
  readonly hidden: boolean;
}
type AskSet = (question: DataModelQuestion) => Promise<SetAnswer>;
type Filters = DataModelQuestion["filters"];
type DayValue = NonNullable<NonNullable<DataModelQuestion["setsPeriod"]>["during"]>[number];

/** The sets of a measure together with those of the question, each once and always in the same order. */
export const joinSets = (...names: (readonly string[] | undefined)[]): readonly string[] =>
  [...new Set(names.flatMap((one) => one ?? []))].sort();

/** Those the figures of this question look at. */
function setsAsked(model: DataModel, question: DataModelQuestion): readonly string[] {
  return joinSets(question.sets, ...question.measures.map((name) => measureSets(model, name)));
}

/** A failure that belongs to the set: the rest of the question can be answered. */
function ownFailure(error: unknown): DataModelErrorCode | null {
  if (!isAppError(error)) return null;
  const { reason, cause } = error.details;
  if (reason === "truncated_input" && cause === "too_many_groups") return "set_too_large";
  const ofSet: readonly unknown[] = [
    "unknown_name",
    "ambiguous_path",
    "many_to_many",
    "grain_not_available",
    "not_additive_over_time",
    "mixed_units",
    "formula_too_large",
    // Its own other period could not be known: the figures of the question do not need it.
    "range_not_chosen",
    "range_of_another_date",
    "date_filter_not_comparable",
    "rule_not_found",
  ];
  return ofSet.includes(reason) ? "set_not_available" : null;
}

const present = (value: unknown): boolean =>
  value !== null && value !== undefined && !(Number(value) === 0);

/** The values that have a figure in every column of `parts`. An amount can come in several currencies. */
function withFigure(
  { columns, rows }: DataModelAnswer,
  parts: readonly ("value" | "comparison")[],
): Map<string, CommonValue> {
  const found = new Map<string, CommonValue>();
  const at = parts.map((part) =>
    columns.flatMap((column, i) =>
      column.role === "measure" && (column.part ?? "value") === part ? [i] : [],
    ),
  );
  for (const row of rows) {
    const value = row[0] as CommonValue;
    // A row that reaches no value of the dimension is of none of them.
    if (value === null) continue;
    if (at.every((places) => places.some((place) => present(row[place])))) {
      found.set(JSON.stringify(value), value);
    }
  }
  return found;
}

/** Up to today, if it has not ended: what is left of it has nothing to look at. */
const elapsed = (range: DateRange, today: string): DateRange =>
  range.from <= today && today < range.to ? { from: range.from, to: today } : range;

/** The same days, or that many back from the last one if they are fewer. */
function widened(range: DateRange, atLeast: number | undefined): DateRange {
  const length = rangeLength(range);
  if (atLeast === undefined || length < 1 || length >= atLeast) return range;
  return { from: addDays(range.to, 1 - atLeast), to: range.to };
}

interface SetRead {
  readonly found: SetFound;
  readonly widened?: NonNullable<DataModelAnswerSet["widened"]>;
}

const during = (field: string, from: DayValue, to: DayValue): Filters => [
  { field, op: "between", value: [from, to] },
];

/**
 * The question of the sets: in the days and with the other period they say apart (ADR 0467) or, without
 * them, in those of the question that looks at them.
 */
function questionOfSets({ question, before, model }: Engine["prepared"]): DataModelQuestion {
  const { compare, until, setsPeriod: own } = question;
  const field = model.time?.dimension ?? "";
  const [from, to] = own?.during ?? [];
  const days = (): Filters => {
    if (from !== undefined && to !== undefined) return during(field, from, to);
    // Who is in a set is said by the days that were asked for, not by those before them.
    if (before) return during(field, before.current.from, before.current.to);
    return question.filters.filter((one) => one.field === field);
  };
  return {
    ...question,
    filters: days(),
    before: null,
    ...(own === null
      ? { compare, until }
      : { compare: own.against, until: own.against && own.until }),
    setsPeriod: null,
  };
}

/** The other period they are looked at in: once for all those of a question. */
function otherPeriod(engine: Engine, question: DataModelQuestion): Promise<ComparedPeriod | null> {
  const { prepared, formulaClock } = engine;
  if (prepared.question.setsPeriod === null) return Promise.resolve(engine.period);
  return engine.once("sets-period", () =>
    comparedPeriod({ ...prepared, question }, formulaClock.settings.today),
  );
}

async function readSet(engine: Engine, set: DataModelSet, ask: AskSet): Promise<SetRead> {
  const field = engine.prepared.model.time?.dimension ?? "";
  const question = questionOfSets(engine.prepared);
  const period = await otherPeriod(engine, question);
  const base: DataModelQuestion = {
    ...question,
    columns: {},
    measures: [set.has],
    by: [{ dimension: set.dimension }],
    sets: [],
    currency: null,
    sort: [],
    limit: null,
  };
  // No day has anything to be compared with: nobody has a figure in the other period.
  if (period !== null && period.fetch === null) return { found: { kind: "values", values: [] } };
  const asked = period?.current ?? commonRange({ ...engine.prepared, question });
  const own = asked && elapsed(asked, engine.formulaClock.settings.today);
  const current = own === null ? null : widened(own, set.atLeastDays);
  const compared = period?.fetch ? widened(period.fetch, set.atLeastDays) : null;
  const wider = current !== own || compared !== (period?.fetch ?? null);

  const questions: { question: DataModelQuestion; parts: readonly ("value" | "comparison")[] }[] =
    !wider || current === null
      ? [{ question: base, parts: period === null ? ["value"] : ["value", "comparison"] }]
      : [current, ...(compared === null ? [] : [compared])].map((range) => ({
          question: {
            ...base,
            compare: null,
            until: null,
            filters: during(field, range.from, range.to),
          },
          parts: ["value"],
        }));
  let values: Map<string, CommonValue> | null = null;
  const answers = await atOnce(
    questions.map(({ question: one, parts }) => async () => ({ parts, ...(await ask(one)) })),
  );
  for (const { parts, answer, hidden } of answers) {
    if (hidden) return { found: { kind: "restricted" } };
    // One of the periods cannot be looked at: it is not that nobody has a figure there.
    for (const notice of answer.notices) {
      if (notice.code !== "measure_not_available") continue;
      return { found: { kind: "unavailable", reason: notice.reason } };
    }
    const found = withFigure(answer, parts);
    const before: ReadonlyMap<string, CommonValue> = values ?? found;
    values = new Map([...found].filter(([key]) => before.has(key)));
  }
  const list = [...(values ?? new Map<string, CommonValue>()).values()];
  if (list.length > DATA_MODEL_QUESTION_LIST_MAX) {
    return { found: { kind: "unavailable", reason: "set_too_large" } };
  }
  return {
    found: { kind: "values", values: list },
    ...(wider && current !== null ? { widened: { current, compared } } : {}),
  };
}

/** Reads every set the question looks at, by itself or through its measures. */
export async function readSets(engine: Engine, ask: AskSet): Promise<SetsRead> {
  const { model, question } = engine.prepared;
  const reads = await atOnce(
    setsAsked(model, question).map(
      (name) => async (): Promise<{ readonly name: string; readonly read: SetRead }> => {
        const set = Object.hasOwn(model.sets ?? {}, name) ? model.sets?.[name] : undefined;
        if (set === undefined) {
          return { name, read: { found: { kind: "unavailable", reason: "set_not_available" } } };
        }
        try {
          return { name, read: await readSet(engine, set, ask) };
        } catch (error) {
          const reason = ownFailure(error);
          if (reason === null) throw error;
          return { name, read: { found: { kind: "unavailable", reason } } };
        }
      },
    ),
  );
  const found = new Map<string, SetFound>();
  const told: DataModelAnswerSet[] = [];
  for (const { name, read } of reads) {
    found.set(name, read.found);
    if (read.found.kind === "unavailable") continue;
    const values = read.found.kind === "values" ? read.found.values.length : null;
    told.push({ name, values, ...(read.widened ? { widened: read.widened } : {}) });
  }
  return { found, told };
}
