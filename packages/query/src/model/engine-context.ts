/**
 * What the statements of a question share (ADR 0237 and 0272): in which place they are read, how a
 * dataset query is put inside another, and what has to be looked at in the data before writing (between
 * which days a date column is, to put its periods in the text).
 */
import {
  type CommonType,
  type CommonValue,
  columnValueSql,
  type QueryParam,
  type Row,
  type SqlDialect,
} from "@mixto/connectors";
import { type AccessDecision, zoneClock } from "@mixto/core";
import type { DataModelDateKind } from "@mixto/core/data-model";
import type { FormulaSettings } from "@mixto/core/formula";
import type { CompiledQuery } from "../compile";
import { addDays } from "../dates";
import {
  compilePushdown,
  type SourceColumnRef,
  type SourceCondition,
  withoutOrder,
  withoutSeparator,
} from "../pushdown";
import { shapeError } from "../shape";
import { type ComparedPeriod, comparedPeriod } from "./compared";
import { modelError } from "./errors";
import { checkPolicy, type Prepared, type PreparedTable } from "./prepare";
import type { SetsRead } from "./sets";
import type { SummaryPick } from "./summary";
import { bucketExpression, dateLiteral, dayStartLiteral, daysBetween, localDayOf } from "./time";
import type { ModelPlace } from "./types";

/**
 * The day of a value, written for the source. `outside`: the condition that it could not be placed.
 */
export type DayOf = (ref: string) => { readonly value: string; readonly outside: string | null };

/** The data changed between looking at the range of a date and adding it up. */
export class StaleRange extends Error {}

/**
 * A table is not in the place being read from, but it is in another that has all the earlier ones:
 * the question is answered again there, whole, so as not to join figures of two places.
 */
export class OtherPlace extends Error {
  constructor(readonly locations: ReadonlySet<string>) {
    super("The question has to be answered in another place");
  }
}

/**
 * Whether the engine can calculate in a place. A source whose text rounds approximate numbers
 * (`textRoundsFloats`) does not calculate: the currencies and the calculations would come out of
 * values that are not those the connector delivers.
 */
const computes = ({ dialect: { grouping, parameters } }: ModelPlace): boolean =>
  grouping !== undefined && grouping.textRoundsFloats !== true && parameters.style !== "inline";

export class Engine {
  private readonly ranges = new Map<string, Promise<readonly [string, string] | null>>();
  /** Of each column a dataset calculates, whether the query of its table delivers it clean. */
  private readonly clean = new Map<string, boolean>();
  /** The place where the question is read: the one the first table that goes in prefers. */
  private source: ModelPlace | null = null;
  /** The tables the question reads or is going to read. */
  private readonly reading = new Set<string>();
  private clock: { readonly settings: FormulaSettings; readonly timezone: string } | null = null;
  private readonly answers = new Map<string, Promise<unknown>>();
  private compared: ComparedPeriod | null = null;
  private read: SetsRead = { found: new Map(), told: [] };

  private constructor(
    readonly prepared: Prepared,
    /** The places that have all the tables that already went in. `null`: none goes in yet. */
    private locations: ReadonlySet<string> | null,
  ) {}

  static async open(prepared: Prepared): Promise<Engine> {
    const engine = new Engine(prepared, null);
    engine.compared = await comparedPeriod(prepared, engine.formulaClock.settings.today);
    return engine;
  }

  /** The same question from scratch, only in those places. */
  within(locations: ReadonlySet<string>): Engine {
    const engine = new Engine(this.prepared, locations);
    engine.compared = this.compared;
    engine.read = this.read;
    return engine;
  }

  /** The values of the sets the question looks at. They are read once, before calculating. */
  async readSets(read: () => Promise<SetsRead>): Promise<void> {
    this.read = await read();
  }

  get sets(): SetsRead {
    return this.read;
  }

  /** Against which period the question is compared, or `null` if against none. */
  get period(): ComparedPeriod | null {
    return this.compared;
  }

  /** What is looked at only once per question: all who ask receive the same. */
  once<T>(key: string, read: () => Promise<T>): Promise<T> {
    let known = this.answers.get(key) as Promise<T> | undefined;
    if (known === undefined) {
      known = read();
      this.answers.set(key, known);
    }
    return known;
  }

  get zone(): string {
    // Without `time` the model has no instants (it checks it), but a question can bring one: then its
    // days are those of the workspace, as in a dataset on its own.
    return this.prepared.model.time?.zone ?? this.prepared.input.workspace.timezone;
  }

  /** The zone, week and today with which formulas are calculated. */
  get formulaClock(): { readonly settings: FormulaSettings; readonly timezone: string } {
    if (this.clock === null) {
      const { model, input } = this.prepared;
      const timezone = model.time?.zone ?? input.workspace.timezone;
      const zone = zoneClock(timezone);
      const settings: FormulaSettings = {
        zone,
        weekStart: model.time?.weekStart ?? input.workspace.weekStart,
        today: zone.dateAt(input.now.getTime()),
      };
      this.clock = { settings, timezone };
    }
    return this.clock;
  }

  table(name: string): PreparedTable {
    const table = this.prepared.tables.get(name);
    if (table === undefined) throw modelError("unknown_name", { name });
    return table;
  }

  /** The places of a table where the question can still be answered. */
  private placesOf({ dataset }: PreparedTable): readonly ModelPlace[] {
    const { locations } = this;
    return (dataset?.places ?? []).filter(
      (place) => computes(place) && (locations === null || locations.has(place.location)),
    );
  }

  /**
   * The first table of the question that cannot be read from a copy: the one that has to be stored.
   */
  private withoutCopy(): string | undefined {
    return [...this.reading].find((name) => {
      const { dataset, broken } = this.table(name);
      if (dataset === null || broken) return false;
      return !dataset.places.some((place) => place.saved && computes(place));
    });
  }

  /**
   * Leaves only the places this table has, and if it was already being read in another, the
   * question moves.
   */
  private narrow(places: readonly ModelPlace[]): void {
    this.locations = new Set(places.map((place) => place.location));
    if (this.source !== null && !this.locations.has(this.source.location)) {
      throw new OtherPlace(this.locations);
    }
  }

  /**
   * The tables the question is going to read, before the first statement: that way one that is not in
   * the chosen place changes it without having read anything. It does not fail: if a place is missing
   * for one, `use` says it on reading it.
   */
  expect(names: Iterable<string>): void {
    for (const name of names) {
      const table = this.table(name);
      this.reading.add(name);
      const places = table.broken ? [] : this.placesOf(table);
      if (places.length > 0) this.narrow(places);
    }
  }

  /** A table that goes into a statement: in the same place as the others, with its policy sound. */
  use(name: string): { readonly table: PreparedTable; readonly place: ModelPlace } {
    const table = this.table(name);
    if (table.dataset === null || table.broken) throw modelError("unknown_name", { name });
    this.reading.add(name);
    const places = this.placesOf(table);
    const [preferred] = places;
    if (preferred === undefined) {
      throw modelError("needs_saved_copy", { table: this.withoutCopy() ?? name });
    }
    this.narrow(places);
    this.source ??= preferred;
    const { location } = this.source;
    const place = places.find((one) => one.location === location) ?? preferred;
    checkPolicy(table);
    return { table, place };
  }

  get dialect(): SqlDialect {
    if (this.source === null) throw modelError("needs_saved_copy");
    return this.source.dialect;
  }

  /** An already quoted column, as the connector would deliver it. */
  columnValue(type: CommonType, quoted: string): string {
    if (this.dialect.grouping === undefined) throw modelError("needs_saved_copy");
    return columnValueSql(this.dialect, type, quoted);
  }

  /** A column of a table, already quoted, as the connector would deliver it. */
  tableColumn(table: string, column: string, quoted: string): string {
    const type = this.columnType(table, column);
    return this.isClean(table, column) ? quoted : this.columnValue(type, quoted);
  }

  /** Whether the query of the table already delivers it clean: only one that its dataset calculates can (ADR 0520). */
  private isClean(table: string, column: string): boolean {
    if (this.table(table).columns.get(column)?.formula === undefined) return false;
    const key = JSON.stringify([table, column]);
    let known = this.clean.get(key);
    if (known === undefined) {
      const { place } = this.use(table);
      known = place.compile(1, table, new Set([column])).clean?.has(column) === true;
      this.clean.set(key, known);
    }
    return known;
  }

  columnType(table: string, column: string): CommonType {
    const found = this.table(table).columns.get(column);
    if (found === undefined) throw modelError("unknown_name", { name: column });
    return found.type;
  }

  /**
   * The dataset query between parentheses, with its values after those there already are. `columns`: those that are
   * read of it.
   */
  embed(name: string, params: QueryParam[], columns: Iterable<string>): string {
    const { place } = this.use(name);
    const compiled = place.compile(params.length + 1, name, new Set(columns));
    params.push(...compiled.params);
    const inner = withoutOrder(withoutSeparator(compiled.sql, place.dialect), place.dialect);
    return `(\n${inner}\n)`;
  }

  /**
   * The query of a summary between parentheses, instead of that of its detail (ADR 0289). It is read
   * in the same place as the detail: `chooseSummary` already looked at it. `columns`: those that are read of it.
   */
  embedSummary(
    pick: SummaryPick,
    detail: string,
    params: QueryParam[],
    columns: Iterable<string>,
  ): string {
    const { place } = pick.summary;
    if (this.source === null || place.location !== this.source.location) {
      throw modelError("needs_saved_copy", { table: detail });
    }
    const compiled = place.compile(params.length + 1, detail, new Set(columns));
    params.push(...compiled.params);
    const inner = withoutOrder(withoutSeparator(compiled.sql, place.dialect), place.dialect);
    return `(\n${inner}\n)`;
  }

  /**
   * Runs a statement, which reads those tables and, instead of one, that summary. A cut result is no
   * good for calculating anything.
   */
  async run(
    query: CompiledQuery,
    access: AccessDecision | null,
    tables: Iterable<string>,
    summary: SummaryPick | null = null,
  ): Promise<readonly Row[]> {
    if (this.source === null) throw modelError("needs_saved_copy");
    const datasets = [...tables].map((name) => this.table(name).definition.datasetId);
    if (summary !== null) datasets.push(summary.summary.datasetId);
    const { rows, truncated } = await this.prepared.input.run({
      location: this.source.location,
      datasets: [...new Set(datasets)],
      query,
      access,
      governed: this.prepared.governed || summary?.governed === true,
    });
    if (truncated) throw shapeError("truncated_input", { cause: "too_many_groups" });
    return rows;
  }

  /**
   * The first and last value of a date column, or `null` without any. Along the way it checks that
   * its values bring a zone only if `instant` was declared. It is looked at without permissions: it
   * only puts the edges in the text, and none of this is delivered.
   */
  async checkKind(
    table: string,
    column: string,
    kind: DataModelDateKind,
  ): Promise<readonly [string, string] | null> {
    const key = JSON.stringify([table, column]);
    let known = this.ranges.get(key);
    if (known === undefined) {
      known = this.readRange(table, column);
      this.ranges.set(key, known);
    }
    const range = await known;
    if (
      range !== null &&
      this.columnType(table, column) === "datetime" &&
      range[0].endsWith("Z") !== (kind === "instant")
    ) {
      throw modelError("date_type_mismatch", { table, column });
    }
    return range;
  }

  /** The first and last day, in the model's zone. */
  async dateRange(
    table: string,
    column: string,
    kind: DataModelDateKind,
  ): Promise<readonly [string, string] | null> {
    const range = await this.checkKind(table, column, kind);
    if (range === null) return null;
    return [localDayOf(range[0], kind, this.zone), localDayOf(range[1], kind, this.zone)];
  }

  private async readRange(
    table: string,
    column: string,
  ): Promise<readonly [string, string] | null> {
    const { place } = this.use(table);
    const type = this.columnType(table, column);
    const source = place.compile(1, table, new Set([column]));
    return this.rangeIn(place, source, column, type, (query) => this.run(query, null, [table]));
  }

  /** The first and last value of a column of that query, read with `run`. */
  private async rangeIn(
    place: ModelPlace,
    source: CompiledQuery,
    column: string,
    type: CommonType,
    run: (query: CompiledQuery) => Promise<readonly Row[]>,
  ): Promise<readonly [string, string] | null> {
    // With the limits set as a filter, the column goes as is: its index, if it has one, gives the
    // first and the last, without walking the table.
    const ref: SourceColumnRef = { name: column, type, clean: true };
    const [first, last] =
      type === "date"
        ? ["0001-01-01", "9999-12-31"]
        : ["0001-01-01T00:00:00", "9999-12-31T23:59:59.999999"];
    const bound = (op: ">=" | "<=", value: string): SourceCondition => ({
      kind: "compare",
      column: ref,
      op,
      to: { type, value },
    });
    const query = compilePushdown(
      {
        filters: [bound(">=", first), bound("<=", last)],
        select: {
          kind: "groups",
          keys: [],
          measures: [
            { agg: "min", column: ref },
            { agg: "max", column: ref },
          ],
        },
        keepOrder: false,
      },
      source,
      place.dialect,
      null,
    );
    const [row] = await run(query);
    const min = (row?.[0] ?? null) as CommonValue;
    const max = (row?.[1] ?? null) as CommonValue;
    return typeof min === "string" && typeof max === "string" ? [min, max] : null;
  }

  /**
   * The first and last value of a column of a summary, or `null` without any. If it groups as is by a
   * date of the detail, it has its same values: it is checked the same as in the detail that it brings
   * a zone only if `instant` was declared, and its days are given in the model's zone. If it groups by
   * period, they are the first days of its periods.
   */
  async summaryRange(
    pick: SummaryPick,
    detail: string,
    column: string,
    kind: DataModelDateKind | null,
  ): Promise<readonly [string, string] | null> {
    const own = pick.columns.get(column);
    if (own === undefined) throw modelError("unknown_name", { name: column });
    const type = own.kind === "same" ? own.type : "date";
    const key = JSON.stringify(["summary", pick.summary.datasetId, own.column]);
    let known = this.ranges.get(key);
    if (known === undefined) {
      const { place } = pick.summary;
      const source = place.compile(1, detail, new Set([own.column]));
      known = this.rangeIn(place, source, own.column, type, (query) =>
        this.run(query, null, [], pick),
      );
      this.ranges.set(key, known);
    }
    const range = await known;
    if (range === null || type !== "datetime") return range;
    if (range[0].endsWith("Z") !== (kind === "instant")) {
      throw modelError("date_type_mismatch", { table: detail, column });
    }
    if (kind === null) return range;
    return [localDayOf(range[0], kind, this.zone), localDayOf(range[1], kind, this.zone)];
  }

  /** How the day a value of that column falls on is written. */
  async dayOf(table: string, column: string, kind: DataModelDateKind): Promise<DayOf> {
    if (this.columnType(table, column) === "date") return (ref) => ({ value: ref, outside: null });
    const range = await this.dateRange(table, column, kind);
    const { dialect } = this;
    if (kind === "local") {
      // `CAST(... AS date)` is standard: no function of each engine is needed.
      const named = dialect.parameterTypes?.date ?? "date";
      return (ref) => ({ value: `CAST(${ref} AS ${named})`, outside: null });
    }
    const days = range === null ? [] : daysBetween(range[0], range[1]);
    const after = range === null ? [] : [addDays(range[1], 1)];
    const bounds = [...days, ...after].map((day) =>
      dayStartLiteral(dialect, day, "instant", this.zone),
    );
    const labels = days.map((day) => dateLiteral(dialect, day));
    return (ref) => bucketExpression(ref, bounds, labels);
  }
}
