/**
 * The source query of a fact table: its rows with what they find through the relationships, one column for
 * each piece of data the question or the permissions need (ADR 0237). `compilePushdown` filters it, groups
 * it and applies the policy, as to any dataset: there is no second path that groups at the source.
 *
 * select <columns of l1>, <periods>, <converted amounts> from (<fact table>) left join (<each table
 * reached>) ... left join (<rates>)
 *
 * If some measure is a formula per row (ADR 0251), the permissions and the filters go inside and its
 * calculation outside, behind the dialect's barrier: no formula is calculated over a row that does not
 * belong to whoever asks, or over one the question did not ask for.
 *
 * Every join is `left`: what finds no pair stays "without data" and passes no permission. Each join also
 * brings a mark that says whether the target key repeats, looked at in the same statement: with repeated
 * rows the sum would come out inflated, and then it is not delivered.
 *
 * The column names come from here (`c0`, `w0`, ...) or quoted by the dialect. The texts written in the
 * statement are checked dates and currencies, never a value of the question: those travel as parameters in
 * `compilePushdown`.
 */
import { type CommonType, type QueryParam, quoteIdentifier } from "@mixto/connectors";
import { formulaNotInSource, type SqlFragment, writeFragment } from "@mixto/connectors/formula";
import type { AccessDecision, RowFilter } from "@mixto/core";
import type { DataModelDateKind, DataModelStep } from "@mixto/core/data-model";
import type { CompiledQuery } from "../compile";
import { addDays } from "../dates";
import { formulaValues } from "../formula-source";
import {
  accessibleRows,
  compilePushdown,
  conditionsSql,
  type SourceColumnRef,
  type SourceCondition,
} from "../pushdown";
import type { DayOf, Engine } from "./engine-context";
import { modelError } from "./errors";
import { SummaryMiss, type SummaryPick } from "./summary";
import { dateLiteral, datetimeLiteral, dayStartLiteral, daysBetween } from "./time";

export type Path = readonly DataModelStep[];

export interface Cell {
  readonly alias: string;
  readonly type: CommonType;
  /** Already comes as the connector would deliver it: whoever uses it does not read it again. */
  readonly clean?: true;
}

/** A column of `compilePushdown`, from a cell. */
export const cellRef = ({ alias, type, clean }: Cell): SourceColumnRef => ({
  name: alias,
  type,
  ...(clean === undefined ? {} : { clean }),
});

/** Where a date comes from: a column at the end of a path, or the date of the snapshot. */
export interface DateRef {
  readonly path: Path;
  readonly column: string;
  readonly kind: DataModelDateKind;
}

/** A column a measure reads, seen from the fact table. */
export interface Spot {
  readonly table: string;
  readonly column: string;
  readonly path: Path;
  /**
   * The calendar is not reached through a relationship, but through this date of the fact table.
   */
  readonly day: DateRef | null;
}

/** A mark of the statement: 1 if the key of `name` repeats, 2 if the data changed. */
export interface Flag {
  readonly alias: string;
  readonly name: string;
}

export type Root =
  /**
   * The rows of a table or, with `summary`, those of a summary of it (ADR 0289): each column of the
   * detail the summary brings goes with its name, and what it does not bring cannot be read.
   */
  | { readonly kind: "table"; readonly table: string; readonly summary?: SummaryPick | null }
  /**
   * A table of snapshots. `photo` is the column of its date: each snapshot is a day, or a moment if
   * its detail is by hour. `carry`: the days on which the balance that held is asked for.
   */
  | {
      readonly kind: "snapshot";
      readonly table: string;
      readonly date: string;
      readonly dateKind: DataModelDateKind;
      readonly byHour: boolean;
      readonly key: readonly string[];
      readonly carry: readonly string[] | null;
      /** Without `carry`: only these snapshots, or all with `null`. */
      readonly photos: readonly string[] | null;
      /**
       * Whether repeated keys are looked for, which orders every row. Not to know which snapshots there are: a
       * repeated row does not add a date, and whoever reads the figure looks for them in the ones it uses.
       */
      readonly repeats: boolean;
    }
  /** No table: only a list of days, to know in which period each one falls. */
  | {
      readonly kind: "days";
      readonly table: string;
      readonly date: string;
      readonly days: readonly string[];
    };

export const pathKey = (path: Path): string =>
  path.map((step) => (step.reverse ? `<${step.relation}` : step.relation)).join(">");

/** Two columns are the same if they have the same name and are reached the same way. */
export const spotKey = ({ path, day, column }: Spot): string =>
  JSON.stringify([pathKey(path), day === null ? null : [pathKey(day.path), day.column], column]);

interface Join {
  readonly alias: string;
  readonly table: string;
  readonly step: DataModelStep;
  readonly parent: string;
  /** Column of the table → name with which the join delivers it. */
  readonly columns: Map<string, string>;
}

interface Calendar {
  readonly alias: string;
  readonly date: DateRef;
  /** The day being looked for, if it is not that of the date. */
  readonly placed: DayOf | null;
  readonly columns: Map<string, string>;
}

export interface Conversion {
  /** The date of the rate, as the source's `date`. */
  readonly day: Cell;
  /** The currency of the row. */
  readonly currency: Cell;
  readonly target: string;
  /** The first and last day that may appear in `day`, or `null` if there are no rows. */
  readonly range: readonly [string, string] | null;
}

export interface BuiltSource {
  readonly query: CompiledQuery;
  /** The model's tables `query` reads. */
  readonly tables: ReadonlySet<string>;
  /** The summary it reads instead of the fact table, if it reads one. */
  readonly summary: SummaryPick | null;
  /** What is left to apply over `query`. */
  readonly access: AccessDecision | null;
  readonly filters: readonly SourceCondition[];
  /** What ends up applied: what is already in the text and what is missing. */
  readonly applied: AccessDecision | null;
  readonly flags: readonly Flag[];
}

/** `node` with other columns, or `null` if any of its own has none. */
function withColumns(
  node: SourceCondition,
  other: (name: string) => SourceColumnRef | undefined,
): SourceCondition | null {
  switch (node.kind) {
    case "all":
    case "any": {
      const of = node.of.map((one) => withColumns(one, other));
      const kept = of.filter((one) => one !== null);
      return kept.length < of.length ? null : { kind: node.kind, of: kept };
    }
    case "not": {
      const of = withColumns(node.of, other);
      return of === null ? null : { kind: "not", of };
    }
    default: {
      const column = other(node.column.name);
      return column === undefined ? null : { ...node, column };
    }
  }
}

/** The date columns that in every row passing `node` have one the connector delivers. */
function presentIn(node: SourceCondition): string[] {
  switch (node.kind) {
    case "all":
      return node.of.flatMap(presentIn);
    case "null":
      return node.negated ? [node.column.name] : [];
    case "compare":
    case "in":
      return [node.column.name];
    default:
      return [];
  }
}

export class SourceBuilder {
  private readonly joins = new Map<string, Join>();
  private readonly calendars = new Map<string, Calendar>();
  private readonly cells = new Map<string, { cell: Cell; sql: () => string }>();
  private readonly computedCells: { alias: string; sql: string }[] = [];
  private readonly formulaCells: { cell: Cell; raw: string; value: SqlFragment }[] = [];
  private readonly outerCells: { alias: string; sql: string }[] = [];
  /** The cells that are a date column of the fact table: what is compared with them goes on the column. */
  private readonly ownDates = new Map<string, SourceColumnRef>();
  /** Those that, because of what is asked of them, already have a date the connector delivers. */
  private readonly bounded = new Set<string>();
  /** The columns that are read of the table the question starts from, noted as each one is asked for. */
  private readonly rootColumns = new Set<string>();
  /** Whether a text of the table the question starts from is read. */
  private readsText = false;
  private readonly flags: Flag[] = [];
  private readonly flagged = new Set<string>();
  private readonly filters: RowFilter[] = [];
  private readonly masked: string[] = [];
  private none = false;
  private conversion: Conversion | null = null;
  private count = 0;
  /** The tables the statement reads. */
  private readonly tables = new Set<string>();
  /** The prefix of the own columns: no column of the fact table starts like that. */
  private readonly own: string;
  /**
   * The counts of the summary that are read, by their column, with the name they come out of it
   * with.
   */
  private readonly counts = new Map<string, string>();

  constructor(
    private readonly engine: Engine,
    readonly root: Root,
  ) {
    let own = "mx";
    const names = [...engine.use(root.table).table.columns.keys()];
    while (names.some((name) => name.toLowerCase().startsWith(`${own}_`))) own += "x";
    this.own = own;
  }

  /** The query of a table inside the statement, from which `columns` are read. */
  private embed(table: string, params: QueryParam[], columns: Iterable<string>): string {
    this.tables.add(table);
    return this.engine.embed(table, params, columns);
  }

  private next(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }

  private quoted(column: string): string {
    return quoteIdentifier(this.engine.dialect, column);
  }

  private read(type: CommonType, ref: string): string {
    return this.engine.columnValue(type, ref);
  }

  /** The summary read instead of the fact table, or `null`. */
  get summary(): SummaryPick | null {
    return this.root.kind === "table" ? (this.root.summary ?? null) : null;
  }

  /** The type of a column of the fact table, as it arrives: of a period, a date. */
  private ownType(column: string): CommonType {
    const own = this.summary?.columns.get(column);
    if (own === undefined) return this.engine.columnType(this.root.table, column);
    return own.kind === "same" ? own.type : "date";
  }

  /** A column of the fact table. */
  private readOwn(column: string, alias: string): string {
    const quoted = `${alias}.${this.quoted(column)}`;
    if (this.bounded.has(column)) return quoted;
    const type = this.ownType(column);
    this.readsText ||= type === "text";
    return this.summary === null
      ? this.engine.tableColumn(this.root.table, column, quoted)
      : this.read(type, quoted);
  }

  /**
   * What is read of a column of the fact table, if it comes out of a summary. It has to group by it
   * as is; by its period, only if whoever asks already looked at whether it serves (`periods`).
   */
  private fromSummary(column: string, periods: boolean): void {
    const { summary } = this;
    if (summary === null) return;
    const own = summary.columns.get(column);
    if (own === undefined || (own.kind === "periods" && !periods)) throw new SummaryMiss();
  }

  /** A count the summary brings, by the name of its column in it. */
  summaryCount(column: string): Cell {
    const { summary } = this;
    const type = summary?.summary.columns.find((one) => one.name === column)?.type;
    if (summary === null || type === undefined) throw new SummaryMiss();
    let name = this.counts.get(column);
    if (name === undefined) {
      name = `${this.own}_s${this.counts.size}`;
      this.counts.set(column, name);
    }
    const inside = name;
    return this.cell(JSON.stringify(["summary", column]), type, () =>
      this.read(type, `t0.${inside}`),
    );
  }

  /** The table at the end of a path. */
  tableAt(path: Path): string {
    return path.at(-1)?.to ?? this.root.table;
  }

  // ── Joins ──────────────────────────────────────────────────────────────────────────

  /** Leaves recorded the join of each step of the path. */
  join(path: Path): void {
    for (let length = 1; length <= path.length; length += 1) {
      const prefix = path.slice(0, length);
      const key = pathKey(prefix);
      if (this.joins.has(key)) continue;
      const step = prefix[length - 1] as DataModelStep;
      const parent = prefix.slice(0, -1);
      this.engine.use(step.to);
      this.joins.set(key, {
        alias: this.next("t"),
        table: step.to,
        step,
        parent: pathKey(parent),
        columns: new Map(),
      });
      const relation = this.engine.prepared.model.relations[step.relation];
      if (relation === undefined) throw modelError("unknown_name", { name: step.relation });
      // What the join compares on the side of the one it comes from has to come out of it.
      for (const pair of relation.on) this.reference(parent, step.reverse ? pair.to : pair.from);
      const { validity } = relation;
      if (validity !== undefined) {
        if (!step.reverse) this.reference(parent, validity.at.column);
        else {
          this.reference(parent, validity.since);
          this.reference(parent, validity.until);
        }
      }
    }
  }

  /** How a column is named from the join that uses it. */
  private reference(path: Path, column: string): () => string {
    if (path.length === 0) {
      const { root } = this;
      if (root.kind === "days") {
        if (column !== root.date) throw modelError("unknown_name", { name: column });
        return () => `t0.${this.own}_day`;
      }
      // With `carry`, the date of the row is the day asked for, not that of its last change.
      if (root.kind === "snapshot" && root.carry !== null && column === root.date) {
        return () => `t0.${this.own}_asof`;
      }
      this.fromSummary(column, false);
      this.rootColumns.add(column);
      return () => this.readOwn(column, "t0");
    }
    this.join(path);
    const join = this.joins.get(pathKey(path)) as Join;
    let name = join.columns.get(column);
    if (name === undefined) {
      name = this.next("j");
      join.columns.set(column, name);
    }
    const found = name;
    return () => `${join.alias}.${found}`;
  }

  private cell(key: string, type: CommonType, sql: () => string): Cell {
    let known = this.cells.get(key);
    if (known === undefined) {
      known = { cell: { alias: this.next("c"), type, clean: true }, sql };
      this.cells.set(key, known);
    }
    return known.cell;
  }

  /**
   * A column of the table at the end of the path, read as the connector would deliver it. `periods`:
   * if it comes out of a summary, it may be the period it falls in (whoever asks already looked at
   * whether it serves).
   */
  column(path: Path, column: string, periods = false): Cell {
    const table = this.tableAt(path);
    const { root } = this;
    if (
      path.length === 0 &&
      root.kind === "snapshot" &&
      root.carry !== null &&
      column === root.date
    ) {
      return this.photo();
    }
    let sql: () => string;
    if (path.length === 0 && this.summary !== null) {
      this.fromSummary(column, periods);
      sql = () => this.readOwn(column, "t0");
    } else sql = this.reference(path, column);
    // With `days`, the only column is the day: a date, whatever the table's.
    const type =
      path.length === 0 && root.kind === "days"
        ? "date"
        : path.length === 0
          ? this.ownType(column)
          : this.engine.columnType(table, column);
    const cell = this.cell(JSON.stringify([pathKey(path), column]), type, sql);
    // Of a snapshot, only its date: by any other, looking for repeated keys would look at fewer
    // rows.
    const own = root.kind === "table" || (this.photoIsColumn() && column === root.date);
    if (path.length === 0 && own && (type === "date" || type === "datetime")) {
      this.ownDates.set(cell.alias, { name: column, type });
    }
    return cell;
  }

  /** The column a measure reads. */
  at({ path, day, column }: Spot): Cell {
    return day === null ? this.column(path, column) : this.calendar(day).column(column);
  }

  /** The date of the row's snapshot: its day, or its moment if the snapshot is by hour. */
  photo(): Cell {
    const { root } = this;
    if (root.kind !== "snapshot") throw modelError("unknown_name", { name: root.table });
    const name = root.carry === null ? `${this.own}_photo` : `${this.own}_asof`;
    const type = this.photoType();
    const cell = this.cell("photo", type, () => `t0.${name}`);
    if (this.photoIsColumn()) this.ownDates.set(cell.alias, { name: root.date, type });
    return cell;
  }

  /** Whether the snapshot date is the column as is, and not the day its moment falls on. */
  private photoIsColumn(): boolean {
    const { root } = this;
    return (
      root.kind === "snapshot" &&
      root.carry === null &&
      this.photoType() === this.engine.columnType(root.table, root.date)
    );
  }

  private photoType(): CommonType {
    const { root } = this;
    return root.kind === "snapshot" && root.byHour && root.carry === null
      ? this.engine.columnType(root.table, root.date)
      : "date";
  }

  /**
   * The day of a date in the model's calendar, and the columns of that day. `placed`: in the other period of
   * a comparison, the day it is compared with and not its own.
   */
  calendar(date: DateRef, placed: DayOf | null = null): { column: (column: string) => Cell } {
    const spec = this.engine.prepared.model.time?.calendar;
    if (spec === undefined) throw modelError("unknown_name", { name: "calendar" });
    const key = JSON.stringify([pathKey(date.path), date.column, placed !== null]);
    let found = this.calendars.get(key);
    if (found === undefined) {
      this.engine.use(spec.table);
      found = { alias: this.next("k"), date, placed, columns: new Map() };
      this.calendars.set(key, found);
      this.reference(date.path, date.column);
    }
    const calendar = found;
    return {
      column: (column) => {
        let name = calendar.columns.get(column);
        if (name === undefined) {
          name = this.next("j");
          calendar.columns.set(column, name);
        }
        const inside = name;
        return this.cell(
          JSON.stringify(["calendar", key, column]),
          this.engine.columnType(spec.table, column),
          () => `${calendar.alias}.${inside}`,
        );
      },
    };
  }

  // ── Permissions ─────────────────────────────────────────────────────────────────────────

  /** The rows of the table at the end of the path that belong to whoever asks. */
  restrict(path: Path, filters: readonly RowFilter[]): void {
    for (const filter of filters) {
      const { alias } = this.column(path, filter.column);
      this.filters.push({ ...filter, column: alias });
    }
  }

  restrictCalendar(
    date: DateRef,
    filters: readonly RowFilter[],
    placed: DayOf | null = null,
  ): void {
    const calendar = this.calendar(date, placed);
    for (const filter of filters) {
      const { alias } = calendar.column(filter.column);
      this.filters.push({ ...filter, column: alias });
    }
  }

  restrictAll(): void {
    this.none = true;
  }

  /** A column that arrives empty for whoever asks: it is not read. */
  empty(type: CommonType): Cell {
    const alias = this.next("x");
    this.masked.push(alias);
    return { alias, type };
  }

  // ── Calculated columns ──────────────────────────────────────────────────────────────

  /** A calculation over the already read columns (a period, a currency). */
  compute(type: CommonType, sql: string): Cell {
    const alias = this.next("e");
    this.computedCells.push({ alias, sql });
    // Comes out of already read columns and dates written here. A text still has to be compared
    // exactly.
    return type === "text" ? { alias, type } : { alias, type, clean: true };
  }

  flag(name: string, condition: string, value: 1 | 2): void {
    const key = JSON.stringify([name, condition, value]);
    if (this.flagged.has(key)) return;
    this.flagged.add(key);
    const { alias } = this.compute("integer", `CASE WHEN ${condition} THEN ${value} ELSE 0 END`);
    this.flags.push({ alias, name });
  }

  /** How a formula per row names an already read column. */
  inFormula(cell: Cell): string {
    return `l3.${cell.alias}`;
  }

  /** A formula per row: only over the rows that are left. Name its columns with `inFormula`. */
  formula(type: CommonType, value: SqlFragment): Cell {
    const cell: Cell = { alias: this.next("f"), type, clean: true };
    this.formulaCells.push({ cell, raw: this.next("w"), value });
    return cell;
  }

  /**
   * A calculation per row that looks at the rates or the result of a formula: it goes in the last
   * layer.
   */
  outer(type: CommonType, sql: string): Cell {
    const alias = this.next("r");
    this.outerCells.push({ alias, sql });
    return { alias, type };
  }

  // ── Currency conversion ─────────────────────────────────────────────────────────────

  /**
   * The rate of each row: that of its date, or the earlier one within the model's term. Returns how
   * the converted amount is written, whether the rate is missing and whether an earlier one was
   * used.
   */
  convert(conversion: Conversion): {
    readonly amount: (input: Cell) => string;
    readonly missing: string;
    readonly fallback: string;
  } {
    const rates = this.engine.prepared.model.rates;
    this.conversion = conversion;
    const { day, currency, target } = conversion;
    const code = (value: string) => {
      if (!/^[A-Z]{3}$/.test(value)) throw modelError("unknown_name", { name: "currency" });
      return `'${value}'`;
    };
    const wanted = code(target);
    // Without rates in the model, only what is already in the requested currency is good.
    if (rates === undefined) {
      const own = currency.alias;
      return {
        amount: (input) => `CASE WHEN ${own} = ${wanted} THEN ${input.alias} END`,
        missing: `(${own} IS NOT NULL AND ${own} <> ${wanted})`,
        fallback: "(1 = 0)",
      };
    }
    const base = code(rates.baseCurrency);
    const exact = this.engine.dialect.parameterTypes?.decimal ?? "decimal";
    const own = currency.alias;
    const needsSource = `${own} <> ${base}`;
    const needsTarget = target !== rates.baseCurrency;
    const hasRates = conversion.range !== null;
    const from = hasRates ? "rf.v" : "NULL";
    const to = hasRates ? "rt.v" : "NULL";
    const missing =
      `(${own} IS NOT NULL AND ${own} <> ${wanted} AND ` +
      `((${needsSource} AND ${from} IS NULL)${needsTarget ? ` OR ${to} IS NULL` : ""}))`;
    const older = hasRates
      ? [
          `(${needsSource} AND rf.rd <> ${day.alias})`,
          ...(needsTarget ? [`rt.rd <> ${day.alias}`] : []),
        ]
      : [];
    const fallback =
      older.length === 0
        ? "(1 = 0)"
        : `(${own} IS NOT NULL AND ${own} <> ${wanted} AND NOT ${missing} AND (${older.join(" OR ")}))`;
    return {
      amount: (input) => {
        const value = `CAST(${input.alias} AS ${exact})`;
        const up = `CASE WHEN ${own} = ${base} THEN 1 ELSE CAST(${from} AS ${exact}) END`;
        const down = needsTarget ? ` / CAST(${to} AS ${exact})` : "";
        return (
          `CASE WHEN ${own} IS NULL THEN NULL WHEN ${own} = ${wanted} THEN ${value} ` +
          `WHEN ${missing} THEN NULL ELSE ${value} * (${up})${down} END`
        );
      },
      missing,
      fallback,
    };
  }

  /** The rates that hold for each day: one per currency, and whether that day is repeated. */
  private async ratesTable(params: QueryParam[], conversion: Conversion): Promise<string> {
    const rates = this.engine.prepared.model.rates;
    if (rates === undefined || conversion.range === null) {
      throw modelError("unknown_name", { name: "rates" });
    }
    const { dialect } = this.engine;
    const { table, place } = this.engine.use(rates.table);
    this.tables.add(rates.table);
    const [first, last] = conversion.range;
    const oldest = addDays(first, -rates.maxAgeDays);
    const dateType = this.engine.columnType(rates.table, rates.dateColumn);
    if (dateType === "datetime") {
      await this.engine.dateRange(rates.table, rates.dateColumn, rates.dateKind);
    }
    const fields: SourceColumnRef[] = [
      rates.dateColumn,
      rates.currencyColumn,
      rates.valueColumn,
    ].map((name) => ({ name, type: this.engine.columnType(rates.table, name) }));
    const names = fields.map((field) => this.quoted(field.name));
    let source: string;
    // The policy of the rates dataset holds here too: its forbidden rows do not convert.
    if (table.decision !== null) {
      const { rows } = table.decision;
      const policies = rows.kind === "filtered" ? rows.filters.map((one) => one.column) : [];
      const read = new Set([...fields.map((field) => field.name), ...policies]);
      const compiled = place.compile(params.length + 1, rates.table, read);
      const wrapped = compilePushdown(
        { filters: [], select: { kind: "rows", fields }, keepOrder: false },
        { ...compiled, params: [...params, ...compiled.params] },
        dialect,
        table.decision,
      );
      params.splice(0, params.length, ...wrapped.params);
      names.splice(0, names.length, "k0", "k1", "k2");
      source = `(\n${wrapped.sql}\n)`;
    } else {
      source = this.embed(
        rates.table,
        params,
        fields.map((field) => field.name),
      );
    }
    const [dateRef = "", currencyRef = "", valueRef = ""] = names.map((name) => `x.${name}`);
    const rowDate = this.read(dateType, dateRef);
    let day = rowDate;
    let among = "";
    if (dateType === "datetime" && rates.dateKind === "local") {
      day = `CAST(${rowDate} AS ${dialect.parameterTypes?.date ?? "date"})`;
    } else if (dateType === "datetime") {
      // Without a tree: each day with its start and end in the model's zone.
      const rows = daysBetween(oldest, last).map((one) => {
        const start = dayStartLiteral(dialect, one, "instant", this.engine.zone);
        const end = dayStartLiteral(dialect, addDays(one, 1), "instant", this.engine.zone);
        return `(${dateLiteral(dialect, one)}, ${start}, ${end})`;
      });
      day = "q.d";
      among = `\nJOIN (VALUES ${rows.join(", ")}) AS q(d, f, u) ON ${rowDate} >= q.f AND ${rowDate} < q.u`;
    }
    const read =
      `SELECT ${day} AS rd, ${this.read(fields[1]?.type ?? "text", currencyRef)} AS c, ` +
      `${this.read(fields[2]?.type ?? "decimal", valueRef)} AS v\nFROM ${source} AS x${among}`;
    const counted =
      `SELECT rd, c, v, CASE WHEN COUNT(*) OVER (PARTITION BY rd, c) > 1 THEN 1 ELSE 0 END AS p\n` +
      `FROM (\n${read}\n) AS y`;
    const wanted = daysBetween(first, last).map(
      (one) =>
        `(${dateLiteral(dialect, one)}, ${dateLiteral(dialect, addDays(one, -rates.maxAgeDays))})`,
    );
    const ranked =
      `SELECT q.d, r.c, r.v, r.p, r.rd, ` +
      `ROW_NUMBER() OVER (PARTITION BY q.d, r.c ORDER BY r.rd DESC) AS n\n` +
      `FROM (VALUES ${wanted.join(", ")}) AS q(d, o)\n` +
      // A rate that is not positive converts nothing: it counts as missing.
      `JOIN (\n${counted}\n) AS r ON r.rd <= q.d AND r.rd >= q.o AND r.v > 0 AND r.c IS NOT NULL`;
    return `(\nSELECT d, c, v, p, rd\nFROM (\n${ranked}\n) AS z WHERE n = 1\n)`;
  }

  // ── The text ─────────────────────────────────────────────────────────────────────────

  /**
   * `compared`: what is compared with the date columns of the table, where the source can use its index. What it
   * gives receives whether each column of the table is calculated only once (`readsOnce`).
   */
  private rootSql(
    params: QueryParam[],
    days: DayOf | null,
    compared: readonly SourceCondition[],
  ): (once: boolean) => string {
    const { root, engine, own } = this;
    const { dialect } = engine;
    const list = (all: readonly string[]) =>
      all.map((day) => `(${dateLiteral(dialect, day)})`).join(", ");
    if (root.kind === "days") {
      return () => `(VALUES ${list(root.days)}) AS t0(${own}_day)`;
    }
    const source =
      root.kind === "table" && root.summary
        ? this.summarySql(root.table, root.summary, params)
        : this.embed(root.table, params, [
            ...this.rootColumns,
            ...(root.kind === "snapshot" ? [root.date, ...root.key] : []),
          ]);
    const where = compared.length === 0 ? [] : [conditionsSql(compared, "x", params, dialect)];
    if (root.kind === "table") {
      const only = where.length === 0 ? "" : `\nWHERE ${where.join(" AND ")}`;
      const rows = `SELECT x.*\nFROM ${source} AS x${only}`;
      return (once) => {
        if (once) return `(\n${this.closed(rows)}\n) AS t0`;
        return only === "" ? `${source} AS t0` : `(\n${rows}\n) AS t0`;
      };
    }

    // All the chosen snapshots, and only those: looking for repeats looks at each snapshot on its
    // own side.
    const picked = root.carry === null && this.photoIsColumn() ? root.photos : null;
    if (picked !== null) {
      where.push(this.amongPhotos(`x.${this.quoted(root.date)}`, picked));
      if (picked.length > 0) this.bounded.add(root.date);
    }
    const kept = where.length === 0 ? "" : `\nWHERE ${where.join(" AND ")}`;
    const read = (column: string, alias: string) => this.readOwn(column, alias);
    const moment = read(root.date, "x");
    const hourly = root.byHour && root.carry === null;
    const placed = hourly || days === null ? { value: moment, outside: null } : days(moment);
    const key = root.key.map((column) => read(column, "y")).join(", ");
    const photo = `y.${own}_day`;
    const stale = `y.${own}_out = 1`;
    const inner =
      `SELECT x.*, ${placed.value} AS ${own}_day, ` +
      `CASE WHEN ${placed.outside ?? "1 = 0"} THEN 1 ELSE 0 END AS ${own}_out\nFROM ${source} AS x${kept}`;
    const repeated = root.repeats ? `COUNT(*) OVER (PARTITION BY ${key}, ${photo}) > 1` : "1 = 0";
    if (root.carry === null) {
      let dated =
        `SELECT y.*, ${photo} AS ${own}_photo, ` +
        `CASE WHEN ${stale} THEN 2 WHEN ${repeated} THEN 1 ELSE 0 END AS ${own}_dup\n` +
        `FROM (\n${inner}\n) AS y`;
      // After looking for repeats, which look at all the rows.
      if (root.photos !== null && picked === null) {
        const among = this.amongPhotos(`f.${own}_photo`, root.photos);
        dated = `SELECT f.*\nFROM (\n${dated}\n) AS f WHERE ${among}`;
      }
      return () => `(\n${dated}\n) AS t0`;
    }
    // Each row holds from its day until the next change of its key.
    const carried = list(root.carry);
    const changes =
      `SELECT y.*, LEAD(${photo}) OVER (PARTITION BY ${key} ORDER BY ${photo}) AS ${own}_next, ` +
      `CASE WHEN ${repeated} THEN 1 ELSE 0 END AS ${own}_dup\n` +
      `FROM (\n${inner}\n) AS y WHERE y.${own}_day IS NOT NULL`;
    return () =>
      `(\nSELECT z.*, s.d AS ${own}_asof\nFROM (\n${changes}\n) AS z\n` +
      `JOIN (VALUES ${carried}) AS s(d) ON z.${own}_day <= s.d AND ` +
      `(z.${own}_next IS NULL OR z.${own}_next > s.d)\n) AS t0`;
  }

  /** A query the source does not merge with the one that wraps it (`barrier`). */
  private closed(inner: string): string {
    const barrier = this.engine.dialect.formulas?.barrier;
    if (barrier === undefined) throw formulaNotInSource("barrier");
    return barrier.replaceAll("{0}", () => inner);
  }

  /**
   * Whether the columns of the table are calculated before anything else names them. A text is named by what reads
   * it, by its join and by what groups by it. With a condition outside the dates it is not done: closing the query
   * would hide from the source the index that finds those rows.
   */
  private readsOnce(filters: readonly SourceCondition[]): boolean {
    const { grouping, formulas } = this.engine.dialect;
    return (
      grouping?.repeatsExpressions === true &&
      formulas?.barrier !== undefined &&
      this.readsText &&
      !this.none &&
      filters.length === 0 &&
      this.filters.length === 0
    );
  }

  /**
   * The rows of the summary with the names of the detail: each column it groups by with that of the
   * detail column it brings, and each count that is read with one of its own. The rest does not
   * come out.
   */
  private summarySql(table: string, pick: SummaryPick, params: QueryParam[]): string {
    const read = (column: string) => `s.${this.quoted(column)}`;
    const columns = [...pick.columns].map(
      ([detail, own]) => `${read(own.column)} AS ${this.quoted(detail)}`,
    );
    const counts = [...this.counts].map(([column, name]) => `${read(column)} AS ${name}`);
    const source = this.engine.embedSummary(pick, table, params, [
      ...[...pick.columns.values()].map((own) => own.column),
      ...this.counts.keys(),
    ]);
    return `(\nSELECT ${[...columns, ...counts].join(", ")}\nFROM ${source} AS s\n)`;
  }

  private amongPhotos(photo: string, photos: readonly string[]): string {
    if (photos.length === 0) return "1 = 0";
    const { dialect } = this.engine;
    const type = this.photoType();
    const chosen = photos.map((one) =>
      type === "date" ? dateLiteral(dialect, one) : datetimeLiteral(dialect, one),
    );
    return `${photo} IN (${chosen.join(", ")})`;
  }

  private async joinSql(
    join: Join,
    params: QueryParam[],
  ): Promise<{ sql: string; flag: string; outside: readonly string[] }> {
    const { engine } = this;
    const relation = engine.prepared.model.relations[join.step.relation];
    if (relation === undefined) throw modelError("unknown_name", { name: join.step.relation });
    const { reverse } = join.step;
    const parent = join.parent === "" ? [] : this.pathOf(join.parent);
    const read = (column: string) =>
      engine.tableColumn(join.table, column, `x.${this.quoted(column)}`);
    const keys = relation.on.map((pair) => (reverse ? pair.from : pair.to));
    // The key columns come out of the join even if no one else asks for them.
    for (const column of keys) {
      if (!join.columns.has(column)) join.columns.set(column, this.next("j"));
    }
    const nears = relation.on.map((pair) =>
      this.reference(parent, reverse ? pair.to : pair.from)(),
    );
    const on = keys.map((column, i) => `${nears[i]} = ${join.alias}.${join.columns.get(column)}`);

    const { validity } = relation;
    const bounds: string[] = [];
    /** Conditions of "the data changed" looked at outside the join. */
    const outside: string[] = [];
    let kept = "";
    let overlap: ((keyList: string) => string) | null = null;
    if (validity !== undefined) {
      const owner = reverse ? this.tableAt(parent) : join.table;
      const moving = reverse ? join.table : this.tableAt(parent);
      const instants = validity.kind === "instant" && validity.at.kind === "instant";
      const dayFor = async (
        table: string,
        column: string,
        kind: DataModelDateKind,
      ): Promise<DayOf> => {
        // Two instants are compared as they are: there is no need to place each one on its day.
        if (!instants) return engine.dayOf(table, column, kind);
        await engine.checkKind(table, column, kind);
        return (ref) => ({ value: ref, outside: null });
      };
      const since = await dayFor(owner, validity.since, validity.kind);
      const until = await dayFor(owner, validity.until, validity.kind);
      const at = await dayFor(moving, validity.at.column, validity.at.kind);
      if (!reverse) {
        const from = since(read(validity.since));
        const to = until(read(validity.until));
        bounds.push(`${from.value} AS s`, `${to.value} AS u`);
        bounds.push(
          `CASE WHEN ${[from.outside, to.outside].filter(Boolean).join(" OR ") || "1 = 0"} THEN 1 ELSE 0 END AS o`,
        );
        const placed = at(this.reference(parent, validity.at.column)());
        if (placed.outside !== null) outside.push(placed.outside);
        const moment = placed.value;
        on.push(
          `${join.alias}.s <= ${moment}`,
          `(${join.alias}.u IS NULL OR ${join.alias}.u >= ${moment})`,
        );
        kept = "\nWHERE o = 1 OR (s IS NOT NULL AND (u IS NULL OR u >= s))";
        overlap = (keyList) => {
          const open = engine.dialect.parameterTypes?.date ?? "date";
          const far = instants
            ? `CAST('9999-12-31T23:59:59Z' AS ${engine.dialect.parameterTypes?.instant ?? "timestamp with time zone"})`
            : `CAST('9999-12-31' AS ${open})`;
          const end = `COALESCE(u, ${far})`;
          const window = `OVER (PARTITION BY ${keyList} ORDER BY s ROWS BETWEEN`;
          return (
            `CASE WHEN MAX(o) OVER () = 1 THEN 2 ` +
            `WHEN MAX(${end}) ${window} UNBOUNDED PRECEDING AND 1 PRECEDING) >= s ` +
            `OR MIN(s) ${window} 1 FOLLOWING AND UNBOUNDED FOLLOWING) <= ${end} THEN 1 ELSE 0 END`
          );
        };
      } else {
        const from = since(this.reference(parent, validity.since)());
        const to = until(this.reference(parent, validity.until)());
        for (const one of [from, to]) if (one.outside !== null) outside.push(one.outside);
        const moment = at(read(validity.at.column));
        bounds.push(
          `${moment.value} AS a`,
          `CASE WHEN ${moment.outside ?? "1 = 0"} THEN 1 ELSE 0 END AS o`,
        );
        // A row that was left out of the range joins all the same, so that its mark is seen.
        on.push(
          `(${join.alias}.o = 1 OR (${from.value} <= ${join.alias}.a AND ` +
            `(${to.value} IS NULL OR ${to.value} >= ${join.alias}.a)))`,
        );
        overlap = (keyList) =>
          `CASE WHEN o = 1 THEN 2 ` +
          `WHEN COUNT(*) OVER (PARTITION BY ${keyList}) > 1 THEN 1 ELSE 0 END`;
      }
    }

    const selected = [...join.columns].map(([column, name]) => `${read(column)} AS ${name}`);
    const since = validity === undefined || reverse ? [] : [validity.since, validity.until];
    const moment = validity === undefined || !reverse ? [] : [validity.at.column];
    const source = this.embed(join.table, params, [...join.columns.keys(), ...since, ...moment]);
    const inner = `SELECT ${[...selected, ...bounds].join(", ")}\nFROM ${source} AS x`;
    const keyNames = new Set(keys.map((column) => join.columns.get(column) ?? ""));
    const names = [...join.columns.values()];
    const flag = this.next("p");
    const joinedTo = (table: string) => ({
      sql: `\nLEFT JOIN ${table} AS ${join.alias} ON ${on.join(" AND ")}`,
      flag,
      outside,
    });
    if (overlap === null) {
      const rest = names.filter((name) => !keyNames.has(name));
      return joinedTo(this.markedSql(inner, [...keyNames], rest));
    }
    const dates = reverse ? ["a", "o"] : ["s", "u"];
    return joinedTo(
      `(\nSELECT ${[...names, ...dates].join(", ")}, ${overlap([...keyNames].join(", "))} AS p\n` +
        `FROM (\n${inner}\n) AS y${kept}\n)`,
    );
  }

  /**
   * The rows of a joined table with `p`: 1 where the key is repeated. By a window or, where the source shares the
   * query out only without one (`anyInGroup`), by grouping them: a key with a single row is still that row. Both
   * read the table once.
   */
  private markedSql(rows: string, keys: readonly string[], rest: readonly string[]): string {
    const any = this.engine.dialect.grouping?.anyInGroup;
    const key = keys.join(", ");
    if (any === undefined) {
      const repeated = `CASE WHEN COUNT(*) OVER (PARTITION BY ${key}) > 1 THEN 1 ELSE 0 END AS p`;
      return `(\nSELECT ${[...keys, ...rest, repeated].join(", ")}\nFROM (\n${rows}\n) AS y\n)`;
    }
    const one = rest.map((name) => `${any.replaceAll("{x}", () => `y.${name}`)} AS ${name}`);
    const repeated = "CASE WHEN COUNT(*) > 1 THEN 1 ELSE 0 END AS p";
    return (
      `(\nSELECT ${[...keys, ...one, repeated].join(", ")}\nFROM (\n${rows}\n) AS y\n` +
      `GROUP BY ${key}\n)`
    );
  }

  private pathOf(key: string): Path {
    const steps: DataModelStep[] = [];
    let at = this.joins.get(key);
    while (at !== undefined) {
      steps.unshift(at.step);
      at = this.joins.get(at.parent);
    }
    return steps;
  }

  private async calendarSql(calendar: Calendar, params: QueryParam[]) {
    const { engine } = this;
    const spec = engine.prepared.model.time?.calendar;
    if (spec === undefined) throw modelError("unknown_name", { name: "calendar" });
    const { date } = calendar;
    const table = this.tableAt(date.path);
    let moment = this.reference(date.path, date.column)();
    let day: DayOf;
    const { root } = this;
    const own = date.path.length === 0 && root.kind === "snapshot" && date.column === root.date;
    if (own && !(root.byHour && root.carry === null)) {
      moment = `t0.${this.own}_${root.carry === null ? "photo" : "asof"}`;
      day = (ref) => ({ value: ref, outside: null });
    } else if (root.kind === "days" && date.path.length === 0) {
      day = (ref) => ({ value: ref, outside: null });
    } else day = await engine.dayOf(table, date.column, date.kind);
    const placed = (calendar.placed ?? day)(moment);
    const read = (column: string) =>
      engine.tableColumn(spec.table, column, `x.${this.quoted(column)}`);
    const selected = [...calendar.columns].map(([column, name]) => `${read(column)} AS ${name}`);
    const source = this.embed(spec.table, params, [spec.dayColumn, ...calendar.columns.keys()]);
    const keyed = read(spec.dayColumn);
    const rows = `SELECT ${[`${keyed} AS d`, ...selected].join(", ")}\nFROM ${source} AS x`;
    const table2 = this.markedSql(rows, ["d"], [...calendar.columns.values()]);
    const sql = `\nLEFT JOIN ${table2} AS ${calendar.alias} ON ${calendar.alias}.d = ${placed.value}`;
    return { sql, outside: placed.outside };
  }

  /** `asked`: what the question leaves out. */
  async build(asked: readonly SourceCondition[] = []): Promise<BuiltSource> {
    const { engine, root } = this;
    // What is compared with a date of the table goes next to the table. The rest, where always.
    const own: SourceCondition[] = [];
    const filters: SourceCondition[] = [];
    for (const one of asked) {
      const moved = withColumns(one, (name) => this.ownDates.get(name));
      if (moved === null) filters.push(one);
      else own.push(moved);
    }
    for (const column of own.flatMap(presentIn)) this.bounded.add(column);
    const params: QueryParam[] = [];
    const flags: Flag[] = [...this.flags];
    let rootDays: DayOf | null = null;
    if (root.kind === "snapshot" && !(root.byHour && root.carry === null)) {
      rootDays = await engine.dayOf(root.table, root.date, root.dateKind);
    }
    const start = this.rootSql(params, rootDays, own);
    let from = "";
    const marks: string[] = [];
    if (root.kind === "snapshot") {
      const alias = this.next("p");
      marks.push(`t0.${this.own}_dup AS ${alias}`);
      flags.push({ alias, name: root.table });
    }
    // In the order they were recorded: each one names only the earlier ones.
    for (const join of this.joins.values()) {
      const { sql, flag, outside } = await this.joinSql(join, params);
      from += sql;
      marks.push(`${join.alias}.p AS ${flag}`);
      flags.push({ alias: flag, name: join.step.relation });
      for (const condition of outside) {
        const stale = this.next("p");
        marks.push(`CASE WHEN ${condition} THEN 2 ELSE 0 END AS ${stale}`);
        flags.push({ alias: stale, name: join.step.relation });
      }
    }
    for (const calendar of this.calendars.values()) {
      const { sql, outside } = await this.calendarSql(calendar, params);
      from += sql;
      const flag = this.next("p");
      marks.push(`${calendar.alias}.p AS ${flag}`);
      flags.push({ alias: flag, name: engine.prepared.model.time?.calendar?.table ?? "calendar" });
      if (outside !== null) {
        const stale = this.next("p");
        marks.push(`CASE WHEN ${outside} THEN 2 ELSE 0 END AS ${stale}`);
        flags.push({ alias: stale, name: "calendar" });
      }
    }
    const columns = [...this.cells.values()].map(({ cell, sql }) => `${sql()} AS ${cell.alias}`);
    const first = [...columns, ...marks];
    let sql = `SELECT ${first.length === 0 ? "1 AS one" : first.join(", ")}\nFROM ${start(this.readsOnce(filters))}${from}`;
    if (this.computedCells.length > 0) {
      const computed = this.computedCells.map(({ alias, sql: one }) => `${one} AS ${alias}`);
      sql = `SELECT l1.*, ${computed.join(", ")}\nFROM (\n${sql}\n) AS l1`;
    }
    const access: AccessDecision | null =
      !this.none && this.filters.length === 0 && this.masked.length === 0
        ? null
        : {
            rows: this.none
              ? { kind: "none" }
              : this.filters.length === 0
                ? { kind: "all" }
                : { kind: "filtered", filters: this.filters },
            masked: this.masked,
            hidden: [],
            required: [],
            compared: [],
          };
    const formulas = this.formulaCells.length > 0;
    if (formulas) {
      const { dialect } = engine;
      // The policy of each table already went through the gate (`Engine.use`): here it is only
      // written.
      const rows = accessibleRows({ sql, params }, dialect, access, filters);
      const { write, params: all } = formulaValues(dialect, rows.params);
      const calculated: string[] = [];
      const read: string[] = [];
      for (const { cell, raw, value } of this.formulaCells) {
        const written = writeFragment(value, write);
        const float = dialect.parameterTypes?.float ?? "double precision";
        const quoted = `l4.${raw}`;
        if (cell.type === "float") {
          // It is already double precision: writing it and reading it again would give the same
          // number.
          calculated.push(`CAST(${written} AS ${float}) AS ${raw}`);
          read.push(`CASE WHEN ${quoted} - ${quoted} = 0 THEN ${quoted} END AS ${cell.alias}`);
        } else {
          calculated.push(`${written} AS ${raw}`);
          read.push(`${this.read(cell.type, quoted)} AS ${cell.alias}`);
        }
      }
      const once = `SELECT l3.*, ${calculated.join(", ")}\nFROM (\n${this.closed(rows.sql)}\n) AS l3`;
      // The second barrier is so that each formula is calculated once per row, and not in each place
      // that uses its result.
      sql = `SELECT l4.*, ${read.join(", ")}\nFROM (\n${this.closed(once)}\n) AS l4`;
      params.splice(0, params.length, ...all());
    }
    if (this.outerCells.length > 0) {
      const outer = this.outerCells.map(({ alias, sql: one }) => `${one} AS ${alias}`);
      let joins = "";
      const { conversion } = this;
      const rates = engine.prepared.model.rates;
      if (rates !== undefined && conversion !== null && conversion.range !== null) {
        const one = `l2.${conversion.day.alias}`;
        const source = await this.ratesTable(params, conversion);
        joins += `\nLEFT JOIN ${source} AS rf ON rf.d = ${one} AND rf.c = l2.${conversion.currency.alias}`;
        flags.push(this.ratesFlag(outer, "rf", rates.table));
        if (conversion.target !== rates.baseCurrency) {
          const again = await this.ratesTable(params, conversion);
          joins += `\nLEFT JOIN ${again} AS rt ON rt.d = ${one} AND rt.c = '${conversion.target}'`;
          flags.push(this.ratesFlag(outer, "rt", rates.table));
        }
      }
      sql = `SELECT l2.*, ${outer.join(", ")}\nFROM (\n${sql}\n) AS l2${joins}`;
    }
    return {
      query: { sql, params },
      tables: this.tables,
      summary: this.summary,
      access: formulas && access !== null ? { ...access, rows: { kind: "all" } } : access,
      filters: formulas ? [] : filters,
      applied: access,
      flags,
    };
  }

  private ratesFlag(outer: string[], alias: string, table: string): Flag {
    const flag = this.next("p");
    outer.push(`COALESCE(${alias}.p, 0) AS ${flag}`);
    return { alias: flag, name: table };
  }
}
