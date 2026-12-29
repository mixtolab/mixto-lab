/**
 * What each check of the suite has at hand: the connector already reviewed, the test source,
 * contexts that note all the connector writes, and helpers to query and read.
 *
 * All that the connector returns or throws is noted (`RunRecord`): at the end, the suite looks for
 * the secrets there and checks that it has not used the network without declaring it.
 */
import { AppError, isAppError } from "@mixto/core";
import {
  type AnyConnector,
  type CallOptions,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type QueryParam,
  type ResultCursor,
  SESSION_METHOD_NAMES,
  type TestReport,
} from "../connector";
import { sourceErrorClass } from "../errors";
import type { FieldValues } from "../fields";
import {
  type ConnectorManifest,
  placeholder,
  qualifiedName,
  quoteIdentifier,
  type SqlDialect,
} from "../manifest";
import type { ColumnInfo, Row } from "../values";
import type { ConformanceFixture, FixtureTable, FixtureTableKey } from "./fixture";
import type { ConformanceHarness, ConformanceSource, FixtureRead } from "./harness";

// ── How a check ends ───────────────────────────────────────────────────────────────────

/** The check found something the contract does not allow. */
export class CheckFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckFailure";
  }
}

/** The check does not apply to this connector. The reason stays in the report. */
export class CheckSkipped extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CheckSkipped";
  }
}

export function fail(message: string): never {
  throw new CheckFailure(message);
}

export function skip(reason: string): never {
  throw new CheckSkipped(reason);
}

/** Cuts a long text for the report. */
export function clip(text: string, max = 200): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** An error in a few words, for the report. Secrets are removed later, on building it. */
export function describeError(error: unknown): string {
  const errorClass = sourceErrorClass(error);
  if (errorClass !== null && isAppError(error)) {
    return `source error "${errorClass}" (${clip(error.message, 120)})`;
  }
  if (isAppError(error)) return `${error.code} error (${clip(error.message, 160)})`;
  if (error instanceof Error) return `${error.name} (${clip(error.message, 160)})`;
  return clip(String(error), 160);
}

// ── What is noted during the run ───────────────────────────────────────────────────────

export interface LoggedLine {
  readonly level: string;
  readonly msg: string;
  readonly fields: unknown;
}

export interface RunRecord {
  /** What the connector returned and can carry text: diagnostics, catalogs, rows. */
  readonly outputs: unknown[];
  /** What the connector threw, as is. */
  readonly errors: unknown[];
  readonly logged: LoggedLine[];
  /** How many times the connector asked for the network. */
  networkUses: number;
}

export function newRunRecord(): RunRecord {
  return { outputs: [], errors: [], logged: [], networkUses: 0 };
}

// ── The scope of a check ───────────────────────────────────────────────────────────────

export interface ReadResult {
  readonly columns: readonly ColumnInfo[];
  readonly rows: readonly Row[];
  readonly batchSizes: readonly number[];
}

/** Wide limits, for when the check does not look at the limits. */
export const WIDE_LIMITS: ExecutionLimits = {
  maxRows: 100_000,
  maxBatchRows: 1000,
  timeoutMs: 60_000,
};

export class CheckScope {
  readonly connector: AnyConnector;
  readonly manifest: ConnectorManifest;
  readonly harness: ConformanceHarness;
  readonly source: ConformanceSource;
  readonly fixture: ConformanceFixture;
  readonly record: RunRecord;
  readonly abortWithinMs: number;
  /** The sessions this check opened and are still open. They are closed on finishing. */
  private readonly sessions = new Set<ConnectorSession>();

  constructor(options: {
    connector: AnyConnector;
    harness: ConformanceHarness;
    source: ConformanceSource;
    fixture: ConformanceFixture;
    record: RunRecord;
  }) {
    this.connector = options.connector;
    this.manifest = options.connector.manifest;
    this.harness = options.harness;
    this.source = options.source;
    this.fixture = options.fixture;
    this.record = options.record;
    this.abortWithinMs = options.harness.abortWithinMs ?? 5000;
  }

  /**
   * A new context: it notes what the connector writes and how many times it asks for the network.
   */
  context(signal: AbortSignal = new AbortController().signal): ConnectorContext {
    const { record } = this;
    const base = this.source.network;
    const discover = base.discover?.bind(base);
    const network: ConnectorNetwork = {
      ...(discover === undefined
        ? {}
        : {
            discover(service) {
              record.networkUses += 1;
              return discover(service);
            },
          }),
      endpoint(target) {
        record.networkUses += 1;
        return base.endpoint(target);
      },
      fetch(url, init) {
        record.networkUses += 1;
        return base.fetch(url, init);
      },
    };
    const write =
      (level: string) =>
      (msg: string, fields?: Record<string, unknown>): void => {
        record.logged.push({ level, msg, fields });
      };
    return {
      signal,
      network,
      log: {
        debug: write("debug"),
        info: write("info"),
        warn: write("warn"),
        error: write("error"),
      },
    };
  }

  call(signal: AbortSignal = new AbortController().signal): CallOptions {
    return { signal };
  }

  /** Notes what the connector threw and throws it again. */
  private async noted<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      this.record.errors.push(error);
      throw error;
    }
  }

  async test(config: FieldValues): Promise<TestReport> {
    const report = await this.noted(() => this.connector.test(config, this.context()));
    this.record.outputs.push(report);
    return report;
  }

  /**
   * Opens a session that notes what it throws and what it returns. It closes itself on finishing.
   */
  async open(config: FieldValues = this.source.config): Promise<ConnectorSession> {
    const raw = await this.noted(() => this.connector.open(config, this.context()));
    const session = this.watch(raw);
    this.sessions.add(session);
    return session;
  }

  /** The session just as the connector delivered it, to look at which methods it brings. */
  async openRaw(config: FieldValues = this.source.config): Promise<ConnectorSession> {
    const raw = await this.noted(() => this.connector.open(config, this.context()));
    this.sessions.add(raw);
    return raw;
  }

  async close(session: ConnectorSession): Promise<void> {
    this.sessions.delete(session);
    await this.noted(() => session.close());
  }

  /** Closes what is left open. It does not wait more than reasonable. */
  async closeAll(): Promise<void> {
    const open = [...this.sessions];
    this.sessions.clear();
    await Promise.all(
      open.map((session) =>
        withDeadline(session.close(), this.abortWithinMs, "close").catch(() => undefined),
      ),
    );
  }

  /**
   * The same session, with each method wrapped to note what it throws and what it returns. Methods
   * are looked up by name, so those that come from a class serve too.
   */
  private watch(session: ConnectorSession): ConnectorSession {
    const watched: Record<string, unknown> = {};
    for (const name of [...SESSION_METHOD_NAMES, "close"]) {
      const value: unknown = Reflect.get(session, name);
      if (typeof value !== "function") continue;
      watched[name] = async (...args: unknown[]) => {
        const result: unknown = await this.noted(async () => Reflect.apply(value, session, args));
        if (isCursor(result)) return this.watchCursor(result);
        if (result !== undefined) this.record.outputs.push(result);
        return result;
      };
    }
    return watched as unknown as ConnectorSession;
  }

  private watchCursor(cursor: ResultCursor): ResultCursor {
    // Columns and rows are also something the connector returns: they are noted.
    this.record.outputs.push(cursor.columns);
    return {
      columns: cursor.columns,
      next: async () => {
        const batch = await this.noted(() => cursor.next());
        if (batch !== null) this.record.outputs.push(batch);
        return batch;
      },
      stats: () => cursor.stats(),
      close: () => this.noted(() => cursor.close()),
    };
  }

  // ── The suite tables ─────────────────────────────────────────────────────────────────

  table(key: FixtureTableKey): FixtureTable {
    const table = this.fixture.tables.find((t) => t.key === key);
    if (!table) throw new AppError("internal", `The conformance fixture has no table ${key}`);
    return table;
  }

  /** The path of a table of the suite. Fails if the test source did not create it. */
  pathOf(key: FixtureTableKey): readonly string[] {
    const path = this.source.path(key);
    if (path === undefined || path.length === 0) {
      fail(`the test source did not create the "${key}" table`);
    }
    return path;
  }

  /** What the test source says one has to ask to read a table (`tabular`, `api`). */
  readOf(key: FixtureTableKey): FixtureRead {
    const read = this.source.read?.(key);
    if (!read) fail(`the test source does not say how to read the "${key}" table`);
    return read;
  }

  // ── Queries (sql family) ─────────────────────────────────────────────────────────────

  /** The connector's dialect. Only the `sql` family has it. */
  dialect(): SqlDialect {
    if (this.manifest.family !== "sql") {
      throw new AppError("internal", "Only a sql connector receives queries");
    }
    return this.manifest.dialect;
  }

  /** A value in the text: the dialect's placeholder, or what `literal` writes if it has none. */
  private written(param: QueryParam, position: number): { text: string; params: QueryParam[] } {
    const dialect = this.dialect();
    if (dialect.parameters.style === "inline") {
      const literal = this.connector.literal;
      if (!literal) fail("the dialect has inline parameters and the connector has no literal");
      return { text: literal(param), params: [] };
    }
    return { text: placeholder(dialect, position, param), params: [param] };
  }

  selectAll(path: readonly string[]): string {
    return `SELECT * FROM ${qualifiedName(this.dialect(), path)}`;
  }

  /**
   * `SELECT * FROM <table> WHERE <column> = <value>`. The value travels apart, with the dialect's
   * placeholder; if the dialect has no parameters, the connector's `literal` writes it.
   */
  selectWhere(
    path: readonly string[],
    column: string,
    param: QueryParam,
  ): { sql: string; params: QueryParam[] } {
    const head = `${this.selectAll(path)} WHERE ${quoteIdentifier(this.dialect(), column)} = `;
    const { text, params } = this.written(param, 1);
    return { sql: `${head}${text}`, params };
  }

  /**
   * `SELECT * FROM <table> WHERE <value> < <value>`: two parameters without any column beside to
   * give them a type. It brings all the rows or none, according to how the source compares them.
   */
  selectCompare(
    path: readonly string[],
    left: QueryParam,
    right: QueryParam,
  ): { sql: string; params: QueryParam[] } {
    const first = this.written(left, 1);
    const second = this.written(right, 2);
    return {
      sql: `${this.selectAll(path)} WHERE ${first.text} < ${second.text}`,
      params: [...first.params, ...second.params],
    };
  }

  /**
   * `SELECT * FROM <table> WHERE <column> = '<text>'`, with the text written in the query as the
   * dialect's `stringEscape` says. Only the suite uses it, to check that what is declared is what
   * the source reads: the engine never pastes a value into the text.
   */
  selectWhereText(path: readonly string[], column: string, text: string): string {
    const dialect = this.dialect();
    const written =
      dialect.stringEscape === "backslash"
        ? // First the slash: if not, the one put before the quote would be escaped again.
          text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
        : text.replaceAll("'", "''");
    return `${this.selectAll(path)} WHERE ${quoteIdentifier(dialect, column)} = '${written}'`;
  }

  // ── Reading ──────────────────────────────────────────────────────────────────────────

  /**
   * Reads a whole result and closes it. It is tolerant: empty batches are skipped. The rules of the
   * batch protocol are checked by its own check.
   */
  async readAll(cursor: ResultCursor): Promise<ReadResult> {
    const rows: Row[] = [];
    const batchSizes: number[] = [];
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        if (!Array.isArray(batch)) fail("next() returned something that is not a list of rows");
        batchSizes.push(batch.length);
        rows.push(...batch);
      }
    } finally {
      await cursor.close();
    }
    return { columns: cursor.columns, rows, batchSizes };
  }

  /** Runs a query (`sql`) and reads it whole. */
  async query(
    session: ConnectorSession,
    sql: string,
    params: readonly QueryParam[] = [],
    limits: ExecutionLimits = WIDE_LIMITS,
  ): Promise<ReadResult> {
    const execute = session.execute;
    if (!execute) fail("the session has no execute method");
    const cursor = await execute.call(session, { sql, params, limits }, this.call());
    return this.readAll(cursor);
  }

  /** Reads a table of the suite, with the query or the read that corresponds to the family. */
  async readTable(
    session: ConnectorSession,
    key: FixtureTableKey,
    limits: ExecutionLimits = WIDE_LIMITS,
  ): Promise<ReadResult> {
    return this.readAll(await this.cursorOf(session, key, limits));
  }

  async cursorOf(
    session: ConnectorSession,
    key: FixtureTableKey,
    limits: ExecutionLimits,
    signal?: AbortSignal,
  ): Promise<ResultCursor> {
    if (this.manifest.family === "sql") {
      const execute = session.execute;
      if (!execute) fail("the session has no execute method");
      const sql = this.selectAll(this.pathOf(key));
      return execute.call(session, { sql, params: [], limits }, this.call(signal));
    }
    const read = session.read;
    if (!read) fail("the session has no read method");
    return read.call(session, { ...this.readOf(key), limits }, this.call(signal));
  }
}

/** Whether something has the shape of a result that can be read and closed. */
export function isCursor(value: unknown): value is ResultCursor {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "next") === "function" &&
    typeof Reflect.get(value, "close") === "function"
  );
}

/** Waits for a promise, but no more than `ms`. On passing it, the check fails. */
export async function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CheckFailure(`${what} did not finish within ${ms} ms`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
