/**
 * The SQL that groups, filters, orders and cuts at the source (ADR 0226). It wraps the already
 * built query of a dataset, without reading or changing it:
 *
 * select <keys>, <counts> from (select <columns> from (<query>) as d where <filters>)
 *
 * What goes into the query written here:
 * - Column names, always quoted by the dialect (`quoteIdentifier`). Outside the layer that names
 *   them, everything carries a name of its own (`k0`, `v0`, `m0`), so no column clashes.
 * - Values, always as parameters, after those of the query.
 * - The access decision of whoever asks (ADR 0032), before grouping: the rows that do not belong to
 *   them go into no count, an empty column is not read and a hidden one cannot be named.
 *
 * Each value is read as the connector would deliver it: a `NaN`, an infinity, a JSON `null` or a
 * date outside years 0001 to 9999 is null, and text is compared letter by letter
 * (`dialect.grouping`). A date grouped by a level is read as the first day of its period, from edges
 * the engine wrote (`SourcePeriod`, ADR 0332).
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  columnValueSql,
  comparedSql,
  dateBoundsSql,
  parameterTypeKey,
  placeholder,
  type QueryParam,
  quoteIdentifier,
  type SqlDialect,
} from "@mixto/connectors";
import { type AccessDecision, AppError } from "@mixto/core";
import { COMPARABLE } from "./access";
import { assertParamCount, type CompiledQuery, maxParamsOf } from "./compile";
import type { SourcePeriod } from "./date-levels";
import { dateLiteral, dayStartLiteral, labelTree } from "./model/time";
import { type SourceShapeCause, shapeError } from "./shape";
import type { PushdownFormulas } from "./source-formulas";
import { dialectProfile, lex } from "./template";

/** A column of the dataset result, as whoever asks receives it. */
export interface SourceColumnRef {
  readonly name: string;
  readonly type: CommonType;
  /**
   * The source query already delivers it like the connector: it is named as is. Reading it again
   * gives the same, and in a source that copies the expression in each place that names it, it is
   * paid per row.
   */
  readonly clean?: true;
  /** A date read as its period: `type` is then the one of the period, a date. */
  readonly period?: SourcePeriod | undefined;
}

/** A value with the type it travels to the source with. */
export interface SourceValue {
  readonly type: CommonType;
  readonly value: CommonValue;
}

/** A condition over the result columns, with its values already checked. */
export type SourceCondition =
  | { readonly kind: "all" | "any"; readonly of: readonly SourceCondition[] }
  | { readonly kind: "not"; readonly of: SourceCondition }
  | { readonly kind: "null"; readonly column: SourceColumnRef; readonly negated: boolean }
  | {
      readonly kind: "compare";
      readonly column: SourceColumnRef;
      readonly op: "=" | "<" | "<=" | ">" | ">=";
      readonly to: SourceValue;
    }
  | {
      readonly kind: "in";
      readonly column: SourceColumnRef;
      readonly values: readonly SourceValue[];
    };

/** A count per group. `column` is `null` only for counting rows. */
export interface SourceMeasure {
  readonly agg: "count_rows" | "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
  readonly column: SourceColumnRef | null;
}

/** By which output it is ordered: the position of a key or of a measure. */
export interface SourceOrder {
  readonly output: "key" | "measure" | "field";
  readonly index: number;
  readonly direction: "asc" | "desc";
}

/**
 * What is asked of the source over the dataset query. It is only data: it goes into the cache key
 * as is.
 */
export interface PushdownQuery {
  readonly filters: readonly SourceCondition[];
  readonly select:
    | { readonly kind: "rows"; readonly fields: readonly SourceColumnRef[] }
    | {
        readonly kind: "groups";
        readonly keys: readonly SourceColumnRef[];
        readonly measures: readonly SourceMeasure[];
      };
  /** The order, asked only when there is a need to cut at the source. */
  readonly order?: readonly SourceOrder[] | undefined;
  /**
   * The first `top` by `order`. It adds at the end of each row how many there were before cutting.
   */
  readonly top?: number | undefined;
  /**
   * `order` is all the order asked for: a tie is broken by arrival order, as in the shape engine,
   * and exactly `top` come out. If not, all those tied with the last also come out and the engine
   * decides.
   */
  readonly orderComplete?: boolean | undefined;
  /** The groups that are left out of the count (the rest row): their keys and their values. */
  readonly exclude?:
    | {
        readonly keys: readonly SourceColumnRef[];
        readonly values: readonly (readonly SourceValue[])[];
      }
    | undefined;
  /**
   * When grouping, how many rows there have to be behind what is delivered (`ShapeMinimum`, ADR
   * 0271). It is applied before ordering and cutting, as in the shape engine.
   */
  readonly minimum?:
    | {
        readonly rows: number;
        /** The measures that go null if they come from fewer values, by their position. */
        readonly values: readonly number[];
        /** With a measure that cannot be given, the whole group does not come out. */
        readonly whole: boolean;
        /**
         * Instead of the groups, a single row with what is missing: how many do not come out and,
         * for each of `values`, how many of those that come out lack that measure.
         */
        readonly countsBelow?: true | undefined;
      }
    | undefined;
  /** Return in the order the query delivers the rows. */
  readonly keepOrder: boolean;
  /**
   * The result columns that are approximate numbers. Row policies bring no type, and a source that
   * rounds them on writing them (`textRoundsFloats`) cannot apply them here.
   */
  readonly floats?: readonly string[] | undefined;
  /** What a widget's formulas ask for: `compileShapeQuery` writes them, not `compilePushdown`. */
  readonly formulas?: PushdownFormulas | undefined;
}

/** The columns each row of the answer starts with, as `compilePushdown` writes them. */
export function firstColumnsOf({
  select,
  minimum,
}: PushdownQuery): readonly { readonly type: CommonType }[] {
  if (select.kind === "rows") return select.fields;
  // Instead of the groups it brings how many do not come out: there is no key in that row.
  return minimum?.countsBelow === true ? [] : select.keys;
}

/**
 * The rows with each yes or no said as one. A source without that type works it out as 1 or 0, and what is
 * calculated in it (ADR 0520) is of the type its formula gives, not of the one it travels with. `columns` are
 * the first ones of each row.
 */
export function withTruths<Cell>(
  rows: readonly (readonly Cell[])[],
  columns: readonly { readonly type: CommonType }[],
): readonly (readonly (Cell | boolean)[])[] {
  const places = columns.flatMap(({ type }, at) => (type === "boolean" ? [at] : []));
  // A column says it in the same way in every row: the first one with a value is enough to know.
  const asNumber = places.some((at) => {
    const found = rows.find((row) => row[at] !== null && row[at] !== undefined)?.[at];
    return found !== undefined && typeof found !== "boolean";
  });
  if (!asNumber) return rows;
  return rows.map((row) => {
    const out: (Cell | boolean)[] = [...row];
    for (const at of places) {
      const value = row[at];
      if (value !== null && value !== undefined) out[at] = Number(value) !== 0;
    }
    return out;
  });
}

// ── The error ───────────────────────────────────────────────────────────────────────────

/** The result came cut and could not be calculated at the source. */
export function cannotShapeInSource(cause: SourceShapeCause): AppError {
  return shapeError("truncated_input", { cause });
}

// ── The source query ──────────────────────────────────────────────────────────────

/** The final semicolon, with what follows it, out: it cannot go inside a parenthesis. */
export function withoutSeparator(sql: string, dialect: SqlDialect): string {
  const { hidden } = lex(sql, dialect, dialectProfile(dialect));
  let end = sql.length;
  let range = hidden.length - 2;
  while (end > 0) {
    const start = hidden[range];
    const stop = hidden[range + 1];
    // A comment or a text that ends here. A text cannot go after the last `;`.
    if (start !== undefined && stop !== undefined && stop >= end) {
      const opening = sql.slice(start, start + 2);
      if (opening !== "--" && opening !== "/*" && !opening.startsWith("#")) return sql;
      end = Math.min(end, start);
      range -= 2;
      continue;
    }
    const last = sql[end - 1] ?? "";
    if (/\s/.test(last)) end -= 1;
    else if (last === ";") return withoutSeparator(sql.slice(0, end - 1), dialect);
    else return sql;
  }
  return sql;
}

/** The same text without the quoted texts or the comments, with each thing in its place. */
function visibleCode(
  sql: string,
  dialect: SqlDialect,
  reading?: { readonly executableComments: boolean },
): string {
  const { hidden } = lex(sql, dialect, { ...dialectProfile(dialect), ...reading });
  let code = "";
  let copied = 0;
  for (let at = 0; at + 1 < hidden.length; at += 2) {
    const start = hidden[at] ?? 0;
    const end = hidden[at + 1] ?? start;
    code += sql.slice(copied, start) + " ".repeat(end - start);
    copied = end;
  }
  return code + sql.slice(copied);
}

/** With one of these words a parenthesis opens that is a query, not a function. */
const OPENS_QUERY: ReadonlySet<string> = new Set(["select", "with", "values", "table"]);

/**
 * Whether the query text asks for an order for its rows: an `order by` of its own or of a query it
 * carries inside. That of a window or of a function that joins values does not order rows.
 */
export function asksForOrder(sql: string, dialect: SqlDialect): boolean {
  // For each open parenthesis, whether it is a query; `null` while its first word has not been
  // read.
  const open: (boolean | null)[] = [];
  let previous = "";
  // A `/*! ... */` the source can execute: it is read as a query.
  const code = visibleCode(sql, dialect, { executableComments: true });
  for (const [token] of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    if (token === ")") open.pop();
    const word = token === "(" || token === ")" ? "" : token.toLowerCase();
    if (open.at(-1) === null) open[open.length - 1] = token === "(" || OPENS_QUERY.has(word);
    if (token === "(") open.push(null);
    if (word === "by" && previous === "order" && open.at(-1) !== false) return true;
    previous = word;
  }
  return false;
}

/**
 * How many queries are one inside another in the text, not counting the outer one. What a `with` names is
 * counted where it is written, not where it is used: if because of that the source counts more, it
 * rejects it.
 */
export function nestedSelectsIn(sql: string, dialect: SqlDialect): number {
  // For each open parenthesis, whether it is a query; `null` while its first word has not been
  // read.
  const open: (boolean | null)[] = [];
  let depth = 0;
  let deepest = 0;
  const code = visibleCode(sql, dialect, { executableComments: true });
  for (const [token] of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    if (token === ")") {
      if (open.pop() === true) depth -= 1;
      continue;
    }
    if (open.at(-1) === null) {
      const query = OPENS_QUERY.has(token.toLowerCase());
      open[open.length - 1] = query;
      if (query) {
        depth += 1;
        deepest = Math.max(deepest, depth);
      }
    }
    if (token === "(") open.push(null);
  }
  return deepest;
}

/** With one of these words outside parentheses, the order changes which rows come out. */
const ORDER_PICKS_ROWS: ReadonlySet<string> = new Set(["limit", "offset", "fetch", "top"]);

/**
 * The query without its final `order by`, when removing it does not change which rows it delivers:
 * ordering millions of rows to group them afterwards costs several times what grouping them costs.
 * When in doubt (a cap, `distinct on`, a parameter or a parenthesis in the order) it stays as it
 * is: a function written in the order can multiply the rows (`unnest`).
 */
export function withoutOrder(sql: string, dialect: SqlDialect): string {
  const code = visibleCode(sql, dialect);
  let depth = 0;
  let previous: { word: string; at: number } | null = null;
  let cut = -1;
  for (const match of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    const token = match[0];
    if (token === "(" || token === ")") {
      depth += token === "(" ? 1 : -1;
      previous = null;
      continue;
    }
    if (depth !== 0) continue;
    const word = token.toLowerCase();
    if (ORDER_PICKS_ROWS.has(word) || (word === "on" && previous?.word === "distinct")) return sql;
    if (word === "by" && previous?.word === "order") cut = previous.at;
    previous = { word, at: match.index };
  }
  const { parameters } = dialect;
  const mark =
    parameters.style === "positional" ? "?" : "prefix" in parameters ? parameters.prefix : "";
  if (cut === -1 || depth !== 0) return sql;
  const tail = code.slice(cut);
  if (tail.includes("(") || (mark !== "" && tail.includes(mark))) return sql;
  return sql.slice(0, cut);
}

/** A query ready to go inside another, and what of its own has to stay outside. */
export interface Subquery {
  /** Goes before the outermost `SELECT`: the query's `with`, where it cannot go inside. */
  readonly head: string;
  readonly body: string;
  /** Goes at the end of everything: its `option (…)`. */
  readonly tail: string;
}

/** The words and signs that are not inside any parenthesis, with their place. */
function topLevel(code: string): { readonly word: string; readonly at: number }[] {
  const found: { word: string; at: number }[] = [];
  let depth = 0;
  for (const match of code.matchAll(/[(),]|[\p{L}\p{N}_$#@]+/gu)) {
    const word = match[0].toLowerCase();
    if (word === ")") depth -= 1;
    if (depth === 0) found.push({ word, at: match.index });
    if (word === "(") depth += 1;
  }
  return found;
}

/** Where what follows a `with` starts: after the last parenthesis without a comma. */
function afterWith(words: ReturnType<typeof topLevel>): number {
  if (words[0]?.word !== "with") return 0;
  for (let i = 1; i < words.length; i += 1) {
    const next = words[i + 1];
    // `with a (x) as (…), b as (…) select`: a parenthesis that closes and is followed by nothing of
    // the list.
    if (words[i]?.word === ")" && next !== undefined && next.word !== "," && next.word !== "as") {
      return next.at;
    }
  }
  return 0;
}

const JOINS_QUERIES: ReadonlySet<string> = new Set(["union", "except", "intersect"]);

/**
 * The author's query to go inside another. With `keepOrder`, its order stays written; without it, it is
 * removed if removing it does not change which rows it delivers (`withoutOrder`).
 */
export function asSubquery(sql: string, dialect: SqlDialect, keepOrder: boolean): Subquery {
  const separated = withoutSeparator(sql, dialect);
  if (dialect.grouping?.plainSubqueries !== true) {
    const body = keepOrder ? separated : withoutOrder(separated, dialect);
    return { head: "", body, tail: "" };
  }
  const words = topLevel(visibleCode(separated, dialect));
  const start = afterWith(words);
  // `option` is a reserved word: unquoted and followed by a parenthesis, it is the clause.
  const hint = words.findLastIndex(
    ({ word }, i) => word === "option" && words[i + 1]?.word === "(",
  );
  const end = hint === -1 ? separated.length : (words[hint]?.at ?? separated.length);
  const main = separated.slice(start, end);
  const body = keepOrder ? main : withoutOrder(main, dialect);
  return {
    head: separated.slice(0, start),
    body: withOffset(body, dialect),
    // The line break: a `--` comment at the end of the query does not take it away.
    tail: hint === -1 ? "" : `\n${separated.slice(end)}`,
  };
}

/** An `order by` that cuts no rows, with a cut that leaves them all. */
function withOffset(sql: string, dialect: SqlDialect): string {
  const words = topLevel(visibleCode(sql, dialect));
  const order = words.findLastIndex(
    ({ word }, i) => word === "order" && words[i + 1]?.word === "by",
  );
  if (order === -1) return sql;
  const after = words.slice(order).map(({ word }) => word);
  const cuts = after.some(
    (word, i) => word === "offset" && after.slice(i + 1).some((one) => /^rows?$/.test(one)),
  );
  // A `top` cuts the rows of its `select`, not those of a union.
  const before = words.slice(0, order).map(({ word }) => word);
  const joins = before.some((word) => JOINS_QUERIES.has(word));
  if (cuts || (!joins && before.includes("top"))) return sql;
  return `${sql}\nOFFSET 0 ROWS`;
}

// ── The text ───────────────────────────────────────────────────────────────────────────

interface Access {
  readonly masked: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
}

class Writer {
  private readonly params: QueryParam[];

  constructor(
    readonly dialect: SqlDialect,
    private readonly access: Access,
    /** The query the columns come from, and what it is called. */
    private readonly from: Pick<CompiledQuery, "params" | "clean">,
    private readonly source = "d",
  ) {
    this.params = [...from.params];
  }

  get values(): readonly QueryParam[] {
    return this.params;
  }

  /**
   * Whether it arrives empty for whoever asks: then it is not read. A hidden column does not exist.
   */
  isMasked(column: SourceColumnRef): boolean {
    if (this.access.hidden.has(column.name)) {
      throw shapeError("unknown_field", { field: column.name });
    }
    return this.access.masked.has(column.name);
  }

  /**
   * Whether the source does not write this number like the connector: it is not compared or added
   * there.
   */
  rounds(column: SourceColumnRef): boolean {
    return column.type === "float" && this.dialect.grouping?.textRoundsFloats === true;
  }

  /** The value of a column whoever asks can see. */
  value(column: SourceColumnRef): string {
    // A column that arrives empty is not compared or counted: the caller sets it apart before.
    if (this.isMasked(column)) throw shapeError("field_masked", { field: column.name });
    return this.read(column);
  }

  /**
   * The value a row policy compares. A number is read by its text, as at the gate: not every column
   * the connector delivers as a number can be subtracted or compared with one (an `oid` cannot).
   * `NaN` and infinity are not equal to any allowed value, which is always finite.
   */
  private compared(column: SourceColumnRef): string {
    if (column.type !== "decimal" || this.dialect.grouping?.plainValues === true) {
      return this.read(column);
    }
    const type = this.dialect.parameterTypes?.decimal ?? "decimal";
    return `CAST(${columnValueSql(this.dialect, "text", this.quoted(column))} AS ${type})`;
  }

  /** The value of the column as the connector would deliver it. It does not look at permissions. */
  private read(column: SourceColumnRef): string {
    if (column.period !== undefined) return this.period(column, column.period);
    const quoted = this.quoted(column);
    return this.isClean(column) ? quoted : columnValueSql(this.dialect, column.type, quoted);
  }

  /** Whether it already comes as the connector would deliver it. */
  private isClean(column: SourceColumnRef): boolean {
    return column.clean === true || this.from.clean?.has(column.name) === true;
  }

  private quoted(column: SourceColumnRef): string {
    return `${this.source}.${quoteIdentifier(this.dialect, column.name)}`;
  }

  /**
   * The period of a date, as its first day. The column is compared as it is, and a date the connector
   * would deliver as null is null here too.
   */
  private period(column: SourceColumnRef, { from, zone, stretches }: SourcePeriod): string {
    const quoted = this.quoted(column);
    const empty = [`${quoted} IS NULL`];
    if (!this.isClean(column) && this.dialect.grouping?.plainValues !== true) {
      const { first, last } = dateBoundsSql(this.dialect, from === "date" ? "date" : "datetime");
      empty.push(`${quoted} < ${first}`, `${quoted} > ${last}`);
    }
    const none = `CASE WHEN ${empty.join(" OR ")} THEN NULL`;
    const named = this.dialect.parameterTypes?.date ?? "date";
    const x = from === "wall" ? `CAST(${quoted} AS ${named})` : quoted;
    if (stretches === undefined) return `${none} ELSE ${x} END`;
    const day = (value: string) => dateLiteral(this.dialect, value);
    const edges = stretches.edges.map((edge) =>
      from === "instant" ? dayStartLiteral(this.dialect, edge, "instant", zone) : day(edge),
    );
    const [first] = edges;
    const last = edges.at(-1);
    // Without any value when the range was asked for, whatever arrives now was left out.
    if (first === undefined || last === undefined)
      return `${none} ELSE ${day(stretches.outside)} END`;
    const labels = stretches.labels.map((label) =>
      label === null ? `CAST(NULL AS ${named})` : day(label),
    );
    const beyond = `WHEN ${x} < ${first} OR ${x} >= ${last} THEN ${day(stretches.outside)}`;
    return `${none} ${beyond} ELSE ${labelTree(x, edges.slice(1, -1), labels)} END`;
  }

  /**
   * A placeholder with its value, written to compare it with a column of its type (`comparedSql`).
   */
  comparedParam(value: SourceValue): string {
    return comparedSql(this.dialect, value.type, this.param(value));
  }

  /** A placeholder with its value, after those of the query. */
  param({ type, value }: SourceValue): string {
    const position = this.params.length + 1;
    assertParamCount(this.dialect, position);
    const param: QueryParam = { name: `p${position}`, type, value } as QueryParam;
    this.params.push(param);
    const typed = parameterTypeKey(type, value) !== undefined;
    return placeholder(this.dialect, position, param, { typed });
  }

  /**
   * `policy` is a row policy: the workspace puts it, not whoever asks, and it holds also over a column
   * that arrives empty for whoever asks or that they do not see.
   *
   * What it returns goes in a `WHERE`, where null is the same as false: a comparison is written as is,
   * and the source knows how many rows it leaves and which index serves. Inside a `not` it is not the
   * same: there (`negated`) each comparison becomes true or false before turning it around.
   */
  condition(
    node: SourceCondition,
    from: "request" | "policy" = "request",
    negated = false,
  ): string {
    const value = (column: SourceColumnRef) =>
      from === "policy" ? this.compared(column) : this.value(column);
    const test = (comparison: string) => (negated ? this.test(comparison) : `(${comparison})`);
    switch (node.kind) {
      case "all":
      case "any": {
        if (node.of.length === 0) return node.kind === "all" ? "1 = 1" : "1 = 0";
        const joined = node.of.map((one) => this.condition(one, from, negated));
        return `(${joined.join(node.kind === "all" ? " AND " : " OR ")})`;
      }
      case "not":
        return `NOT ${this.condition(node.of, from, true)}`;
      case "null":
        return `(${value(node.column)}) IS ${node.negated ? "NOT " : ""}NULL`;
      case "compare": {
        this.comparable(node.column, [node.to]);
        const { column, op, to } = node;
        const dated = from === "request" ? this.plainDate(column) : null;
        if (dated === null) {
          const written = comparedSql(this.dialect, column.type, `(${value(column)})`);
          return test(`${written} ${op} ${this.comparedParam(to)}`);
        }
        // A date outside the years the connector delivers is null: it meets none.
        const compared = `${dated.quoted} ${op} ${this.param(to)}`;
        if (op === "=" || this.dialect.grouping?.plainValues === true) return test(compared);
        const bound = op.startsWith("<") ? `>= ${dated.first}` : `<= ${dated.last}`;
        return test(`${compared} AND ${dated.quoted} ${bound}`);
      }
      case "in": {
        if (node.values.length === 0) return "1 = 0";
        this.comparable(node.column, node.values);
        const dated = from === "request" ? this.plainDate(node.column) : null;
        const column =
          dated?.quoted ?? comparedSql(this.dialect, node.column.type, `(${value(node.column)})`);
        return test(`${column} IN (${node.values.map((v) => this.comparedParam(v)).join(", ")})`);
      }
    }
  }

  /**
   * A date column to compare it without wrapping it, which is how the source uses its index and what
   * it knows of its values. `null` if it is not a date, or if it already comes clean and there are no
   * limits to look at.
   */
  private plainDate(
    column: SourceColumnRef,
  ): { readonly quoted: string; readonly first: string; readonly last: string } | null {
    if (column.period !== undefined || this.isClean(column)) return null;
    if (column.type !== "date" && column.type !== "datetime") return null;
    if (this.isMasked(column)) throw shapeError("field_masked", { field: column.name });
    return { quoted: this.quoted(column), ...dateBoundsSql(this.dialect, column.type) };
  }

  private comparable(column: SourceColumnRef, values: readonly SourceValue[]): void {
    const fraction = ({ type, value }: SourceValue) =>
      type === "datetime" && typeof value === "string" && /\.\d*[1-9]/.test(value);
    const clock = this.dialect.grouping?.roundsClock === true && values.some(fraction);
    if (this.rounds(column) || clock) throw cannotShapeInSource("filter_not_in_source");
  }

  /**
   * What leaves out the already counted groups. With one key, a list. With more, or if the key is not
   * compared as is (`distinctText`: with ten texts, six times slower), a `left join` for each
   * combination of null keys and keeping what did not match: the source solves it with a hash, and
   * comparing each row against each group would cost rows × limit. It is not a `not exists`: MariaDB
   * remembers what a subquery gave for each value of the outer column and looks it up with the order of
   * that column, so "ab" received the answer for "AB" (ADR 0267).
   *
   * It is written in two stages because the values are numbered in the order of the text: first the
   * `joins`, and `conditions` is only called after writing the other conditions.
   */
  without({ keys, values }: NonNullable<PushdownQuery["exclude"]>): {
    readonly joins: readonly string[];
    readonly conditions: () => readonly string[];
  } {
    if (values.length === 0) return { joins: [], conditions: () => [] };
    // A key that arrives empty is the same in all the groups: it tells none apart.
    const told = keys.flatMap((column, at) => (this.isMasked(column) ? [] : [{ column, at }]));
    const [only, ...more] = told;
    if (only === undefined) return { joins: [], conditions: () => ["1 = 0"] };
    // Where comparing asks to write something more than the column, a list calculates it once for each
    // value.
    const plain = comparedSql(this.dialect, only.column.type, "") === "";
    if (more.length === 0 && plain) {
      const listed = values.flatMap((group) => group[only.at] ?? []);
      const of: SourceCondition[] = [
        { kind: "in", column: only.column, values: listed.filter((one) => one.value !== null) },
      ];
      if (listed.some((one) => one.value === null)) {
        of.push({ kind: "null", column: only.column, negated: false });
      }
      const outside: SourceCondition = { kind: "not", of: { kind: "any", of } };
      return { joins: [], conditions: () => [this.condition(outside)] };
    }
    const byNulls = new Map<string, (readonly SourceValue[])[]>();
    for (const group of values) {
      const nulls = told.map(({ at }) => (group[at]?.value === null ? "1" : "0")).join("");
      const same = byNulls.get(nulls);
      if (same === undefined) byNulls.set(nulls, [group]);
      else same.push(group);
    }
    const joins: string[] = [];
    const conditions: string[] = [];
    for (const [nulls, groups] of byNulls) {
      const empty = told
        .filter((_, i) => nulls[i] === "1")
        .map(({ column }) => `(${this.value(column)}) IS NULL`);
      const compared = told.filter((_, i) => nulls[i] === "0");
      for (const { column, at } of compared) {
        this.comparable(
          column,
          groups.flatMap((group) => group[at] ?? []),
        );
      }
      if (compared.length === 0) {
        conditions.push(`NOT (${empty.join(" AND ")})`);
        continue;
      }
      // A table of values written with `union all`: not all sources accept `values` as a subquery,
      // or naming its columns from outside.
      const rows = groups.map((group, row) => {
        const cells = compared.flatMap(({ at }) => group[at] ?? []);
        const named = cells.map((cell, i) => `${this.param(cell)}${row === 0 ? ` AS c${i}` : ""}`);
        return `SELECT ${named.join(", ")}`;
      });
      const name = `q${joins.length}`;
      const same = (type: CommonType, written: string) => comparedSql(this.dialect, type, written);
      const equal = compared.map(
        ({ column: { type }, column }, i) =>
          `${same(type, `${name}.c${i}`)} = ${same(type, this.value(column))}`,
      );
      joins.push(
        `LEFT JOIN (${rows.join(" UNION ALL ")}) AS ${name} ON ${[...equal, ...empty].join(" AND ")}`,
      );
      // No compared value is null: if it is, the row did not match any group.
      conditions.push(`${name}.c0 IS NULL`);
    }
    return { joins, conditions: () => conditions };
  }

  /**
   * False, and not null, with a null value: that way `NOT` turns it around properly. The value is
   * written only once, since with millions of rows reading a text letter by letter twice is
   * noticeable.
   */
  private test(comparison: string): string {
    return `CASE WHEN ${comparison} THEN 1 ELSE 0 END = 1`;
  }
}

/** The condition of the row policies of whoever asks. */
function accessConditions(access: AccessDecision): SourceCondition[] {
  if (access.rows.kind === "all") return [];
  if (access.rows.kind === "none") return [{ kind: "any", of: [] }];
  return access.rows.filters.map((filter): SourceCondition => {
    const type: CommonType = filter.type === "text" ? "text" : "decimal";
    return {
      kind: "in",
      column: { name: filter.column, type },
      values: filter.values.map((value) => ({ type, value })),
    };
  });
}

/**
 * The conditions of `filters` over the columns of `from`, for a `WHERE`, with their values after those
 * already in `params`. It knows nothing of permissions: the caller compares only columns it can read.
 */
export function conditionsSql(
  filters: readonly SourceCondition[],
  from: string,
  params: QueryParam[],
  dialect: SqlDialect,
): string {
  const writer = new Writer(dialect, { masked: new Set(), hidden: new Set() }, { params }, from);
  const written = filters.map((node) => writer.condition(node)).join(" AND ");
  params.push(...writer.values.slice(params.length));
  return written;
}

/** The author's whole query, with its order and a condition: the rows come out as without it. */
const rowsWhere = (source: CompiledQuery, dialect: SqlDialect, condition: string): string => {
  const { head, body, tail } = asSubquery(source.sql, dialect, true);
  return `${head}SELECT d.*\nFROM (\n${body}\n) AS d\nWHERE ${condition}${tail}`;
};

/**
 * The rows that belong to whoever asks and that meet `filters`, with nothing else. All of them, if no
 * policy limits them and there are no filters.
 */
export function accessibleRows(
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
  filters: readonly SourceCondition[] = [],
): CompiledQuery {
  const writer = new Writer(
    dialect,
    { masked: new Set(access?.masked ?? []), hidden: new Set(access?.hidden ?? []) },
    source,
  );
  const conditions = [
    ...(access === null ? [] : accessConditions(access)).map((node) =>
      writer.condition(node, "policy"),
    ),
    ...filters.map((node) => writer.condition(node)),
  ];
  if (conditions.length === 0) return source;
  return {
    sql: rowsWhere(source, dialect, conditions.join(" AND ")),
    params: writer.values,
    clean: source.clean,
  };
}

/**
 * The rows that meet `filters`, whoever they belong to: the row policies of whoever asks stay for
 * whoever reads them. A column that reaches them empty or hidden does not choose rows.
 */
export function rowsThatMeet(
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
  filters: readonly SourceCondition[],
): CompiledQuery {
  const writer = new Writer(
    dialect,
    { masked: new Set(access?.masked ?? []), hidden: new Set(access?.hidden ?? []) },
    source,
  );
  const conditions = filters.map((node) => writer.condition(node));
  if (conditions.length === 0) return source;
  return {
    sql: rowsWhere(source, dialect, conditions.join(" AND ")),
    params: writer.values,
    clean: source.clean,
  };
}

// ── The row policy in the first read ──────────────────────────────────────────

/** The dataset query with the row policies of whoever asks placed at the source. */
export interface RowPrefilter {
  /** The dataset query without any row: it only says which columns it brings. */
  readonly probe: CompiledQuery;
  /** The filtered query, or `null` if with these columns it cannot be written the same. */
  narrow(columns: readonly ColumnInfo[]): CompiledQuery | null;
}

/**
 * So that rows whoever asks does not receive do not travel to the app (ADR 0226). It does not
 * replace the access gate, which looks again at each row that arrives: it only saves what the gate
 * was going to discard. `null` if there is nothing to filter or the source does not know how to
 * write it.
 */
export function rowPrefilter(
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision,
): RowPrefilter | null {
  if (dialect.grouping === undefined || dialect.parameters.style === "inline") return null;
  if (access.rows.kind !== "filtered") return null;
  // Where filtering outside loses the order the query asks for, the gate filters.
  if (dialect.grouping.filteringLosesOrder && asksForOrder(source.sql, dialect)) return null;
  const { filters } = access.rows;
  const values = filters.reduce((sum, filter) => sum + filter.values.length, 0);
  if (source.params.length + values > maxParamsOf(dialect)) return null;
  return {
    probe: { sql: rowsWhere(source, dialect, "1 = 0"), params: source.params },
    narrow(columns) {
      // A missing, repeated or differently typed column is left for the gate, which explains it.
      const writable = filters.every((filter) => {
        const found = columns.filter((column) => column.name === filter.column);
        return found.length === 1 && COMPARABLE[filter.type].includes(found[0]?.type ?? "binary");
      });
      if (!writable) return null;
      return accessibleRows(source, dialect, access);
    },
  };
}

/**
 * The columns each row of the response brings, in this order:
 * - `rows`: one per field of `fields`.
 * - `groups`: one per key; per measure, one, except `avg`, which brings its sum and its count.
 * - With `top`, at the end, how many rows there were before cutting.
 *
 * A key or a field that arrives empty for whoever asks comes out as null without being read.
 */
export function compilePushdown(
  query: PushdownQuery,
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
): CompiledQuery {
  const compiled = writePushdown(query, source, dialect, access);
  // With the text finished: what the author's query, the formulas and the layers here put.
  const { nestedSelects } = dialect;
  if (nestedSelects !== undefined && nestedSelectsIn(compiled.sql, dialect) > nestedSelects) {
    throw cannotShapeInSource("too_nested");
  }
  return query.select.kind === "groups" ? { ...compiled, whole: true } : compiled;
}

/** A policy over a number the source rounds would leave other rows than the engine. */
export function assertPoliciesFit(
  { floats }: Pick<PushdownQuery, "floats">,
  dialect: SqlDialect,
  access: AccessDecision | null,
): void {
  const policies = access?.rows.kind === "filtered" ? access.rows.filters : [];
  if (dialect.grouping?.textRoundsFloats && policies.some((p) => floats?.includes(p.column))) {
    throw cannotShapeInSource("filter_not_in_source");
  }
}

/**
 * Whether distinct values are counted in two steps (`ordersToCountDistinct`): only of one column, which is what the
 * rows are grouped by first. Measured over real questions (ADR 0479):
 *
 * - With groups it always pays: the source orders by them and by the value, with every other column in tow.
 * - Without groups, only if nothing else is added up: a total for each distinct value is more work than one order.
 *
 * Approximate numbers are added in the order of their rows: in steps the last digit could be another. And a minimum
 * of rows is looked at over the rows themselves.
 */
function countsInSteps(
  { select, minimum }: PushdownQuery,
  dialect: SqlDialect,
  emptyKey: readonly boolean[],
  emptyMeasure: readonly boolean[],
): boolean {
  if (dialect.grouping?.ordersToCountDistinct !== true) return false;
  if (select.kind !== "groups" || minimum !== undefined) return false;
  const read = select.measures.filter((_, at) => emptyMeasure[at] !== true);
  const distinct = read.filter(({ agg }) => agg === "count_distinct");
  if (new Set(distinct.map(({ column }) => column?.name)).size !== 1) return false;
  const added = read.filter(({ agg }) => agg === "sum" || agg === "avg");
  if (added.some(({ column }) => column?.type === "float")) return false;
  return added.length === 0 || emptyKey.includes(false);
}

/** The measures of a group written over what each distinct value of it brings. */
class DistinctSteps {
  /** What is summarized of each distinct value, by its text, with its name. */
  private readonly partial = new Map<string, string>();
  private distinct: string | null = null;

  constructor(
    private readonly dialect: SqlDialect,
    private readonly count: string,
  ) {}

  reads(value: string, total: string, compared: string) {
    return {
      count_rows: () => this.counted("*"),
      count: () => this.counted(value),
      count_distinct: () => {
        this.distinct ??= compared;
        return `${this.count}(u)`;
      },
      sum: () => `SUM(${this.of(`SUM(${total})`)})`,
      min: () => `MIN(${this.of(`MIN(${value})`)})`,
      max: () => `MAX(${this.of(`MAX(${value})`)})`,
    };
  }

  average(total: string, value: string): string {
    return `SUM(${this.of(`SUM(${total})`)}) / NULLIF(${this.counted(value)}, 0)`;
  }

  first(name: string): string {
    return `MIN(${this.of(`MIN(${name})`)})`;
  }

  /** The rows, grouped by the keys (`by` is what separates them) and by the value that is counted. */
  from(projected: string, keys: readonly string[], by: readonly string[]): string {
    const value = this.distinct;
    if (value === null) throw new AppError("internal", "There is no distinct value to count");
    const read = [...this.partial].map(([text, name]) => `${text} AS ${name}`);
    return (
      `(\nSELECT ${[...keys, `${value} AS u`, ...read].join(", ")}\nFROM (\n${projected}\n) AS e\n` +
      `GROUP BY ${[...by, value].join(", ")}\n)`
    );
  }

  private of(text: string): string {
    const name = this.partial.get(text) ?? `q${this.partial.size}`;
    this.partial.set(text, name);
    return name;
  }

  /** Adding counts gives another type, and nothing at all without rows. */
  private counted(what: string): string {
    const type = this.dialect.parameterTypes?.integer ?? "bigint";
    return `CAST(COALESCE(SUM(${this.of(`${this.count}(${what})`)}), 0) AS ${type})`;
  }
}

function writePushdown(
  query: PushdownQuery,
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
): CompiledQuery {
  if (dialect.grouping === undefined || dialect.parameters.style === "inline") {
    throw cannotShapeInSource("source_cannot_group");
  }
  if (query.formulas !== undefined) {
    throw new AppError("internal", "The formulas of this query were not written");
  }
  assertPoliciesFit(query, dialect, access);
  const writer = new Writer(
    dialect,
    { masked: new Set(access?.masked ?? []), hidden: new Set(access?.hidden ?? []) },
    source,
  );
  const { select, keepOrder } = query;
  // Numbering the rows does not follow the query's order in all sources: there, a response that
  // depends on that order cannot be given. Without a requested order, any is good.
  if (keepOrder && dialect.grouping.losesQueryOrder && asksForOrder(source.sql, dialect)) {
    throw cannotShapeInSource("query_order_not_kept");
  }
  // The query's order only matters when the response has to respect it.
  const { head, body: inner, tail } = asSubquery(source.sql, dialect, keepOrder);
  const { countFunction: count = "COUNT", rowNumberOrder, integerTotals } = dialect.grouping;
  const ordering = rowNumberOrder === undefined ? "" : `ORDER BY ${rowNumberOrder}`;

  // The layer that names the author's columns. The values of its placeholders go after `FROM`, in
  // the `WHERE`: also in a dialect with `?` placeholders, the order of the list is that of the
  // text.
  const keys = select.kind === "rows" ? select.fields : select.keys;
  const emptyKey = keys.map((column) => writer.isMasked(column));
  const measures = select.kind === "groups" ? select.measures : [];
  const emptyMeasure = measures.map(
    (measure) => measure.column !== null && writer.isMasked(measure.column),
  );
  const inside: string[] = [];
  keys.forEach((column, at) => {
    if (!emptyKey[at]) inside.push(`${writer.value(column)} AS k${at}`);
    // When grouping, an empty key is only written outside: it separates no group.
    else if (select.kind === "rows") inside.push(`NULL AS k${at}`);
  });
  measures.forEach((measure, at) => {
    // Adding would be over the unrounded value; and the minimum or maximum, MySQL returns them with
    // more digits than the column, which are not those the engine sees.
    const computes = ["sum", "avg", "min", "max"].includes(measure.agg);
    if (computes && measure.column !== null && !emptyMeasure[at] && writer.rounds(measure.column)) {
      throw cannotShapeInSource("measure_not_in_source");
    }
    if (measure.column !== null && !emptyMeasure[at]) {
      inside.push(`${writer.value(measure.column)} AS v${at}`);
    }
  });
  if (keepOrder) inside.push(`ROW_NUMBER() OVER (${ordering}) AS n`);
  // Without columns to read (only rows are counted), the layer needs one all the same.
  const bare = keys.length === 0 && measures.length === 0;
  if (inside.length === 0 || (bare && select.kind === "rows")) inside.push("1 AS one");

  // The values go in the order of the text: in a dialect with `?` placeholders they are recognized
  // by their place.
  const outside = query.exclude === undefined ? null : writer.without(query.exclude);
  const conditions = [
    ...(access === null ? [] : accessConditions(access)).map((node) =>
      writer.condition(node, "policy"),
    ),
    ...query.filters.map((node) => writer.condition(node)),
    ...(outside?.conditions() ?? []),
  ];
  const where = conditions.length === 0 ? "" : `\nWHERE ${conditions.join(" AND ")}`;
  const joined = (outside?.joins ?? []).map((join) => `\n${join}`).join("");
  // The line break before closing the parenthesis: a `--` comment at the end does not take it away.
  const projected = `SELECT ${inside.join(", ")}\nFROM (\n${inner}\n) AS d${joined}${where}`;

  const outputs: string[] = bare ? ["one"] : keys.map((_, at) => `k${at}`);
  const { minimum } = query;
  // With a minimum, the arrival order could follow a value that is not delivered (ADR 0282).
  if (
    minimum !== undefined &&
    (select.kind !== "groups" || !Number.isSafeInteger(minimum.rows) || keepOrder)
  ) {
    throw new AppError("internal", "The minimum of the grouped query is not valid");
  }
  // A column that arrives empty has no values to hide.
  const guarded = new Set((minimum?.values ?? []).filter((at) => emptyMeasure[at] === false));
  const enough = (at: number) => `${count}(v${at}) >= ${minimum?.rows}`;
  /** Zero hides nothing: there is no value behind it. */
  const tooFew = (at: number) => `NOT (${count}(v${at}) = 0 OR ${enough(at)})`;
  const missing = [...guarded].map(tooFew);
  let body = projected;
  if (select.kind === "groups") {
    const chosen = keys.map((_, at) => (emptyKey[at] ? `NULL AS k${at}` : `k${at}`));
    const steps = countsInSteps(query, dialect, emptyKey, emptyMeasure)
      ? new DistinctSteps(dialect, count)
      : null;
    measures.forEach((measure, at) => {
      const value = `v${at}`;
      const type = measure.column?.type ?? "integer";
      const total =
        type === "integer" && integerTotals !== undefined
          ? `CAST(${value} AS ${integerTotals})`
          : value;
      const single = steps?.reads(value, total, comparedSql(dialect, type, value)) ?? {
        count_rows: () => `${count}(*)`,
        count: () => `${count}(${value})`,
        count_distinct: () => `${count}(DISTINCT ${comparedSql(dialect, type, value)})`,
        sum: () => `SUM(${total})`,
        min: () => `MIN(${value})`,
        max: () => `MAX(${value})`,
      };
      // The sum and the count: the engine divides the average, with its same decimals.
      const parts =
        measure.agg === "avg"
          ? [
              ["m", single.sum()],
              ["c", single.count()],
              ["a", steps?.average(total, value) ?? `AVG(${total})`],
            ]
          : [["m", single[measure.agg]()]];
      for (const [prefix, whole] of parts) {
        const expression =
          guarded.has(at) && prefix !== "c" ? `CASE WHEN ${enough(at)} THEN ${whole} END` : whole;
        chosen.push(`${emptyMeasure[at] ? "NULL" : expression} AS ${prefix}${at}`);
        // The source average (`a`) only serves to order.
        if (prefix !== "a") outputs.push(`${prefix}${at}`);
      }
    });
    // Without keys the response is one row, and only an aggregate makes the source give one: with
    // nothing to count, or every measure reading a column that arrives empty, none is written above.
    if (keys.length === 0 && emptyMeasure.every(Boolean)) chosen.push(`${count}(*) AS one`);
    if (keepOrder) chosen.push(`${steps?.first("n") ?? "MIN(n)"} AS n`);
    const groupBy = keys.flatMap(({ type }, at) => {
      if (emptyKey[at]) return [];
      const name = `k${at}`;
      // Where the source joins distinct texts, what separates them goes besides the text, which is the one
      // that comes out.
      return [...new Set([name, comparedSql(dialect, type, name)])];
    });
    // Without keys there is always one row; with keys that all arrive empty, none if there are no
    // rows.
    const having = groupBy.length === 0 && keys.length > 0 ? [`${count}(*) > 0`] : [];
    const below = [`${count}(*) < ${minimum?.rows}`, ...(minimum?.whole ? missing : [])].join(
      " OR ",
    );
    const counts = minimum?.countsBelow === true;
    if (minimum !== undefined && !counts) having.push(`NOT (${below})`);
    const closing =
      (groupBy.length > 0 ? `\nGROUP BY ${groupBy.join(", ")}` : "") +
      (having.length > 0 ? `\nHAVING ${having.join(" AND ")}` : "");
    if (counts) {
      const flags = [
        `CASE WHEN ${below} THEN 1 ELSE 0 END AS b`,
        ...minimum.values.map((at) => {
          const lone = guarded.has(at) ? `NOT (${below}) AND ${tooFew(at)}` : "1 = 0";
          return `CASE WHEN ${lone} THEN 1 ELSE 0 END AS b${at}`;
        }),
      ];
      const sums = ["SUM(b) AS t", ...minimum.values.map((at) => `SUM(b${at}) AS t${at}`)];
      const flagged = `SELECT ${flags.join(", ")}\nFROM (\n${projected}\n) AS p${closing}`;
      return {
        sql: `${head}SELECT ${sums.join(", ")}\nFROM (\n${flagged}\n) AS g${tail}`,
        params: writer.values,
      };
    }
    const grouped =
      steps?.from(
        projected,
        keys.flatMap((_, at) => (emptyKey[at] ? [] : [`k${at}`])),
        groupBy,
      ) ?? `(\n${projected}\n)`;
    body = `SELECT ${chosen.join(", ")}\nFROM ${grouped} AS p${closing}`;
  }

  const order = (query.order ?? []).flatMap(({ output, index, direction }) => {
    const measure = output === "measure" ? measures[index] : undefined;
    const name =
      output === "measure" ? `${measure?.agg === "avg" ? "a" : "m"}${index}` : `k${index}`;
    // Null goes at the end in both directions, as in the shape engine.
    return [`CASE WHEN ${name} IS NULL THEN 1 ELSE 0 END`, `${name} ${direction.toUpperCase()}`];
  });
  // The arrival order only goes into the cut if nothing else is left to break ties.
  const ranking = keepOrder && (query.orderComplete === true || order.length === 0);
  const ranked = [...order, ...(ranking ? ["n"] : [])];
  if (keepOrder) order.push("n");

  const picked = outputs.join(", ");
  if (query.top !== undefined) {
    if (!Number.isSafeInteger(query.top) || query.top < 1 || ranked.length === 0) {
      throw new AppError("internal", "The limit of the grouped query is not valid");
    }
    const sql =
      `${head}SELECT ${picked}, t\nFROM (\nSELECT h.*, RANK() OVER (ORDER BY ${ranked.join(", ")}) AS r\n` +
      `FROM (\nSELECT g.*, ${count}(*) OVER () AS t\nFROM (\n${body}\n) AS g\n) AS h\n) AS i\n` +
      `WHERE r <= ${query.top}\nORDER BY r${keepOrder ? ", n" : ""}${tail}`;
    return { sql, params: writer.values };
  }
  // Without cutting, grouped, only the order the rows came in matters: the engine orders.
  const sorting = select.kind === "rows" ? order : order.filter((one) => one === "n");
  const sorted = sorting.length === 0 ? "" : `\nORDER BY ${sorting.join(", ")}`;
  const sql = `${head}SELECT ${picked}\nFROM (\n${body}\n) AS g${sorted}${tail}`;
  return { sql, params: writer.values };
}
