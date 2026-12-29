/**
 * A formula written for the source (ADR 0228, points 3 and 9): the calculations per row and the
 * summaries. What goes between totals is always calculated by the server.
 *
 * It lives here, and not in the query engine, because the conformance of each connector runs it
 * against the server's calculation. With its own entry point (`@mixto/connectors/formula`): whoever
 * does not use formulas, like each thread that builds a chart, does not load its catalog.
 *
 * What goes into the text: the connector templates, the column names written by the caller, and
 * integers built here. Every value of the formula travels as a parameter.
 */
import { AppError } from "@mixto/core";
import {
  compileFormula,
  FORMULA_FUNCTIONS,
  FORMULA_MAX_EXPANDED_NODES,
  FORMULA_MAX_RESULT_TEXT,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
  writeValue,
} from "@mixto/core/formula";
import { comparedSql } from "./column-sql";
import type { ParamType } from "./connector";
import {
  FORMULA_OPERATIONS,
  type FormulaOperation,
  type FormulaValueType,
  type SqlDialect,
} from "./manifest";
import type { CommonValue } from "./values";

/** A value that travels as a parameter. The same object is the same parameter. */
export interface FormulaParameter {
  readonly type: ParamType;
  readonly value: CommonValue;
}
/** A piece of query: the text and its values, in the order they appear. */
export type SqlFragment = readonly (string | FormulaParameter)[];

/** What a `datetime` column says of itself: whether it brings instants or clock times. */
export type FormulaDatetime = "instant" | "clock";

/**
 * A column, already read as the connector would deliver it: a name, not a calculation. It goes with
 * that of its table (`f."precio"`), which cannot be `q1`, `q2`…: that way nothing built here covers
 * it.
 */
export interface FormulaColumnSql {
  readonly sql: string;
  /** Only of a `datetime`. Without knowing it, the formula cannot be calculated at the source. */
  readonly datetime?: FormulaDatetime | undefined;
}

export interface FormulaSqlOptions {
  readonly dialect: SqlDialect;
  /** What `checkFormula` delivered over this same formula. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly column: (node: FormulaColumnNode) => FormulaColumnSql;
  /** The value of a page variable, as `readValue` delivers it. */
  readonly variable?: (name: string) => FormulaValue;
  readonly settings: FormulaSettings;
  /** The name of the zone of `settings.zone`: the source calculates it on its own. */
  readonly timezone: string;
}

/**
 * What the source cannot calculate: an operation it does not declare, a date it does not know how
 * to read, a written number that does not fit in it, or a formula that written out ends up too
 * large.
 */
export type FormulaNotInSource = FormulaOperation | "datetime" | "zone" | "digits" | "size";

/**
 * How many parts are written, at most. An expanded formula does not go beyond 2,000 nodes; the warning
 * about its empties names the same part in several places and, with conditions inside conditions,
 * written whole it would grow without end. The server calculates it only once per row.
 */
const MOST_PARTS = 5 * FORMULA_MAX_EXPANDED_NODES;

export function formulaNotInSource(what: FormulaNotInSource): AppError {
  return new AppError("validation_failed", "The source cannot calculate this formula", {
    details: { reason: "formula_not_in_source", operation: what },
  });
}

/** The text with its placeholders. `write` receives each value in the order it goes in the text. */
export function writeFragment(
  fragment: SqlFragment,
  write: (parameter: FormulaParameter) => string,
): string {
  return fragment.map((piece) => (typeof piece === "string" ? piece : write(piece))).join("");
}

// ── The pieces ─────────────────────────────────────────────────────────────────────────

interface Sql {
  readonly pieces: SqlFragment;
  /** A name, a value or an integer: it can be repeated without the query growing. */
  readonly short: boolean;
  /** How many `SELECT` there are one inside another. Only templates bring them. */
  readonly nested: number;
  /**
   * Of a condition written as a number equal to 1, the number: that way it does not have to be written
   * twice.
   */
  readonly decided?: Sql;
  /** Of a condition written from its value, the value. */
  readonly value?: Sql;
}
const word = (text: string): Sql => ({ pieces: [text], short: true, nested: 0 });
const sql = (...parts: readonly (string | Sql)[]): Sql => ({
  pieces: parts.flatMap((part) => (typeof part === "string" ? [part] : part.pieces)),
  short: false,
  nested: Math.max(0, ...parts.map((part) => (typeof part === "string" ? 0 : part.nested))),
});
const list = (parts: readonly Sql[], separator: string): Sql =>
  sql(...parts.flatMap((part, i) => (i === 0 ? [part] : [separator, part])));

const isNumber = (type: FormulaType) =>
  type === "integer" || type === "decimal" || type === "float";
/**
 * What is written as a condition. Anything else that is logical (`IF`, `IFEMPTY`) comes from its
 * branches.
 */
const CONDITIONS: ReadonlySet<string> = new Set([
  ...["equal", "not_equal", "less", "less_or_equal", "greater", "greater_or_equal"],
  ...["in", "and", "or", "not", "isempty", "contains", "startswith"],
]);
const SIGNS: Readonly<Record<string, string>> = {
  add: "+",
  subtract: "-",
  multiply: "*",
  equal: "=",
  not_equal: "<>",
  less: "<",
  less_or_equal: "<=",
  greater: ">",
  greater_or_equal: ">=",
};

/**
 * Of which type is what arrives in each slot: the source may have to say it in order to name it (`once`).
 */
const SLOT_TYPES: Readonly<Record<FormulaOperation, readonly FormulaValueType[]>> = {
  exact: ["decimal"],
  float: ["decimal"],
  fifteen: ["float"],
  text: ["text"],
  divide: ["float", "float"],
  // Its own are not named: it is the one that names.
  once: [],
  barrier: [],
  fits: ["decimal"],
  multiply: ["decimal", "decimal"],
  short_float: ["float"],
  condition: ["boolean"],
  // A condition cannot be named: its text is repeated (`flag`).
  flag: [],
  round: ["decimal", "integer"],
  floor: ["decimal"],
  ceiling: ["decimal"],
  truncate: ["decimal"],
  whole: ["decimal"],
  concat: ["text", "text"],
  trim: ["text"],
  length: ["text"],
  left: ["text", "integer"],
  right: ["text", "integer"],
  mid: ["text", "integer", "integer"],
  upper: ["text"],
  lower: ["text"],
  contains: ["text", "text"],
  starts_with: ["text", "text"],
  replace: ["text", "text", "text"],
  too_long: ["decimal"],
  instant_clock: ["datetime", "text"],
  clock_date: ["datetime"],
  clock_hour: ["datetime"],
  year: ["date"],
  quarter: ["date"],
  month: ["date"],
  day: ["date"],
  weekday: ["date", "integer"],
  make_date: ["decimal", "decimal", "decimal"],
  week_start: ["date", "integer"],
  month_start: ["date"],
  quarter_start: ["date"],
  year_start: ["date"],
  add_days: ["date", "integer"],
  add_months: ["date", "integer"],
  diff_days: ["date", "date"],
  diff_weeks: ["date", "date", "integer"],
  diff_months: ["date", "date"],
  diff_quarters: ["date", "date"],
  diff_years: ["date", "date"],
};

/** A part that can be written more than once, and what it is of. */
interface Part {
  readonly arg: Sql;
  readonly type: FormulaValueType;
  readonly repeats: boolean;
}

/** Inside how many `SELECT` each slot of a template ends up, and how many it writes itself. */
function selectsIn(template: string): { readonly own: number; readonly slots: readonly number[] } {
  const slots: number[] = [];
  // For each open parenthesis, whether a `SELECT` started inside.
  const open: boolean[] = [];
  let own = 0;
  for (const [piece, slot] of template.matchAll(/'[^']*'|\{(\d)\}|[()]|\bSELECT\b/gi)) {
    if (piece === "(") open.push(false);
    else if (piece === ")") open.pop();
    else if (slot !== undefined) {
      const depth = open.filter(Boolean).length;
      slots[Number(slot)] = Math.max(slots[Number(slot)] ?? 0, depth);
    } else if (!piece.startsWith("'") && open.length > 0) {
      open[open.length - 1] = true;
      own = Math.max(own, open.filter(Boolean).length);
    }
  }
  return { own, slots };
}

/** The most a text can measure in a source: counting more letters than that makes no difference. */
const MOST_LETTERS = 1_000_000_000;
/** More than the days and months there are between years 0001 and 9999. */
const MOST_DAYS = 4_000_000;
const MOST_MONTHS = 120_000;

class Emitter {
  private aliases = 0;
  private parts = 0;
  private readonly selects = new Map<string, ReturnType<typeof selectsIn>>();
  constructor(private readonly options: FormulaSqlOptions) {}

  // ── Templates ──

  apply(operation: FormulaOperation, ...args: readonly Sql[]): Sql {
    const template = this.options.dialect.formulas?.[operation];
    if (template === undefined) throw formulaNotInSource(operation);
    if (args.length !== FORMULA_OPERATIONS[operation]) {
      throw new AppError("internal", "A formula operation has the wrong number of slots");
    }
    return this.fill(template, args, SLOT_TYPES[operation]);
  }

  private fill(template: string, args: readonly Sql[], types: readonly FormulaValueType[]): Sql {
    const parts = template.split(/\{(\d)\}/);
    const times = (i: number) => parts.filter((part, at) => at % 2 === 1 && Number(part) === i);
    return this.once(
      args.map((arg, i) => {
        const type = types[i];
        return { arg, type: type ?? "text", repeats: type !== undefined && times(i).length > 1 };
      }),
      (ready) => ({
        ...sql(...parts.map((part, at) => (at % 2 === 0 ? part : (ready[Number(part)] ?? part)))),
        nested: this.nestedIn(template, ready),
      }),
    );
  }

  /**
   * How many `SELECT` end up one inside another on filling the template. If on their own they already pass
   * what the source admits, it is not written. Those of the query that goes around are counted by whoever
   * builds it, with the whole text.
   */
  private nestedIn(template: string, args: readonly Sql[]): number {
    let found = this.selects.get(template);
    if (found === undefined) {
      found = selectsIn(template);
      this.selects.set(template, found);
    }
    const { own, slots } = found;
    const nested = Math.max(own, ...args.map((arg, i) => (slots[i] ?? 0) + arg.nested));
    const { nestedSelects } = this.options.dialect;
    if (nestedSelects !== undefined && nested > nestedSelects) {
      throw formulaNotInSource("size");
    }
    return nested;
  }

  /** What is written more than once and is not short is calculated once and named. */
  private once(args: readonly Part[], body: (ready: readonly Sql[]) => Sql): Sql {
    const { formulas, valueTypes } = this.options.dialect;
    if (formulas === undefined) throw formulaNotInSource("once");
    const named: { readonly value: Sql; readonly alias: string; readonly type: string }[] = [];
    const ready = args.map(({ arg, type, repeats }) => {
      if (arg.short || !repeats) return arg;
      this.aliases += 1;
      const alias = `q${this.aliases}`;
      // If the type has to be said, the value is already of that type: a single precision column would
      // be stored with the digits it is shown with, and not with the number it is.
      const value = type === "float" && valueTypes !== undefined ? this.apply("float", arg) : arg;
      named.push({ value, alias, type: valueTypes?.[type] ?? "" });
      return word(`${alias}.v`);
    });
    return named.reduceRight(
      (inside, { value, alias, type }) =>
        this.fill(formulas.once, [value, inside, word(alias), word(type)], SLOT_TYPES.once),
      body(ready),
    );
  }

  // ── Nodes ──

  private typeOf(node: FormulaNode): FormulaType {
    const kind = this.options.kinds.get(node);
    if (!kind) throw new AppError("internal", "The formula was not checked before writing it");
    return kind.type;
  }

  /** What does not depend on the row is calculated by the server: it is one more value. */
  private constant(node: FormulaNode): FormulaValue | undefined {
    const { kinds, settings, variable } = this.options;
    if (kinds.get(node)?.level !== "value") return undefined;
    return compileFormula<null>(node, {
      kinds,
      settings,
      division: "float",
      leaf: (leaf) => {
        if (leaf.kind !== "variable") return null;
        const value = variable?.(leaf.name) ?? null;
        return () => value;
      },
    })(null);
  }

  /** Is a condition not a value in this source? Then each one is written where it can go. */
  private get flags(): boolean {
    return this.options.dialect.formulas?.flag !== undefined;
  }

  /**
   * A value. `summed`: it is part of a longer exact sum, which looks at the end at whether it fits.
   */
  emit(node: FormulaNode, summed = false): Sql {
    const written = this.write(node, summed);
    if (!this.flags || !this.isCondition(node)) return written;
    const { decided, value } = written;
    if (value !== undefined) return value;
    const flag =
      decided === undefined
        ? this.apply("flag", written)
        : this.once([{ arg: decided, type: "decimal", repeats: true }], ([value = decided]) =>
            this.apply("flag", sql("(", value, " = 1)")),
          );
    // Its text goes twice: a condition inside a value inside another condition would grow without end.
    if (flag.pieces.length > MOST_PARTS) throw formulaNotInSource("size");
    return flag;
  }

  /** A condition: what goes in a `WHEN`, an `AND` or a `NOT`. */
  private test(node: FormulaNode): Sql {
    const written = this.write(node);
    if (!this.flags || this.isCondition(node)) return written;
    return this.apply("condition", written);
  }

  /**
   * A condition the source writes. Naming its parts asks for a `SELECT`, and if a condition is not a value it
   * cannot come out of there: its value comes out, and the condition is built outside.
   */
  private question(operation: "contains" | "starts_with", ...args: readonly Sql[]): Sql {
    if (!this.flags || args.every(({ short }) => short)) return this.apply(operation, ...args);
    const value = this.once(
      args.map((arg) => ({ arg, type: "text", repeats: true })),
      (ready) => this.apply("flag", this.apply(operation, ...ready)),
    );
    return { ...this.apply("condition", value), value };
  }

  /** Whether `write` gives a condition and not a value. */
  private isCondition(node: FormulaNode): boolean {
    return (
      node.kind === "call" &&
      CONDITIONS.has(node.fn) &&
      this.options.kinds.get(node)?.level !== "value"
    );
  }

  private write(node: FormulaNode, summed = false): Sql {
    this.parts += 1;
    if (this.parts > MOST_PARTS) throw formulaNotInSource("size");
    const type = this.typeOf(node);
    const constant = this.constant(node);
    if (constant !== undefined) return this.value(writeValue(constant, type), type);
    switch (node.kind) {
      case "column": {
        const column = word(this.options.column(node).sql);
        if (type === "integer") return this.apply("exact", column);
        if (type === "decimal") return this.fits(column);
        const converts =
          type === "boolean" &&
          !this.flags &&
          this.options.dialect.formulas?.condition !== undefined;
        return converts ? this.apply("condition", column) : column;
      }
      case "call":
        return this.call(node, type, summed);
      default:
        throw new AppError("internal", "A part of the formula has no value in the source");
    }
  }

  private value(value: CommonValue, type: FormulaType): Sql {
    if (type === "json" || type === "binary") throw new AppError("internal", "Not a formula value");
    if (type === "boolean" && !this.flags) {
      return word(value === null ? "(1 = NULL)" : value ? "TRUE" : "FALSE");
    }
    // An integer travels as a decimal: if not, one that does not fit in the source's integer would
    // fail.
    const parameter: FormulaParameter =
      type === "integer"
        ? { type: "decimal", value: value === null ? null : String(value) }
        : { type, value };
    const marked: Sql = { pieces: [parameter], short: true, nested: 0 };
    if (type === "text") return { ...this.apply("text", marked), short: true };
    if (isNumber(type) && type !== "float") this.sourceHolds(String(value));
    return marked;
  }

  // ── The limits of the source (`exactNumbers`) ──

  /** A written number that does not fit is not sent: the source would cut it. */
  private sourceHolds(written: string): void {
    const { exactNumbers } = this.options.dialect;
    if (exactNumbers === undefined) return;
    const [whole = "", decimals = ""] = written.replace("-", "").split(".");
    if (whole.length > exactNumbers.whole || decimals.length > exactNumbers.decimals) {
      throw formulaNotInSource("digits");
    }
  }
  /** An exact number just read or calculated: if it does not fit, the query fails. */
  private fits(value: Sql): Sql {
    return this.options.dialect.formulas?.fits === undefined ? value : this.apply("fits", value);
  }
  private multiply(a: Sql, b: Sql, float: boolean): Sql {
    if (float) return sql("(", a, " * ", b, ")");
    const written = this.options.dialect.formulas?.multiply !== undefined;
    return this.fits(written ? this.apply("multiply", a, b) : sql("(", a, " * ", b, ")"));
  }

  /** A number, approximate if `float` asks for it; if not, as it is. */
  private number(node: FormulaNode, float: boolean): Sql {
    const value = this.emit(node);
    return float && this.typeOf(node) !== "float" ? this.apply("float", value) : value;
  }
  /** An exact number: of an approximate one, its 15 digits. */
  private exact(node: FormulaNode): Sql {
    const value = this.emit(node);
    return this.typeOf(node) === "float" ? this.apply("fifteen", value) : value;
  }
  /** For comparing. */
  private comparable(node: FormulaNode): Sql {
    if (isNumber(this.typeOf(node))) return this.exact(node);
    return this.compared(this.typeOf(node), this.emit(node));
  }
  /** A text, as the source compares it letter by letter (`distinctText`). */
  private compared(type: FormulaType, value: Sql): Sql {
    const written = comparedSql(this.options.dialect, type, "{0}");
    return written === "{0}" ? value : this.fill(written, [value], []);
  }
  /** Is there an approximate, and the source cannot always write its 15 exact digits? */
  private comparesShort(nodes: readonly FormulaNode[]): boolean {
    const declared = this.options.dialect.formulas?.short_float !== undefined;
    return declared && nodes.some((node) => this.typeOf(node) === "float");
  }
  private isAnyOf([first, ...others]: readonly FormulaNode[]): Sql {
    const equals = others.flatMap((other) => (first ? [this.compare(first, "=", other)] : []));
    return sql("(", list(equals, " OR "), ")");
  }
  private compare(left: FormulaNode, sign: string, right: FormulaNode): Sql {
    const floats = [left, right].filter((node) => this.typeOf(node) === "float").length;
    if (!this.comparesShort([left, right])) {
      return sql("(", this.comparable(left), ` ${sign} `, this.comparable(right), ")");
    }
    const short = (node: FormulaNode, value: Sql) =>
      this.apply(this.typeOf(node) === "float" ? "short_float" : "float", value);
    // Two approximates of 15 digits are equal only if their digits are.
    if (floats === 2) {
      return sql(
        ...["(", short(left, this.emit(left)), ` ${sign} `, short(right, this.emit(right)), ")"],
      );
    }
    // Against an exact one too, except if as approximates they are the same: there their digits
    // decide.
    const decided = this.once(
      [left, right].map((node) => ({
        arg: this.emit(node),
        type: this.typeOf(node) === "float" ? "float" : "decimal",
        repeats: true,
      })),
      ([a = word("NULL"), b = word("NULL")]) =>
        this.once(
          [short(left, a), short(right, b)].map((arg) => ({ arg, type: "float", repeats: true })),
          ([shortA = a, shortB = b]) => {
            const digits = (node: FormulaNode, value: Sql) =>
              this.typeOf(node) === "float" ? this.apply("fifteen", value) : value;
            const exact = [digits(left, a), ` ${sign} `, digits(right, b)];
            if (this.flags) {
              // A `CASE` cannot give a condition: it gives a number, and empty if one of the two is
              // missing.
              return sql(
                ...["CASE WHEN ", shortA, " = ", shortB, " THEN CASE WHEN ", ...exact],
                ...[" THEN 1 ELSE 0 END WHEN ", shortA, ` ${sign} `, shortB, " THEN 1 WHEN "],
                ...[shortA, " <> ", shortB, " THEN 0 END"],
              );
            }
            return sql(
              ...["CASE WHEN ", shortA, " = ", shortB, " THEN ", ...exact],
              ...[" ELSE ", shortA, ` ${sign} `, shortB, " END"],
            );
          },
        ),
    );
    return this.flags ? { ...sql("(", decided, " = 1)"), decided } : decided;
  }

  /** A quantity without decimals, between those two caps: beyond, the result is the same. */
  private count(node: FormulaNode, minimum: number, maximum: number, times = 1): Sql {
    const constant = this.constant(node);
    if (constant !== undefined && constant !== null) {
      const whole = Number(writeValue(constant, "decimal"));
      const cut = Math.trunc(whole) * times;
      const kept = Math.min(maximum, Math.max(minimum, cut)) + 0;
      return word(kept < 0 ? `(${kept})` : String(kept));
    }
    const exact = this.apply("truncate", this.exact(node));
    const all = times === 1 ? exact : sql("(", exact, ` * ${times})`);
    return this.once([{ arg: all, type: "decimal", repeats: true }], ([value = all]) =>
      this.apply(
        "whole",
        sql(
          ...["CASE WHEN ", value, ` < ${minimum} THEN ${minimum} WHEN `, value],
          ...[` > ${maximum} THEN ${maximum} ELSE `, value, " END"],
        ),
      ),
    );
  }

  // ── Dates ──

  /**
   * Whether a `datetime` is an instant or a clock time; `null`, if it is always empty. One that mixes
   * the two is not written.
   */
  private datetime(node: FormulaNode): FormulaDatetime | null {
    const constant = this.constant(node);
    if (constant === null) return null;
    if (typeof constant === "string") return constant.endsWith("Z") ? "instant" : "clock";
    if (node.kind === "column") {
      const { datetime } = this.options.column(node);
      if (datetime === undefined) throw formulaNotInSource("datetime");
      return datetime;
    }
    if (node.kind !== "call") throw formulaNotInSource("datetime");
    const kinds = node.args
      .filter((arg) => this.typeOf(arg) === "datetime")
      .flatMap((arg) => this.datetime(arg) ?? []);
    const [first = null] = kinds;
    if (kinds.some((kind) => kind !== first)) throw formulaNotInSource("datetime");
    return first;
  }

  /** The clock time of a `datetime`: that of an instant, in the configuration's zone. */
  private clock(node: FormulaNode): Sql {
    const value = this.emit(node);
    if (this.datetime(node) !== "instant") return value;
    const { timezone } = this.options;
    // An offset (`+05:30`) is not a name, and there are sources that read it backwards.
    if (/^[+-]/.test(timezone)) throw formulaNotInSource("zone");
    return this.apply("instant_clock", value, this.value(timezone, "text"));
  }
  private day(node: FormulaNode): Sql {
    return this.typeOf(node) === "date"
      ? this.emit(node)
      : this.apply("clock_date", this.clock(node));
  }
  /** By how many days Monday is shifted to reach the first of the configured week. */
  private get weekShift(): Sql {
    return word(String((8 - this.options.settings.weekStart) % 7));
  }
  private period(node: FormulaNode | undefined): string {
    if (node?.kind !== "value" || typeof node.value !== "string") {
      throw new AppError("internal", "A period of the formula was not checked");
    }
    return node.value;
  }

  // ── Text ──

  /**
   * `text` if it does not pass the cap; if it does, the query fails. The length is looked at before
   * building it.
   */
  private bounded(letters: Sql, text: Sql): Sql {
    return sql(
      ...["CASE WHEN ", letters, ` > ${FORMULA_MAX_RESULT_TEXT} THEN `],
      ...[this.apply("too_long", sql("(", letters, ")")), " ELSE ", text, " END"],
    );
  }
  private concat(node: FormulaNode): Sql {
    const parts: Sql[] = [];
    const collect = (part: FormulaNode): void => {
      const joins = part.kind === "call" && part.fn === "concat";
      if (joins && this.options.kinds.get(part)?.level !== "value") part.args.forEach(collect);
      else parts.push(this.emit(part));
    };
    collect(node);
    return this.once(
      parts.map((arg) => ({ arg, type: "text", repeats: true })),
      (ready) => {
        const [first = word("NULL"), ...rest] = ready;
        return this.bounded(
          list(
            ready.map((part) => this.apply("length", part)),
            " + ",
          ),
          rest.reduce((joined, part) => this.apply("concat", joined, part), first),
        );
      },
    );
  }
  private replace(args: readonly FormulaNode[]): Sql {
    return this.once(
      args.map((arg) => ({ arg: this.emit(arg), type: "text", repeats: true })),
      ([text = word("NULL"), from = word("NULL"), to = word("NULL")]) => {
        const length = (value: Sql) => this.apply("length", value);
        const without = this.apply("replace", text, from, this.value("", "text"));
        // How many times `from` is there, by the letters missing on taking it out.
        const times = sql("(", length(text), " - ", length(without), ") / ", length(from));
        const total = sql(
          ...[length(text), " + ", times, " * (", length(to), " - ", length(from), ")"],
        );
        const replaced = this.bounded(total, this.apply("replace", text, from, to));
        return sql(
          // Looking for a text without letters changes nothing, but it stays empty if `to` is
          // empty.
          ...["CASE WHEN ", length(from), " = 0 AND ", to, " IS NOT NULL THEN ", text],
          ...[" WHEN ", length(from), " > 0 THEN ", replaced, " END"],
        );
      },
    );
  }

  // ── Functions ──

  private call(node: FormulaCallNode, type: FormulaType, summed: boolean): Sql {
    const { args } = node;
    const arg = (i: number): FormulaNode => {
      const found = args[i];
      if (!found) throw new AppError("internal", "The formula was not checked before writing it");
      return found;
    };
    const exact = (value: Sql): Sql => this.apply("exact", value);
    const branch = (value: FormulaNode): Sql =>
      isNumber(type) ? this.number(value, type === "float") : this.emit(value);
    if (type === "datetime") this.datetime(node);
    const sign = SIGNS[node.fn];

    switch (node.fn) {
      case "add":
      case "subtract": {
        if (type === "float") return sql("(", branch(arg(0)), ` ${sign} `, branch(arg(1)), ")");
        // Each part fits, so a long sum goes over by very little: it is looked at once, at the end.
        const total = sql("(", this.emit(arg(0), true), ` ${sign} `, this.emit(arg(1), true), ")");
        return summed ? total : this.fits(total);
      }
      case "multiply":
        return this.multiply(branch(arg(0)), branch(arg(1)), type === "float");
      case "divide":
        return this.apply("divide", this.number(arg(0), true), this.number(arg(1), true));
      case "negate":
        return sql("(- ", summed ? this.emit(arg(0), true) : branch(arg(0)), ")");
      case "abs":
        return sql("ABS(", branch(arg(0)), ")");
      case "equal":
      case "not_equal":
      case "less":
      case "less_or_equal":
      case "greater":
      case "greater_or_equal":
        this.sameDatetimes(args);
        return this.compare(arg(0), sign ?? "=", arg(1));
      case "in":
        this.sameDatetimes(args);
        if (this.comparesShort(args)) return this.isAnyOf(args);
        return sql(
          ...["(", this.comparable(arg(0)), " IN ("],
          ...[
            list(
              args.slice(1).map((one) => this.comparable(one)),
              ", ",
            ),
            "))",
          ],
        );
      case "and":
      case "or":
        return sql(
          "(",
          list(
            args.map((one) => this.test(one)),
            ` ${node.fn.toUpperCase()} `,
          ),
          ")",
        );
      case "not":
        return sql("(NOT ", this.test(arg(0)), ")");
      case "if":
      case "case":
        return this.choose(args, branch);
      case "ifempty":
        return sql("COALESCE(", branch(arg(0)), ", ", branch(arg(1)), ")");
      case "isempty":
        return sql("(", this.emit(arg(0)), " IS NULL)");

      case "round": {
        const places = this.constant(arg(1));
        const written = String(writeValue(places ?? null, "integer"));
        if (!/^-?\d{1,2}$/.test(written)) throw new AppError("internal", "Unchecked decimals");
        return this.fits(this.apply("round", this.exact(arg(0)), word(written)));
      }
      case "floor":
      case "ceiling":
        return this.fits(this.apply(node.fn, this.exact(arg(0))));

      case "concat":
        return this.concat(node);
      case "len":
        return exact(this.apply("length", this.emit(arg(0))));
      case "left":
      case "right":
        return this.apply(node.fn, this.emit(arg(0)), this.count(arg(1), 0, MOST_LETTERS));
      case "mid":
        return this.apply(
          "mid",
          this.emit(arg(0)),
          this.count(arg(1), 1, MOST_LETTERS),
          this.count(arg(2), 0, MOST_LETTERS),
        );
      case "trim":
        return this.options.dialect.formulas?.trim === undefined
          ? sql("TRIM(BOTH ' ' FROM ", this.emit(arg(0)), ")")
          : this.apply("trim", this.emit(arg(0)));
      case "upper":
      case "lower":
        return this.apply(node.fn, this.emit(arg(0)));
      case "contains":
        return this.question("contains", this.emit(arg(0)), this.emit(arg(1)));
      case "startswith":
        return this.question("starts_with", this.emit(arg(0)), this.emit(arg(1)));
      case "replace":
        return this.replace(args);

      case "year":
      case "quarter":
      case "month":
      case "day":
        return exact(this.apply(node.fn, this.day(arg(0))));
      case "weekday":
        return exact(this.apply("weekday", this.day(arg(0)), this.weekShift));
      case "hour":
        return exact(this.apply("clock_hour", this.clock(arg(0))));
      case "date":
        return this.apply("make_date", ...[0, 1, 2].map((i) => this.exact(arg(i))));
      case "periodstart":
        return this.periodStart(this.day(arg(0)), this.period(args[1]));
      case "dateadd":
        return this.dateAdd(this.day(arg(0)), arg(1), this.period(args[2]));
      case "datediff":
        return exact(this.dateDiff(this.day(arg(0)), this.day(arg(1)), this.period(args[2])));
      default:
        throw new AppError("internal", "A part of the formula has no value in the source");
    }
  }

  /** `IF` and `CASE`: pairs of condition and value, and at the end, what counts if none is met. */
  private choose(args: readonly FormulaNode[], branch: (value: FormulaNode) => Sql): Sql {
    const parts: (string | Sql)[] = ["CASE"];
    let left = args;
    for (;;) {
      const [condition, value, ...rest] = left;
      if (condition === undefined || value === undefined) break;
      parts.push(" WHEN ", this.test(condition), " THEN ", branch(value));
      const [otherwise] = rest;
      // An `IF` in the "else" of another is more cases of the same one: there are sources that admit few, one
      // inside another.
      const more = rest.length === 1 && otherwise !== undefined && this.isChoice(otherwise);
      left = more ? otherwise.args : rest;
    }
    const [otherwise] = left;
    if (otherwise) parts.push(" ELSE ", branch(otherwise));
    return sql(...parts, " END");
  }
  private isChoice(node: FormulaNode): node is FormulaCallNode {
    if (node.kind !== "call" || this.constant(node) !== undefined) return false;
    this.parts += 1;
    return node.fn === "if" || node.fn === "case";
  }

  /** An instant and a clock time are not compared (ADR 0225, point 3.8). */
  private sameDatetimes(args: readonly FormulaNode[]): void {
    const kinds = new Set(
      args
        .filter((arg) => this.typeOf(arg) === "datetime")
        .flatMap((arg) => this.datetime(arg) ?? []),
    );
    if (kinds.size > 1) {
      throw new AppError("validation_failed", "The formula compares a local time with an instant", {
        details: { reason: "date_type_mismatch" },
      });
    }
  }

  private periodStart(day: Sql, period: string): Sql {
    switch (period) {
      case "day":
        return day;
      case "week":
        return this.apply("week_start", day, this.weekShift);
      case "month":
        return this.apply("month_start", day);
      case "quarter":
        return this.apply("quarter_start", day);
      default:
        return this.apply("year_start", day);
    }
  }
  private dateAdd(day: Sql, count: FormulaNode, period: string): Sql {
    if (period === "day" || period === "week") {
      const days = this.count(count, -MOST_DAYS, MOST_DAYS, period === "week" ? 7 : 1);
      return this.apply("add_days", day, days);
    }
    const times = period === "year" ? 12 : period === "quarter" ? 3 : 1;
    const months = this.count(count, -MOST_MONTHS, MOST_MONTHS, times);
    return this.apply("add_months", day, months);
  }
  private dateDiff(from: Sql, to: Sql, period: string): Sql {
    switch (period) {
      case "day":
        return this.apply("diff_days", from, to);
      case "week":
        return this.apply("diff_weeks", from, to, this.weekShift);
      case "month":
        return this.apply("diff_months", from, to);
      case "quarter":
        return this.apply("diff_quarters", from, to);
      default:
        return this.apply("diff_years", from, to);
    }
  }

  // ── Summaries ──

  /** What a summary gathers: in the rows its condition leaves out, empty. */
  summary(node: FormulaCallNode): FormulaSummarySql {
    const rules = FORMULA_FUNCTIONS.get(node.fn)?.args ?? [];
    const skip = rules[0] === "table" && node.args[0]?.kind !== "table" ? 1 : 0;
    const condition = node.args.find((_, i) => rules[i + skip] === "boolean");
    const value = node.args.find((_, i) => !["boolean", "table"].includes(rules[i + skip] ?? ""));
    const when = (what: Sql): SqlFragment =>
      (condition ? sql("CASE WHEN ", this.test(condition), " THEN ", what, " END") : what).pieces;
    if (node.fn === "countrows") {
      return condition
        ? { aggregate: "count", type: "decimal", value: when(word("1")) }
        : { aggregate: "count_rows", type: "integer", value: null };
    }
    if (!value) throw new AppError("internal", "A summary of the formula was not checked");
    const type = this.typeOf(value);
    const own = type === "integer" ? "decimal" : type;
    switch (node.fn) {
      case "count":
        return { aggregate: "count", type: own, value: when(this.emit(value)) };
      case "countunique":
        if (this.comparesShort([value])) {
          const short = this.apply("short_float", this.emit(value));
          return { aggregate: "count_distinct", type: "float", value: when(short) };
        }
        return {
          aggregate: "count_distinct",
          type: isNumber(type) ? "decimal" : type,
          value: when(isNumber(type) ? this.exact(value) : this.emit(value)),
        };
      case "sum":
      case "min":
      case "max":
        return { aggregate: node.fn, type: own, value: when(this.emit(value)) };
      case "average":
        return { aggregate: "avg", type: own, value: when(this.emit(value)) };
      default:
        throw new AppError("internal", "Not a summary the source can calculate");
    }
  }
}

/** A summary, ready to group. */
export interface FormulaSummarySql {
  readonly aggregate: "count_rows" | "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
  /**
   * The type of `value`. An integer is summarized as a decimal: its sum may not fit in an integer.
   */
  readonly type: FormulaType;
  /** What is gathered, per row. `null` only to count rows. */
  readonly value: SqlFragment | null;
}

/** The calculation per row. */
export function formulaSql(formula: FormulaNode, options: FormulaSqlOptions): SqlFragment {
  return new Emitter(options).emit(formula).pieces;
}

/** What a summary gathers (`SUM`, `COUNTROWS`…). */
export function formulaSummarySql(
  summary: FormulaCallNode,
  options: FormulaSqlOptions,
): FormulaSummarySql {
  return new Emitter(options).summary(summary);
}
