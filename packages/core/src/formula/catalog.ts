/**
 * The catalog of functions of formulas (ADR 0228, point 6). Each entry says how it is written,
 * which arguments it admits, what it delivers and how it is computed on the server. Adding a
 * function is adding an entry here, its help in the languages and its test cases.
 *
 * The meaning of a function that already shipped does not change: if another is needed, it goes
 * under another name. The parts of a date are those of the calendar; those of a fiscal year get
 * their own name (F3 31).
 */
import { AppError } from "../errors";
import type { ZoneClock } from "../zone-clock";
import {
  addPeriods,
  clockReading,
  dateOf,
  daysIntoWeek,
  FORMULA_PERIODS,
  type FormulaPeriod,
  partsOf,
  periodStart,
  periodsBetween,
} from "./dates";
import { letterCount } from "./nodes";
import {
  add,
  compareNumbers,
  divide,
  type Exact,
  exactOfFloat,
  finite,
  isExact,
  multiply,
  negate,
  round,
  toFloat,
} from "./numbers";

/** The types of a formula are those of the columns (`DATASET_COLUMN_TYPES`). */
export type FormulaType =
  | "text"
  | "integer"
  | "decimal"
  | "float"
  | "boolean"
  | "date"
  | "datetime"
  | "time"
  | "json"
  | "binary";

/**
 * What a value depends on: on nothing (`value`), on the row (`row`), on the group (`total`), or on
 * the other rows of the answer (`result`). It also says where it can be computed (ADR 0228, point
 * 3).
 */
export type FormulaLevel = "value" | "row" | "total" | "result";

/** A value while it is computed. Dates and times are their text; `null` is empty. */
export type FormulaValue = Exact | number | string | boolean | null;

/** What comes from the configuration, never from the formula. */
export interface FormulaSettings {
  /** The clock of the model's or the workspace's zone. */
  readonly zone: ZoneClock;
  /** The first day of the week: 1 Monday … 7 Sunday. */
  readonly weekStart: number;
  /** Today's date in that zone, resolved only once per question. */
  readonly today: string;
}

/** What is asked of an argument. */
export type ArgumentRule =
  /** Integer, decimal or approximate. */
  | "number"
  | "text"
  | "boolean"
  /** A date or a `datetime`, of which the day is taken. */
  | "day"
  | "datetime"
  /** Any type. */
  | "any"
  /** Any type, the same in all arguments with this rule; numbers mix. */
  | "same"
  /** The same, with a type that has a stable order in every source: text does not. */
  | "ordered"
  /** A written integer, with or without sign. */
  | "places"
  /** The name of a period, written: `"month"`. */
  | "period"
  /** A table of the model; in a dataset it is not written. */
  | "table"
  /** A column the answer is cut by. */
  | "cut";

export type FormulaFamily = "condition" | "number" | "text" | "date" | "summary" | "context";

interface BaseFunction {
  /** As it is stored. */
  readonly id: string;
  /** As it is written: a name in capitals or a sign. */
  readonly text: string;
  readonly family: FormulaFamily;
  /** The rules of the arguments, in order. If there are more arguments, `rest` keeps applying. */
  readonly args: readonly ArgumentRule[];
  readonly rest?: readonly ArgumentRule[];
  readonly minimum: number;
  readonly result: FormulaType | "same" | "sum" | "average";
}

export interface ScalarFunction extends BaseFunction {
  readonly use: "scalar";
  /**
   * An argument is asked for only if needed: `IF` does not compute the path it does not take. `type` is
   * the type of the first one, according to the check: a date with time travels as text and cannot be
   * told apart by its value.
   */
  readonly run: (
    args: readonly (() => FormulaValue)[],
    settings: FormulaSettings,
    type: FormulaType,
  ) => FormulaValue;
}
/** Summarizes many rows into one value. The source, the copy or the shape engine computes it. */
export interface SummaryFunction extends BaseFunction {
  readonly use: "summary";
}
/** Looks at more than its group. Its value is brought by whoever builds the answer. */
export interface ContextFunction extends BaseFunction {
  readonly use: "context";
}
export type FormulaFunction = ScalarFunction | SummaryFunction | ContextFunction;

// ── Calculation helpers ────────────────────────────────────────────────────────────────

/** Cap of a text built by a formula: nested `REPLACE` can grow without end. */
export const FORMULA_MAX_RESULT_TEXT = 100_000;

function wrongValue(): AppError {
  // It does not carry the value: it may be customer data.
  return new AppError("internal", "A formula value does not match its checked type");
}
/** `letters` is only counted if needed: a text never has more letters than units. */
function boundedText(units: number, letters: () => number): void {
  if (units > FORMULA_MAX_RESULT_TEXT && letters() > FORMULA_MAX_RESULT_TEXT) {
    throw new AppError("validation_failed", "A text built by the formula is too long", {
      details: { reason: "text_too_long" },
    });
  }
}

const asNumber = (value: FormulaValue): Exact | number => {
  if (typeof value === "number" || (typeof value === "object" && value !== null)) return value;
  throw wrongValue();
};
const asText = (value: FormulaValue): string => {
  if (typeof value === "string") return value;
  throw wrongValue();
};
const asBoolean = (value: FormulaValue): boolean => {
  if (typeof value === "boolean") return value;
  throw wrongValue();
};
/** The exact number. An approximate one, by its 15 figures: `0.3 / 0.1` is 3 in every function. */
const asExact = (value: FormulaValue): Exact => {
  const number = asNumber(value);
  return isExact(number) ? number : exactOfFloat(number);
};
/** A quantity, without its decimals: how many letters, how many months. A huge one is infinite. */
const asCount = (value: FormulaValue): number => {
  const { n, d } = asExact(value);
  return Number(n / d);
};
/** A number that has to be an integer: `NaN` if it has decimals. */
const asWhole = (value: FormulaValue): number => {
  const { n, d } = asExact(value);
  return n % d === 0n ? Number(n / d) : Number.NaN;
};
const whole = (value: number): Exact => ({ n: BigInt(value), d: 1n, scale: 0 });
const periodOf = (value: FormulaValue): FormulaPeriod => {
  const found = FORMULA_PERIODS.find((period) => period === value);
  if (found === undefined) throw wrongValue();
  return found;
};

/** Computes with all the arguments; if one is missing, the result is empty. */
const strict =
  (
    run: (
      args: readonly NonNullable<FormulaValue>[],
      settings: FormulaSettings,
      type: FormulaType,
    ) => FormulaValue,
  ): ScalarFunction["run"] =>
  (args, settings, type) => {
    const values: NonNullable<FormulaValue>[] = [];
    for (const arg of args) {
      const value = arg();
      if (value === null) return null;
      values.push(value);
    }
    return run(values, settings, type);
  };

type Args = readonly NonNullable<FormulaValue>[];
/** The argument `i`. The check already counted how many there are. */
const at = (args: Args, i: number): NonNullable<FormulaValue> => {
  const value = args[i];
  if (value === undefined) throw wrongValue();
  return value;
};

const arithmetic = (
  exact: (a: Exact, b: Exact) => Exact | null,
  float: (a: number, b: number) => number | null,
) =>
  strict((args) => {
    const [a, b] = [asNumber(at(args, 0)), asNumber(at(args, 1))];
    if (isExact(a) && isExact(b)) return exact(a, b);
    const [x, y] = [toFloat(a), toFloat(b)];
    return x === null || y === null ? null : float(x, y);
  });

/** Less, equal or greater, between two values of the same type. */
export function compareValues(a: NonNullable<FormulaValue>, b: NonNullable<FormulaValue>): number {
  if (typeof a === "string" && typeof b === "string") {
    if (a === b) return 0;
    // An instant and a clock time are not compared (ADR 0225, point 3.8).
    const instant = a.length > 10 && a.endsWith("Z");
    if (instant !== (b.length > 10 && b.endsWith("Z"))) {
      throw new AppError("validation_failed", "The formula compares a local time with an instant", {
        details: { reason: "date_type_mismatch" },
      });
    }
    // Without its `Z`: with it, `…00.5Z` would come before `…00Z`.
    const [x, y] = instant ? [a.slice(0, -1), b.slice(0, -1)] : [a, b];
    return x < y ? -1 : 1;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return compareNumbers(asNumber(a), asNumber(b));
}
/** Equal. Text, letter by letter: a final letter `Z` does not make it an instant. */
const sameValue = (
  a: NonNullable<FormulaValue>,
  b: NonNullable<FormulaValue>,
  type: FormulaType,
): boolean => (type === "text" ? a === b : compareValues(a, b) === 0);

const comparison = (test: (order: number) => boolean) =>
  strict((args) => test(compareValues(at(args, 0), at(args, 1))));
const equality = (wanted: boolean) =>
  strict((args, _settings, type) => sameValue(at(args, 0), at(args, 1), type) === wanted);

const rounding = (how: "down" | "up") => strict((args) => round(asExact(at(args, 0)), 0, how));
const letters = (text: string): string[] => Array.from(text);

/** Computes with the day of its first arguments; if one has no day, the result is empty. */
const onDays = (
  run: (days: readonly [string, string], args: Args, settings: FormulaSettings) => FormulaValue,
  dates: 1 | 2 = 1,
) =>
  strict((args, settings) => {
    const day = (i: number): string | null => {
      const text = asText(at(args, i));
      return text.length === 10 ? text : (clockReading(text, settings.zone)?.date ?? null);
    };
    const first = day(0);
    const second = dates === 2 ? day(1) : first;
    return first === null || second === null ? null : run([first, second], args, settings);
  });
const datePart = (part: (date: string, settings: FormulaSettings) => number) =>
  onDays(([day], _args, settings) => whole(part(day, settings)));

/**
 * `AND` and `OR`: what decides wins even if another piece of data is missing; if nothing decides
 * and one is missing, empty.
 */
const logical =
  (decides: boolean) =>
  (args: readonly (() => FormulaValue)[]): FormulaValue => {
    let missing = false;
    for (const arg of args) {
      const value = arg();
      if (value === null) missing = true;
      else if (asBoolean(value) === decides) return decides;
    }
    return missing ? null : !decides;
  };

// ── The functions ──────────────────────────────────────────────────────────────────────

const scalar = (
  id: string,
  text: string,
  family: FormulaFamily,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  run: ScalarFunction["run"],
  more: { readonly minimum?: number; readonly rest?: readonly ArgumentRule[] } = {},
): ScalarFunction => ({
  use: "scalar",
  id,
  text,
  family,
  args,
  result,
  run,
  minimum: more.minimum ?? args.length,
  ...(more.rest ? { rest: more.rest } : {}),
});
const summary = (
  text: string,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  minimum = 1,
): SummaryFunction => ({
  use: "summary",
  id: text.toLowerCase(),
  text,
  family: "summary",
  args,
  result,
  minimum,
});
const context = (
  text: string,
  args: readonly ArgumentRule[],
  result: BaseFunction["result"],
  rest?: readonly ArgumentRule[],
): ContextFunction => ({
  use: "context",
  id: text.toLowerCase(),
  text,
  family: "context",
  args,
  result,
  minimum: 1,
  ...(rest ? { rest } : {}),
});

const pick = (args: readonly (() => FormulaValue)[], i: number): FormulaValue =>
  args[i]?.() ?? null;

const FUNCTIONS: readonly FormulaFunction[] = [
  // Calculations and comparisons
  scalar(
    "add",
    "+",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(add, (a, b) => finite(a + b)),
  ),
  scalar(
    "subtract",
    "-",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(
      (a, b) => add(a, negate(b)),
      (a, b) => finite(a - b),
    ),
  ),
  scalar(
    "multiply",
    "*",
    "number",
    ["number", "number"],
    "sum",
    arithmetic(multiply, (a, b) => finite(a * b)),
  ),
  scalar(
    "divide",
    "/",
    "number",
    ["number", "number"],
    "float",
    arithmetic(divide, (a, b) => (b === 0 ? null : finite(a / b))),
  ),
  scalar(
    "negate",
    "-",
    "number",
    ["number"],
    "sum",
    strict((args) => {
      const value = asNumber(at(args, 0));
      return isExact(value) ? negate(value) : finite(-value);
    }),
  ),
  scalar("equal", "=", "condition", ["same", "same"], "boolean", equality(true)),
  scalar("not_equal", "<>", "condition", ["same", "same"], "boolean", equality(false)),
  scalar(
    "less",
    "<",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o < 0),
  ),
  scalar(
    "less_or_equal",
    "<=",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o <= 0),
  ),
  scalar(
    "greater",
    ">",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o > 0),
  ),
  scalar(
    "greater_or_equal",
    ">=",
    "condition",
    ["ordered", "ordered"],
    "boolean",
    comparison((o) => o >= 0),
  ),
  scalar(
    "concat",
    "&",
    "text",
    ["text", "text"],
    "text",
    strict((args) => {
      const [a, b] = [asText(at(args, 0)), asText(at(args, 1))];
      boundedText(a.length + b.length, () => letterCount(a) + letterCount(b));
      return a + b;
    }),
  ),

  // Condition
  scalar(
    "if",
    "IF",
    "condition",
    ["boolean", "same", "same"],
    "same",
    (args) => pick(args, pick(args, 0) === true ? 1 : 2),
    { minimum: 2 },
  ),
  scalar(
    "case",
    "CASE",
    "condition",
    ["boolean", "same"],
    "same",
    (args) => {
      // Pairs of condition and value; a single one at the end is what applies if none holds.
      const pairs = Math.floor(args.length / 2);
      for (let i = 0; i < pairs; i += 1)
        if (pick(args, 2 * i) === true) return pick(args, 2 * i + 1);
      return args.length % 2 === 1 ? pick(args, args.length - 1) : null;
    },
    { rest: ["boolean", "same"] },
  ),
  scalar(
    "ifempty",
    "IFEMPTY",
    "condition",
    ["same", "same"],
    "same",
    (args) => pick(args, 0) ?? pick(args, 1),
  ),
  scalar("isempty", "ISEMPTY", "condition", ["any"], "boolean", (args) => pick(args, 0) === null),
  scalar(
    "in",
    "IN",
    "condition",
    ["same", "same"],
    "boolean",
    (args, _settings, type) => {
      const value = pick(args, 0);
      if (value === null) return null;
      let missing = false;
      for (let i = 1; i < args.length; i += 1) {
        const other = pick(args, i);
        if (other === null) missing = true;
        else if (sameValue(value, other, type)) return true;
      }
      return missing ? null : false;
    },
    { rest: ["same"] },
  ),
  scalar("and", "AND", "condition", ["boolean", "boolean"], "boolean", logical(false), {
    rest: ["boolean"],
  }),
  scalar("or", "OR", "condition", ["boolean", "boolean"], "boolean", logical(true), {
    rest: ["boolean"],
  }),
  scalar(
    "not",
    "NOT",
    "condition",
    ["boolean"],
    "boolean",
    strict((args) => !asBoolean(at(args, 0))),
  ),

  // Number
  scalar(
    "abs",
    "ABS",
    "number",
    ["number"],
    "sum",
    strict((args) => {
      const value = asNumber(at(args, 0));
      return isExact(value) ? (value.n < 0n ? negate(value) : value) : Math.abs(value);
    }),
  ),
  scalar(
    "round",
    "ROUND",
    "number",
    ["number", "places"],
    "decimal",
    strict((args) => round(asExact(at(args, 0)), asCount(at(args, 1)))),
  ),
  scalar("floor", "FLOOR", "number", ["number"], "decimal", rounding("down")),
  scalar("ceiling", "CEILING", "number", ["number"], "decimal", rounding("up")),

  // Text. It is counted by characters, not by JavaScript units or bytes.
  scalar(
    "len",
    "LEN",
    "text",
    ["text"],
    "integer",
    strict((args) => whole(letterCount(asText(at(args, 0))))),
  ),
  scalar(
    "left",
    "LEFT",
    "text",
    ["text", "number"],
    "text",
    strict((args) =>
      letters(asText(at(args, 0)))
        .slice(0, Math.max(0, asCount(at(args, 1))))
        .join(""),
    ),
  ),
  scalar(
    "right",
    "RIGHT",
    "text",
    ["text", "number"],
    "text",
    strict((args) => {
      const all = letters(asText(at(args, 0)));
      return all.slice(Math.max(0, all.length - Math.max(0, asCount(at(args, 1))))).join("");
    }),
  ),
  scalar(
    "mid",
    "MID",
    "text",
    ["text", "number", "number"],
    "text",
    strict((args) => {
      // The first letter is 1. A start before it counts as 1.
      const start = Math.max(1, asCount(at(args, 1))) - 1;
      const count = Math.max(0, asCount(at(args, 2)));
      return letters(asText(at(args, 0)))
        .slice(start, start + count)
        .join("");
    }),
  ),
  scalar(
    "trim",
    "TRIM",
    "text",
    ["text"],
    "text",
    // Only the common space, at the edges: it is what every source does.
    strict((args) => {
      const text = asText(at(args, 0));
      let [from, to] = [0, text.length];
      while (from < to && text[from] === " ") from += 1;
      while (to > from && text[to - 1] === " ") to -= 1;
      return text.slice(from, to);
    }),
  ),
  scalar(
    "upper",
    "UPPER",
    "text",
    ["text"],
    "text",
    strict((args) => asText(at(args, 0)).toUpperCase()),
  ),
  scalar(
    "lower",
    "LOWER",
    "text",
    ["text"],
    "text",
    strict((args) => asText(at(args, 0)).toLowerCase()),
  ),
  scalar(
    "contains",
    "CONTAINS",
    "text",
    ["text", "text"],
    "boolean",
    strict((args) => asText(at(args, 0)).includes(asText(at(args, 1)))),
  ),
  scalar(
    "startswith",
    "STARTSWITH",
    "text",
    ["text", "text"],
    "boolean",
    strict((args) => asText(at(args, 0)).startsWith(asText(at(args, 1)))),
  ),
  scalar(
    "replace",
    "REPLACE",
    "text",
    ["text", "text", "text"],
    "text",
    strict((args) => {
      const [text, from, to] = [asText(at(args, 0)), asText(at(args, 1)), asText(at(args, 2))];
      // Searching for an empty text changes nothing.
      if (from === "") return text;
      const pieces = text.split(from);
      const cuts = pieces.length - 1;
      boundedText(
        text.length + cuts * (to.length - from.length),
        () => letterCount(text) + cuts * (letterCount(to) - letterCount(from)),
      );
      return pieces.join(to);
    }),
  ),

  // Date. Of an instant, its day in the configured zone is taken.
  scalar(
    "year",
    "YEAR",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).year),
  ),
  scalar(
    "quarter",
    "QUARTER",
    "date",
    ["day"],
    "integer",
    datePart((d) => Math.ceil(partsOf(d).month / 3)),
  ),
  scalar(
    "month",
    "MONTH",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).month),
  ),
  scalar(
    "day",
    "DAY",
    "date",
    ["day"],
    "integer",
    datePart((d) => partsOf(d).day),
  ),
  scalar(
    "weekday",
    "WEEKDAY",
    "date",
    ["day"],
    "integer",
    // 1 is the first day of the configured week.
    datePart((d, settings) => daysIntoWeek(d, settings.weekStart) + 1),
  ),
  scalar(
    "hour",
    "HOUR",
    "date",
    ["datetime"],
    "integer",
    strict((args, settings) => {
      const clock = clockReading(asText(at(args, 0)), settings.zone);
      return clock && whole(clock.hour);
    }),
  ),
  scalar(
    "date",
    "DATE",
    "date",
    ["number", "number", "number"],
    "date",
    strict((args) => dateOf(asWhole(at(args, 0)), asWhole(at(args, 1)), asWhole(at(args, 2)))),
  ),
  scalar(
    "periodstart",
    "PERIODSTART",
    "date",
    ["day", "period"],
    "date",
    onDays(([day], args, settings) => periodStart(day, periodOf(at(args, 1)), settings.weekStart)),
  ),
  scalar(
    "dateadd",
    "DATEADD",
    "date",
    ["day", "number", "period"],
    "date",
    onDays(([day], args) => addPeriods(day, asCount(at(args, 1)), periodOf(at(args, 2)))),
  ),
  scalar(
    "datediff",
    "DATEDIFF",
    "date",
    ["day", "day", "period"],
    "integer",
    onDays(
      ([from, to], args, settings) =>
        whole(periodsBetween(from, to, periodOf(at(args, 2)), settings.weekStart)),
      2,
    ),
  ),
  scalar("today", "TODAY", "date", [], "date", (_args, settings) => settings.today),

  // Summaries. All of them admit a condition at the end.
  summary("SUM", ["number", "boolean"], "sum"),
  summary("AVERAGE", ["number", "boolean"], "average"),
  summary("COUNT", ["any", "boolean"], "integer"),
  summary("COUNTUNIQUE", ["same", "boolean"], "integer"),
  summary("COUNTROWS", ["table", "boolean"], "integer", 0),
  summary("MIN", ["ordered", "boolean"], "same"),
  summary("MAX", ["ordered", "boolean"], "same"),

  // Context
  context("TOTAL", ["any"], "same", ["cut"]),
  context("RUNNING", ["number"], "same"),
  context("COMPARED", ["any"], "same"),
  context("CHANGE", ["number"], "float"),
];

/** Whether it is written with a sign and not with its name. */
export const isSignFunction = (fn: FormulaFunction): boolean => !/^[A-Z]/.test(fn.text);
/**
 * Whether the argument `i` is a cut: it names a column of the answer, it does not ask for its
 * value.
 */
export const isCut = (fn: FormulaFunction, i: number): boolean =>
  i >= fn.args.length && fn.rest?.[0] === "cut";

/** The functions by the form in which they are stored. A `Map`: `constructor` is not a function. */
export const FORMULA_FUNCTIONS: ReadonlyMap<string, FormulaFunction> = new Map(
  FUNCTIONS.map((fn) => [fn.id, fn]),
);
/** Those written with their name, by that name. */
export const FORMULA_NAMES: ReadonlyMap<string, FormulaFunction> = new Map(
  FUNCTIONS.filter((fn) => !isSignFunction(fn)).map((fn) => [fn.text, fn]),
);

/** The two-sided operators, by their sign, and how strongly they bind. */
export const FORMULA_OPERATORS: ReadonlyMap<
  string,
  { readonly fn: string; readonly power: number }
> = new Map([
  ["=", { fn: "equal", power: 1 }],
  ["<>", { fn: "not_equal", power: 1 }],
  ["<", { fn: "less", power: 1 }],
  ["<=", { fn: "less_or_equal", power: 1 }],
  [">", { fn: "greater", power: 1 }],
  [">=", { fn: "greater_or_equal", power: 1 }],
  ["&", { fn: "concat", power: 2 }],
  ["+", { fn: "add", power: 3 }],
  ["-", { fn: "subtract", power: 3 }],
  ["*", { fn: "multiply", power: 4 }],
  ["/", { fn: "divide", power: 4 }],
]);
