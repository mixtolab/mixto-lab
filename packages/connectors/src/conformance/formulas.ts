/**
 * The formulas of conformance (ADR 0228, point 9): the source and the server calculate the same, row
 * by row. A connector that declares `dialect.formulas` goes through a written list, built with the
 * edges that break templates, and through random formulas, which find the ones nobody thought of.
 */

import { isAppError, zoneClock } from "@mixto/core";
import {
  checkFormula,
  compileFormula,
  type Exact,
  exactOf,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
  parseFormula,
  printFormula,
  readValue,
  writeValue,
} from "@mixto/core/formula";
import { randomRowFormula, seededRandom } from "@mixto/core/formula/random";
import { columnValueSql } from "../column-sql";
import type { QueryParam } from "../connector";
import { type FormulaParameter, formulaSql, type SqlFragment, writeFragment } from "../formula-sql";
import {
  parameterTypeKey,
  placeholder,
  qualifiedName,
  quoteIdentifier,
  type SqlDialect,
} from "../manifest";
import { type CommonValue, isInstant, type Row } from "../values";
import type { FixtureTable } from "./fixture";

interface Place {
  readonly timezone: string;
  readonly weekStart: number;
}
const FIRST_PLACE: Place = { timezone: "UTC", weekStart: 1 };

const HOUR = 3_600_000;
/** What is odd about a zone, looking at how much it is ahead of UTC at an instant. */
type Oddity = (offset: (instant: string) => number) => boolean;
const ODDITIES: readonly Oddity[] = [
  // It changes clocks right after one of the instants of the table.
  (offset) => offset("2026-11-01T05:59:59Z") !== offset("2026-11-01T06:00:00Z"),
  // It is not in whole hours.
  (offset) => offset("2024-01-01T02:30:00Z") % HOUR !== 0,
  // At some time it skipped a whole day.
  (offset) => offset("2012-01-01T00:00:00Z") - offset("2011-12-29T00:00:00Z") > 20 * HOUR,
];

/**
 * Where it is tested: UTC and one zone for each oddity, the first that has it among those a person can
 * choose. They are looked for by what they do and not by their name; weeks start on different days.
 */
function placesToTry(): readonly Place[] {
  const zones = Intl.supportedValuesOf("timeZone");
  const odd = ODDITIES.map((has, i): Place => {
    const timezone = zones.find((zone) => {
      const clock = zoneClock(zone);
      return has((instant) => clock.at(Date.parse(instant)).offset);
    });
    // Without it, the suite would say it tested something it did not test.
    if (timezone === undefined) throw new Error(`no time zone has the oddity ${i + 1}`);
    return { timezone, weekStart: [7, 6, 3][i] ?? 1 };
  });
  return [FIRST_PLACE, ...odd];
}

/** A text that grows three times: with 50 letters it passes the cap of a text; with 40, it fits. */
const grown = (letters: number) => {
  const many = `"${"a".repeat(letters)}"`;
  return `REPLACE(REPLACE(REPLACE([nombre] & "a", "a", ${many}), "a", ${many}), "a", ${many})`;
};

/** What tends to fail. The names are those of the `formulas` table. */
export const FORMULA_CASES: readonly string[] = [
  // Sums: the empty, zero, and the types that are joined.
  "[precio] / [cantidad]",
  "[cantidad] / [piso]",
  "[peso] / [tasa]",
  "[precio] - [costo] * 2",
  "[cantidad] * 9999999999999999999 * [piso]",
  "[cantidad] * [cantidad] * [cantidad] * [cantidad]",
  "-[cantidad] - -[precio]",
  "[peso] + [precio]",
  "ABS([costo]) + ABS([peso])",
  "IF([activa], [cantidad], [peso])",
  "IF([cantidad] > 5, [precio], [cantidad] / 3) * 3",
  "IFEMPTY([peso], [precio])",
  "[precio] = [peso]",
  "[tasa] * 3 = 1",
  "IN([tasa], 0.2, 0.7, [peso])",
  "IN([cantidad], 1, 7, [piso])",
  "ROUND([precio], 1)",
  "ROUND([precio], 0)",
  "ROUND([precio], -2)",
  "ROUND([peso], 2)",
  "ROUND([tasa] / 3, 12)",
  "[tasa] = 0.123456789012345",
  "[tasa] < 0.123456789012346",
  // Remainders of an approximate sum: almost zero, and not zero.
  "[tasa] * 3 - [peso] = 0",
  "0.1 / 3 - [tasa] / 10 > 0",
  "CEILING([tasa] / 9999999999999999999)",
  "FLOOR([peso] / 9999999999999999999)",
  "[peso] / 9999999999999999999 = [tasa] / 9999999999999999999",
  "[peso] / 9999999999999999999 < [costo]",
  // More digits than some sources store.
  "[costo] * [costo] * [costo] * [costo] * [costo] * [costo]",
  "([precio] * [costo]) * ([precio] * [costo]) * [costo]",
  "[cantidad] * 9999999999999999999 * 9999999999999999999 + [precio]",
  "FLOOR([costo]) - CEILING([costo])",
  "FLOOR([peso]) + CEILING([tasa])",
  // Long ones: a sum of many parts, and sums inside sums.
  Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? "[precio]" : "[costo]")).join(" + "),
  Array.from({ length: 30 }).reduce<string>(
    (inner) => `((${inner} + [costo]) * 1 - [costo])`,
    "[precio]",
  ),
  // Conditions: what decides wins even if another value is missing.
  "AND([activa], [cantidad] > 0)",
  "OR([activa], [cantidad] > 0)",
  "NOT(AND([activa], ISEMPTY([nombre])))",
  'CASE([cantidad] < 0, "menos", [cantidad] = 0, "cero", [cantidad] > 10, [nombre])',
  "CASE([cantidad] < 0, 1, [cantidad] > 10, [precio], [peso])",
  "OR(ISEMPTY([documento]), ISEMPTY([instante]))",
  "[activa] = ([cantidad] > 0)",
  "[activa] <> TRUE",
  // Text: letters outside the basic plane, empties without letters, wildcards and slashes.
  "LEN([nombre])",
  'LEFT([nombre], 2) & "|" & RIGHT([nombre], 2)',
  "LEFT([nombre], [cantidad])",
  "RIGHT([nombre], [cantidad] / 2)",
  "MID([nombre], [piso], [cantidad])",
  "MID([nombre], -3, 2)",
  "MID([nombre], 2, 99999999999999999999)",
  'LEFT([nombre], 0) = ""',
  'TRIM([nombre]) & "."',
  "UPPER([nombre]) & LOWER([nombre])",
  "UPPER([nota]) = [nota]",
  '[nombre] = "zeta"',
  'IN([nombre], "Zeta", "ñandú", [nota])',
  "CONTAINS([nombre], [nota])",
  'CONTAINS([nombre], "%")',
  'CONTAINS([nombre], "\\")',
  'CONTAINS([nombre], "")',
  "STARTSWITH([nombre], [nota])",
  'STARTSWITH([nombre], "")',
  'STARTSWITH([nombre], "a%b_")',
  'STARTSWITH([nombre], "_n")',
  'REPLACE([nombre], [nota], "-")',
  'REPLACE([nombre], "a", [nota])',
  'REPLACE([nombre], "", [nota])',
  'REPLACE("aaa", "aa", [nombre])',
  '[nombre] & [nota] & "\'; --" & [nombre]',
  // A text too long fails on both sides, and only if it gets built.
  grown(50),
  `LEN(${grown(40)})`,
  `IF(LEN([nombre]) > 1000, ${grown(50)}, "corto")`,
  `LEN(${grown(40)} & ${grown(40)})`,
  // Dates: calendar edges, weeks, month ends and zones.
  "YEAR([alta]) * 10000 + MONTH([alta]) * 100 + DAY([alta])",
  "QUARTER([alta]) + WEEKDAY([alta])",
  "YEAR([baja])",
  'PERIODSTART([alta], "week")',
  'PERIODSTART([alta], "month")',
  'PERIODSTART([alta], "quarter")',
  'PERIODSTART([instante], "quarter")',
  'PERIODSTART([reloj], "year")',
  'PERIODSTART([reloj], "day")',
  'DATEADD([alta], [cantidad], "day")',
  'DATEADD([alta], [cantidad], "week")',
  'DATEADD([alta], [cantidad], "month")',
  'DATEADD([alta], -[cantidad], "quarter")',
  'DATEADD([alta], [piso] / 2, "year")',
  'DATEADD([alta], 99999999999999999999, "day")',
  'DATEADD([alta], -99999999999999999999, "month")',
  'DATEADD([alta], 1.9, "month")',
  'ISEMPTY(DATEADD([alta], [cantidad] * 1000, "day"))',
  'ISEMPTY(DATEADD([alta], -1, "day"))',
  'DATEADD([alta], [cantidad] * -1000, "year")',
  'DATEDIFF([alta], [baja], "day")',
  'DATEDIFF([alta], [baja], "week")',
  'DATEDIFF([alta], [baja], "month")',
  'DATEDIFF([alta], [baja], "quarter")',
  'DATEDIFF([alta], [baja], "year")',
  "DATE(2024, [piso], [cantidad])",
  "DATE([cantidad], 2, 29)",
  "DATE(0, 1, [cantidad])",
  "DATE([precio], 1, 1)",
  "[alta] < [baja]",
  "[alta] >= TODAY()",
  "[alta] = DATE(2024, 2, 29)",
  "HOUR([instante]) * 100 + HOUR([reloj])",
  "HOUR([reloj]) * 100 + DAY([reloj])",
  "DAY([instante]) * 100 + DAY([reloj])",
  'DATEDIFF([instante], [reloj], "day")',
  "[instante] < IFEMPTY([instante], [instante])",
  "IF([activa], [reloj], [reloj])",
  "IF([activa], [instante], [instante])",
  // A condition comes out as a condition, whether it comes from a column or from a sum.
  "IFEMPTY([activa], [cantidad] > 3)",
  "IF([cantidad] > 3, [activa], NOT([activa]))",
];

export interface FormulaQuery {
  readonly sql: string;
  readonly params: QueryParam[];
}
/** Something that does not add up: the formula and what happened. */
export type FormulaMismatch = string;

export interface ComparableFormula {
  readonly formula: FormulaNode;
  readonly text: string;
  readonly type: FormulaType;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
}

/** How many formulas go in a query. */
const TOGETHER = 20;
const TODAY = "2024-02-29";

function settingsOf({ timezone, weekStart }: Place): FormulaSettings {
  return { zone: zoneClock(timezone, { series: true }), weekStart, today: TODAY };
}

/** What one side gave: the value, or why there is none. */
type Outcome = { readonly value: FormulaValue } | { readonly failed: string };

const reasonOf = (error: unknown): string => {
  if (!isAppError(error)) throw error;
  return String(error.details.reason ?? error.code);
};

/** All the parts of a formula, itself included. */
const partsOf = (node: FormulaNode): readonly FormulaNode[] =>
  node.kind === "call" ? [node, ...node.args.flatMap(partsOf)] : [node];

/** The decimals of an exact one, without the trailing zeros. */
function decimalsOf({ n, d, scale }: Exact): number {
  let decimals = scale;
  // Per row there are no exact divisions: `d` is always a power of ten.
  let left = (n * 10n ** BigInt(scale)) / d;
  while (decimals > 0 && left % 10n === 0n) {
    left /= 10n;
    decimals -= 1;
  }
  return decimals;
}

/**
 * Equal, with what each one travels. An integer and a decimal that are worth the same are equal.
 */
function same(expected: FormulaValue, found: FormulaValue): boolean {
  if (expected === null || found === null) return expected === found;
  if (typeof expected === "object" && typeof found === "object") {
    return expected.n * found.d === found.n * expected.d;
  }
  // `0` and `-0` are the same number.
  return expected === found;
}

export class FormulaComparison {
  /** What the source does not declare, and so was not compared. */
  readonly notInSource = new Set<string>();
  compared = 0;
  /**
   * Those the source did not answer because they ask for more digits than it stores
   * (`exactNumbers`).
   */
  tooManyDigits = 0;
  private readonly types: ReadonlyMap<string, FormulaType>;

  constructor(
    private readonly dialect: SqlDialect,
    private readonly table: Omit<FixtureTable, "key">,
    private readonly path: readonly string[],
    private readonly run: (query: FormulaQuery) => Promise<readonly Row[]>,
  ) {
    this.types = new Map(table.columns.map(({ name, type }) => [name, type]));
  }

  private check(formula: FormulaNode, text: string): ComparableFormula {
    const checked = checkFormula(formula, {
      column: (name) => {
        const type = this.types.get(name);
        return type === undefined ? null : { type, magnitude: null };
      },
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error(`"${text}" is not valid: ${JSON.stringify(checked.problems)}`);
    return { formula, text, type: checked.type, kinds: checked.kinds };
  }

  /** The written ones. One that uses a type the source does not have is left out. */
  written(texts: readonly string[]): ComparableFormula[] {
    return texts.flatMap((text) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(`"${text}" does not read: ${JSON.stringify(parsed.problem)}`);
      const missing = [...text.matchAll(/\[([^\]]+)\]/g)].some(
        ([, name]) => !this.types.has(name ?? ""),
      );
      return missing ? [] : [this.check(parsed.formula, text)];
    });
  }

  random(count: number, seed: number): ComparableFormula[] {
    const random = seededRandom(seed);
    const columns = this.table.columns.filter(({ name }) => name !== "id");
    const kinds: readonly (readonly FormulaType[])[] = [
      ["integer", "decimal", "float"],
      ["text"],
      ["boolean"],
      ["date"],
    ];
    return Array.from({ length: count }, (_, i) => {
      const depth = 2 + (i % 5);
      const formula = randomRowFormula(kinds[i % kinds.length] ?? ["text"], {
        random,
        columns,
        depth,
      });
      return this.check(formula, printFormula(formula));
    });
  }

  /** Compares row by row. Returns those that do not add up. */
  async compare(formulas: readonly ComparableFormula[], place: Place): Promise<FormulaMismatch[]> {
    const problems: FormulaMismatch[] = [];
    const ready = formulas.flatMap((one) => {
      const outcomes = this.expected(one, place);
      try {
        const fragment = this.write(one, place);
        return [{ one, outcomes, fragment }];
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === "formula_not_in_source") {
          this.notInSource.add(isAppError(error) ? String(error.details.operation) : reason);
        } else if (!outcomes.some((outcome) => "failed" in outcome && outcome.failed === reason)) {
          problems.push(`${one.text}: the source cannot write it (${reason})`);
        }
        return [];
      }
    });
    // Those the server cannot calculate in some row go alone: the source has to fail.
    const failing = ready.filter(({ outcomes }) => outcomes.some((one) => "failed" in one));
    const possible = ready.filter(({ outcomes }) => !outcomes.some((one) => "failed" in one));
    // Those that ask for more digits than the source stores, too: it can fail or give the same.
    const tight = possible.filter(({ one }) => this.passesLimits(one, place));
    const fine = possible.filter((one) => !tight.includes(one));
    for (const { one, outcomes, fragment } of tight) {
      const rows = await this.run(this.query([fragment])).catch(() => null);
      this.compared += 1;
      if (rows === null) this.tooManyDigits += 1;
      else problems.push(...this.differences([{ one, outcomes }], rows, place));
    }
    for (const { one, fragment } of failing) {
      try {
        await this.run(this.query([fragment]));
        problems.push(`${one.text}: the server fails and the source does not`);
      } catch {
        this.compared += 1;
      }
    }
    for (let at = 0; at < fine.length; at += TOGETHER) {
      const group = fine.slice(at, at + TOGETHER);
      let rows: readonly Row[];
      try {
        rows = await this.run(this.query(group.map(({ fragment }) => fragment)));
      } catch (error) {
        if (group.length === 1) throw error;
        // One of them fails: one by one it is known which.
        for (const { one, fragment } of group) {
          await this.run(this.query([fragment])).catch((cause: unknown) => {
            const why = cause instanceof Error ? cause.message : String(cause);
            problems.push(`${one.text} (${place.timezone}): the source fails: ${why}`);
          });
        }
        continue;
      }
      this.compared += group.length;
      problems.push(...this.differences(group, rows, place));
    }
    return problems;
  }

  /**
   * Only those of the list that with `other` are written another way, until the first difference: what
   * is needed to know whether a broken template is noticed.
   */
  async compareChanged(other: FormulaComparison): Promise<FormulaMismatch[]> {
    for (const place of placesToTry()) {
      const changed = this.written(FORMULA_CASES).filter(
        (one) => this.textOf(one, place) !== other.textOf(one, place),
      );
      const problems = await this.compare(changed, place);
      if (problems.length > 0) return problems;
    }
    return [];
  }
  private textOf(one: ComparableFormula, place: Place): string {
    try {
      return JSON.stringify(this.write(one, place));
    } catch (error) {
      return reasonOf(error);
    }
  }

  private differences(
    group: readonly { readonly one: ComparableFormula; readonly outcomes: readonly Outcome[] }[],
    rows: readonly Row[],
    place: Place,
  ): FormulaMismatch[] {
    const byId = new Map(rows.map((row) => [Number(row[0]), row]));
    return group.flatMap(({ one, outcomes }, position) => {
      const wrong = outcomes.findIndex((outcome, i) => {
        const cell = byId.get(i + 1)?.[position + 1];
        return (
          cell === undefined || !("value" in outcome) || !same(outcome.value, found(cell, one.type))
        );
      });
      if (wrong === -1) return [];
      const outcome = outcomes[wrong];
      const wanted = outcome && "value" in outcome ? writeValue(outcome.value, one.type) : null;
      return [
        `${one.text} (${place.timezone}, week ${place.weekStart}) in row ${wrong + 1}: the server gives ` +
          `${JSON.stringify(wanted)} and the source ${JSON.stringify(byId.get(wrong + 1)?.[position + 1])}`,
      ];
    });
  }

  /** Does any of its sums, in any row, ask for more digits than the source stores? */
  private passesLimits(one: ComparableFormula, place: Place): boolean {
    const { exactNumbers } = this.dialect;
    if (exactNumbers === undefined) return false;
    const { whole, decimals } = exactNumbers;
    const largest = 10n ** BigInt(whole);
    const parts = partsOf(one.formula);
    const values = new Map(
      parts.map((formula) => [formula, this.expected({ ...one, formula }, place)]),
    );
    const valueAt = (node: FormulaNode, row: number) => {
      const outcome = values.get(node)?.[row];
      return outcome && "value" in outcome ? outcome.value : null;
    };
    /** The decimals it takes: those of a product are those of its two numbers. */
    const decimalsAt = (node: FormulaNode, value: Exact, row: number): number => {
      if (node.kind !== "call" || node.fn !== "multiply") return decimalsOf(value);
      return node.args.reduce((sum, arg) => {
        const part = valueAt(arg, row);
        return typeof part === "object" && part !== null ? sum + decimalsOf(part) : sum;
      }, 0);
    };
    return parts.some((node) =>
      this.table.rows.some((_, row) => {
        const value = valueAt(node, row);
        if (typeof value === "number") {
          const size = Math.abs(value);
          return size !== 0 && (size < 1e-29 || size >= Number(largest));
        }
        if (value === null || typeof value !== "object") return false;
        if (value.n >= largest * value.d || -value.n >= largest * value.d) return true;
        return decimalsAt(node, value, row) > decimals;
      }),
    );
  }

  /**
   * The barrier (ADR 0228, point 10.3): what a person asks is not calculated on a row the policy hides.
   * What an engine would want to turn around is built on purpose: a policy that costs more than the
   * person's filter, and a filter that cannot be calculated on the hidden rows.
   */
  async compareBarrier(): Promise<FormulaMismatch[]> {
    const place = FIRST_PLACE;
    // An approximate that does not fit makes the query fail. The written number does have to fit.
    const zeros = Math.min(90, (this.dialect.exactNumbers?.whole ?? 91) - 1);
    const huge = `1${"0".repeat(zeros)}`;
    const times = Array(Math.ceil(330 / zeros)).fill(huge);
    const [one] = this.written([`[peso] * ${times.join(" * ")} = 0`]);
    const at = this.table.columns.findIndex(({ name }) => name === "peso");
    const visible = this.table.rows.filter((row) => row[at] === 0).map((row) => row[0] ?? null);
    if (one === undefined || visible.length === 0) return [];
    const { params, write } = this.writer();
    const id = `d.${quoteIdentifier(this.dialect, "id")}`;
    // Each visible row, several times: that way the policy costs more.
    const policy = Array.from({ length: 10 }, () => visible)
      .flat()
      .map((value) => `${id} = ${write({ type: "integer", value })}`);
    const rows = `SELECT ${this.columns()}\nFROM ${this.source()}\nWHERE ${policy.join(" OR ")}`;
    const inner = this.dialect.formulas?.barrier.replaceAll("{0}", () => rows) ?? rows;
    const value = writeFragment(this.write(one, place), write);
    // Where a condition is not a value, the formula gives the value.
    const { flag, condition } = this.dialect.formulas ?? {};
    const filter = flag === undefined ? value : (condition ?? "{0}").replaceAll("{0}", () => value);
    try {
      const found = await this.run({
        sql: `SELECT f.c0\nFROM (\n${inner}\n) AS f\nWHERE ${filter}`,
        params,
      });
      if (found.length === visible.length) return [];
      return [`with a row policy the query gives ${found.length} rows, not ${visible.length}`];
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return [`the barrier lets a formula run on a hidden row: ${why}`];
    }
  }

  private expected(one: ComparableFormula, place: Place): Outcome[] {
    const calculate = compileFormula<Row>(one.formula, {
      kinds: one.kinds,
      settings: settingsOf(place),
      division: "float",
      leaf: (node) => {
        if (node.kind !== "column") return null;
        const at = this.table.columns.findIndex(({ name }) => name === node.name);
        const type = this.table.columns[at]?.type ?? "text";
        return (row) => readValue(row[at] ?? null, type);
      },
    });
    return this.table.rows.map((row) => {
      try {
        return { value: calculate(row) };
      } catch (error) {
        return { failed: reasonOf(error) };
      }
    });
  }

  private write(one: ComparableFormula, { timezone, weekStart }: Place) {
    return formulaSql(one.formula, {
      dialect: this.dialect,
      kinds: one.kinds,
      settings: settingsOf({ timezone, weekStart }),
      timezone,
      column: ({ name }) => {
        const at = this.table.columns.findIndex((column) => column.name === name);
        const values = this.table.rows.map((row) => row[at]);
        const sample = values.find((value) => typeof value === "string");
        const isDatetime = this.types.get(name) === "datetime" && typeof sample === "string";
        return {
          sql: `f.c${at}`,
          datetime: isDatetime ? (isInstant(sample) ? "instant" : "clock") : undefined,
        };
      },
    });
  }

  /** Writes each value as a parameter, in the order it is asked. */
  private writer() {
    const params: QueryParam[] = [];
    const write = ({ type, value }: FormulaParameter): string => {
      const position = params.length + 1;
      const param = { name: `p${position}`, type, value } as QueryParam;
      params.push(param);
      return placeholder(this.dialect, position, param, {
        typed: parameterTypeKey(type, value) !== undefined,
      });
    };
    return { params, write };
  }
  /** The table columns as the connector would deliver them: `c0`, `c1`… */
  private columns(): string {
    const read = this.table.columns.map(({ name, type }, at) => {
      const quoted = `d.${quoteIdentifier(this.dialect, name)}`;
      return `${columnValueSql(this.dialect, type, quoted)} AS c${at}`;
    });
    return read.join(", ");
  }
  private source(): string {
    return `${qualifiedName(this.dialect, this.path)} AS d`;
  }

  private query(fragments: readonly SqlFragment[]): FormulaQuery {
    const { params, write } = this.writer();
    const results = fragments.map((one, i) => `${writeFragment(one, write)} AS r${i}`);
    return {
      sql:
        `SELECT f.c0, ${results.join(", ")}\n` +
        `FROM (\nSELECT ${this.columns()}\nFROM ${this.source()}\n) AS f`,
      params,
    };
  }
}

/** What the source delivered, with the formula's type: an integer arrives as decimal. */
function found(cell: CommonValue, type: FormulaType): FormulaValue {
  // There are sources without a type for a condition: they deliver it as 1 or 0.
  if (type === "boolean" && typeof cell === "number") return cell !== 0;
  if (type !== "integer") return readValue(cell, type);
  const exact = exactOf(cell);
  if (exact === null && cell !== null) throw new Error("the source did not give an integer");
  return exact;
}

/** The barrier and, with each zone, the written list and `perPlace` random formulas. */
export async function compareFormulas(
  comparison: FormulaComparison,
  perPlace: number,
  seed = 1,
): Promise<FormulaMismatch[]> {
  const problems = await comparison.compareBarrier();
  for (const [i, place] of placesToTry().entries()) {
    problems.push(...(await comparison.compare(comparison.written(FORMULA_CASES), place)));
    problems.push(...(await comparison.compare(comparison.random(perPlace, seed + i), place)));
  }
  return problems;
}
