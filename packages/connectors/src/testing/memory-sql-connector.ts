/**
 * A fake connector of the `sql` family, on the in-memory source. It declares all the capabilities
 * and meets each one, so the contract is exercised whole.
 *
 * It understands the few query forms the conformance suite builds, enough to test that parameters
 * travel apart from the text and with their type:
 *
 *   select * from "tienda"."pedidos" where "cliente" = $1
 *   select * from "tienda"."pedidos" where "total" = CAST($1 AS numeric)
 *   select * from "tienda"."pedidos" where CAST($1 AS bigint) < CAST($2 AS bigint)
 *   select * from "tienda"."pedidos" where "cliente" = 'O''Brien'
 *
 * Its source receives values as text, like a real database: a bare placeholder takes the type of
 * the column it is compared with and, if it has no column beside, it is a text. That is why its
 * dialect declares the name of each type (`parameterTypes`) and the placeholder goes with it. In a
 * single-quoted text the quote is repeated, and the backslash is just another character.
 *
 * Its `settingsVersion` is 2: in version 1 the server was saved as `server`, and the conversion
 * turns it into `host`.
 */
import { AppError, isAppError } from "@mixto/core";
import {
  type CallOptions,
  type ConnectorContext,
  defineConnector,
  type ExecuteRequest,
  type ExecutionLimits,
  failedStep,
  type ResultCursor,
  type TestStepResult,
  testReport,
} from "../connector";
import { cursorFromBatches } from "../cursor";
import { SourceError } from "../errors";
import type { ConnectorField } from "../fields";
import {
  type ConnectorManifest,
  PARAMETER_TYPE_KEYS,
  type ParameterTypeKey,
  type ParameterTypes,
} from "../manifest";
import { type CommonType, createRowEncoder, type Row, toCommonValue } from "../values";
import {
  canWriteSomewhere,
  type MemoryAccount,
  type MemorySource,
  type MemoryTable,
  pause,
  sourceAt,
} from "./memory-source";

/** The connection data of the in-memory source. The two fake connectors share it. */
export const MEMORY_CONNECTION_FIELDS = [
  {
    key: "host",
    kind: "text",
    format: "server",
    label: { en: "Server", es: "Servidor" },
    help: { en: "Name of the server to connect to.", es: "Nombre del servidor al que conectarse." },
    required: true,
    example: "datos.ejemplo.test",
  },
  {
    key: "port",
    kind: "integer",
    label: { en: "Port", es: "Puerto" },
    required: false,
    default: 7000,
    min: 1,
    max: 65535,
    advanced: true,
  },
  { key: "user", kind: "text", label: { en: "User", es: "Usuario" }, required: true },
  { key: "password", kind: "secret", label: { en: "Password", es: "Contraseña" }, required: true },
] as const satisfies readonly ConnectorField[];

export const MEMORY_SQL_MANIFEST = {
  contract: 3,
  id: "memory-sql",
  version: "1.0.0",
  name: { en: "In-memory SQL source", es: "Fuente SQL en memoria" },
  description: {
    en: "A pretend source for tests. It keeps its tables in memory.",
    es: "Una fuente de mentira para pruebas. Guarda sus tablas en memoria.",
  },
  family: "sql",
  settingsVersion: 2,
  config: { fields: MEMORY_CONNECTION_FIELDS },
  dialect: {
    name: "memory",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    // Values reach it as text: without their type on the placeholder, it would compare 9 with 10 as
    // texts.
    parameterTypes: {
      integer: "bigint",
      decimal: "numeric",
      float: "double precision",
      boolean: "boolean",
      date: "date",
      datetime: "timestamp",
      instant: "timestamp with time zone",
      time: "time",
    },
    rowLimit: "none",
  },
  capabilities: ["catalog", "estimate", "cancel", "streaming", "read_only_session", "async_jobs"],
  // Reaches the source through the network, even if it is a fake network.
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;

interface Connection {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
}

interface Reached {
  readonly source: MemorySource;
  readonly account: MemoryAccount;
}

/** Gets to the source and presents the credential. Each step that fails throws its error. */
export async function reachMemorySource(
  sources: readonly MemorySource[],
  config: Connection,
  context: ConnectorContext,
): Promise<Reached> {
  const endpoint = await context.network.endpoint({ host: config.host, port: config.port });
  const source = sourceAt(sources, endpoint.host, endpoint.port);
  return { source, account: source.signIn(config.user, config.password) };
}

/** The step-by-step connection test, the same for the two fake connectors. */
export async function testMemorySource(
  sources: readonly MemorySource[],
  config: Connection,
  context: ConnectorContext,
) {
  const steps: TestStepResult[] = [];
  const attempt = async <T>(step: TestStepResult["step"], run: () => T | Promise<T>) => {
    try {
      const value = await run();
      steps.push({ step, status: "passed" });
      return { value };
    } catch (error) {
      steps.push(failedStep(step, error));
      return null;
    }
  };
  const target = { host: config.host, port: config.port };
  const resolved = await attempt("resolve", () => context.network.endpoint(target));
  if (!resolved) return testReport(steps);
  const { host, port } = resolved.value;
  const connected = await attempt("connect", () => sourceAt(sources, host, port));
  if (!connected) return testReport(steps);
  const source = connected.value;
  const signedIn = await attempt("authenticate", () => source.signIn(config.user, config.password));
  if (!signedIn) return testReport(steps);
  const account = signedIn.value;
  const canRead = await attempt("read", () => assertCanRead(account));
  if (!canRead) return testReport(steps);
  steps.push({ step: "write_check", status: "passed" });
  return testReport(steps, {
    // Look at everything the account can write, not only the first table.
    writeAccess: canWriteSomewhere(account) ? "detected" : "not_detected",
    ...(source.options.version === undefined ? {} : { sourceVersion: source.options.version }),
  });
}

function assertCanRead(account: MemoryAccount): void {
  if (!account.canRead) {
    throw new SourceError("permission", "The credential is not allowed to read", {
      sourceMessage: `permission denied for user "${account.user}"`,
    });
  }
}

// ── The query ──────────────────────────────────────────────────────────────────────────

const WRITE = /^\s*(?:insert|update|delete|drop|create|alter|truncate|merge|grant)\b/i;

function syntax(message: string, sourceMessage: string): SourceError {
  return new SourceError("syntax", message, { sourceMessage });
}

const notUnderstood = (sourceMessage: string) =>
  syntax("The source could not understand the query", sourceMessage);

/** Something that is compared: a column, a parameter (alone or with its type) or a written text. */
type Operand =
  | { readonly kind: "column"; readonly name: string }
  | { readonly kind: "param"; readonly position: number; readonly cast?: ParameterTypeKey }
  | { readonly kind: "text"; readonly value: string };

interface Comparison {
  readonly left: Operand;
  readonly operator: "=" | "<";
  readonly right: Operand;
}

interface ParsedQuery {
  readonly path: string[];
  readonly where?: Comparison;
}

/** The source type a `CAST` names, by the name the manifest declares. */
function castKeyOf(typeName: string): ParameterTypeKey {
  const wanted = typeName.trim().replace(/\s+/g, " ").toLowerCase();
  const declared: ParameterTypes = MEMORY_SQL_MANIFEST.dialect.parameterTypes;
  const key = PARAMETER_TYPE_KEYS.find((candidate) => declared[candidate] === wanted);
  if (key === undefined) throw notUnderstood(`type "${wanted}" does not exist`);
  return key;
}

/** A reader of the query, character by character, like that of a real source. */
class QueryReader {
  private at = 0;
  constructor(private readonly text: string) {}

  private skipSpaces(): void {
    while (this.at < this.text.length && /\s/.test(this.text[this.at] ?? "")) this.at += 1;
  }

  /** Ends the query, with a semicolon at the end if it wants. Two statements do not pass. */
  done(): boolean {
    this.skipSpaces();
    if (this.text[this.at] === ";") this.at += 1;
    this.skipSpaces();
    return this.at >= this.text.length;
  }

  word(expected: string): boolean {
    this.skipSpaces();
    const next = this.text.slice(this.at, this.at + expected.length);
    const after = this.text[this.at + expected.length] ?? " ";
    if (next.toLowerCase() !== expected || /[A-Za-z0-9_]/.test(after)) return false;
    this.at += expected.length;
    return true;
  }

  symbol(expected: string): boolean {
    this.skipSpaces();
    if (!this.text.startsWith(expected, this.at)) return false;
    this.at += expected.length;
    return true;
  }

  private match(pattern: RegExp): string | undefined {
    this.skipSpaces();
    const found = pattern.exec(this.text.slice(this.at))?.[0];
    if (found !== undefined) this.at += found.length;
    return found;
  }

  /** A name: between double quotes, with the quote repeated, or without quotes. */
  name(): string {
    this.skipSpaces();
    if (this.text[this.at] !== '"') {
      const bare = this.match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (bare === undefined) throw notUnderstood(`expected a name at position ${this.at}`);
      return bare;
    }
    const out = this.quoted('"');
    if (out === "") throw notUnderstood("empty quoted name");
    return out;
  }

  /**
   * What goes between two quotes. The repeated quote is the quote; the slash, just another
   * character.
   */
  private quoted(quote: string): string {
    this.at += 1;
    let out = "";
    while (this.at < this.text.length) {
      const char = this.text[this.at] ?? "";
      if (char !== quote) {
        out += char;
        this.at += 1;
      } else if (this.text[this.at + 1] === quote) {
        out += quote;
        this.at += 2;
      } else {
        this.at += 1;
        return out;
      }
    }
    throw notUnderstood(quote === "'" ? "unterminated string" : "unterminated quoted name");
  }

  private param(): number {
    const marker = this.match(/^\$\d{1,5}/);
    if (marker === undefined) throw notUnderstood(`expected a parameter at position ${this.at}`);
    return Number(marker.slice(1));
  }

  operand(): Operand {
    this.skipSpaces();
    const char = this.text[this.at];
    if (char === "'") return { kind: "text", value: this.quoted("'") };
    if (char === "$") return { kind: "param", position: this.param() };
    if (this.word("cast")) {
      if (!this.symbol("(")) throw notUnderstood("expected ( after cast");
      const position = this.param();
      if (!this.word("as")) throw notUnderstood("expected as in a cast");
      const typeName = this.match(/^[A-Za-z][A-Za-z0-9_ ]*(?:\(\d+(?:, ?\d+)?\))?/);
      if (typeName === undefined || !this.symbol(")")) throw notUnderstood("malformed cast");
      return { kind: "param", position, cast: castKeyOf(typeName) };
    }
    return { kind: "column", name: this.name() };
  }

  operator(): "=" | "<" {
    if (this.symbol("=")) return "=";
    if (this.symbol("<")) return "<";
    throw notUnderstood("expected = or <");
  }
}

function parse(sql: string): ParsedQuery {
  const reader = new QueryReader(sql);
  if (!reader.word("select") || !reader.symbol("*") || !reader.word("from")) {
    throw notUnderstood("syntax error: expected select * from <table>");
  }
  const path = [reader.name()];
  while (reader.symbol(".")) path.push(reader.name());
  let where: Comparison | undefined;
  if (reader.word("where")) {
    const left = reader.operand();
    const operator = reader.operator();
    where = { left, operator, right: reader.operand() };
  }
  if (!reader.done()) throw notUnderstood("syntax error: unexpected text after the query");
  return { path, ...(where ? { where } : {}) };
}

/** The common type of what a `CAST` names: both forms of `datetime` are `datetime`. */
function commonTypeOfCast(key: ParameterTypeKey): CommonType {
  return key === "instant" ? "datetime" : key;
}

/** A value already read: its text, as the source receives it, and the type a `CAST` gave it. */
interface SourceValue {
  readonly text: string | null;
  readonly cast?: ParameterTypeKey;
}

/** A parameter's value as text, which is how this source receives it. */
function textOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "boolean" ? (value ? "true" : "false") : String(value);
}

function sourceValueOf(
  operand: Exclude<Operand, { kind: "column" }>,
  request: Pick<ExecuteRequest, "params">,
): SourceValue {
  if (operand.kind === "text") return { text: operand.value };
  const param = request.params[operand.position - 1];
  if (!param) {
    throw syntax(
      "The query uses a parameter that was not sent",
      `there is no parameter $${operand.position}`,
    );
  }
  const text = textOf(param.value);
  return operand.cast === undefined ? { text } : { text, cast: operand.cast };
}

/** Reads a text as a value of a type. What cannot be read is a query error. */
function readAs(type: CommonType, text: string): unknown {
  try {
    if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
    if (type === "float") return toCommonValue(type, Number(text));
    return toCommonValue(type, text);
  } catch (error) {
    if (!isAppError(error)) throw error;
    // The message does not repeat the value: it belongs to whoever asks.
    throw syntax(
      "A value does not match the type of its column",
      `invalid input syntax for type ${type}`,
    );
  }
}

/** The rows where the column equals the value. A bare placeholder takes the column's type. */
function rowsWhereColumn(table: MemoryTable, columnName: string, value: SourceValue) {
  const index = table.columns.findIndex((column) => column.name === columnName);
  const column = table.columns[index];
  if (!column) {
    throw syntax(
      "The query names a column that does not exist",
      `column ${columnName} does not exist`,
    );
  }
  if (value.cast !== undefined && commonTypeOfCast(value.cast) !== column.type) {
    throw syntax(
      "A parameter does not match the type of its column",
      `operator does not exist: ${column.type} = ${value.cast}`,
    );
  }
  // As in SQL: nothing is equal to a null value.
  if (value.text === null) return [];
  const wanted = JSON.stringify(readAs(column.type, value.text));
  return table.rows.filter(
    (row) => JSON.stringify(toCommonValue(column.type, row[index])) === wanted,
  );
}

const NUMERIC: readonly CommonType[] = ["integer", "decimal", "float"];

/**
 * Compares two values without any column beside. Without `CAST`, this source has nowhere to take
 * their type from and compares them as texts: it is what a database that receives parameters as
 * text does, and that is why the dialect declares `parameterTypes`.
 */
function compareValues(left: SourceValue, operator: "=" | "<", right: SourceValue): boolean {
  const leftType = left.cast === undefined ? "text" : commonTypeOfCast(left.cast);
  const rightType = right.cast === undefined ? "text" : commonTypeOfCast(right.cast);
  const bothNumeric = NUMERIC.includes(leftType) && NUMERIC.includes(rightType);
  if (leftType !== rightType && !bothNumeric) {
    throw syntax(
      "The query compares values of different types",
      `operator does not exist: ${leftType} ${operator} ${rightType}`,
    );
  }
  if (left.text === null || right.text === null) return false;
  if (bothNumeric) {
    const a = Number(readAs(leftType, left.text));
    const b = Number(readAs(rightType, right.text));
    return operator === "=" ? a === b : a < b;
  }
  return operator === "=" ? left.text === right.text : left.text < right.text;
}

export interface MemoryQueryPlan {
  readonly table: MemoryTable;
  readonly rows: readonly (readonly unknown[])[];
}

/**
 * Reads a query of those the conformance suite builds and picks the rows: it understands just those
 * forms, with double-quoted names, `$n` placeholders and this dialect's type names. What it does
 * not understand is a syntax error.
 *
 * It serves any fake in-memory source with that same dialect: whoever writes the harness of a `sql`
 * connector without a real database does not have to write their own reader. `tableAt` says what
 * table there is at a path.
 */
export function planMemoryQuery(
  tableAt: (path: readonly string[]) => MemoryTable | undefined,
  request: Pick<ExecuteRequest, "sql" | "params">,
): MemoryQueryPlan {
  const parsed = parse(request.sql);
  const table = tableAt(parsed.path);
  if (!table) {
    throw syntax(
      "The query names a table that does not exist",
      `relation ${parsed.path.join(".")} does not exist`,
    );
  }
  const { where } = parsed;
  if (where === undefined) return { table, rows: table.rows };
  const { left, operator, right } = where;
  if (left.kind !== "column" && right.kind !== "column") {
    const holds = compareValues(
      sourceValueOf(left, request),
      operator,
      sourceValueOf(right, request),
    );
    return { table, rows: holds ? table.rows : [] };
  }
  if (left.kind === "column" && right.kind !== "column" && operator === "=") {
    return { table, rows: rowsWhereColumn(table, left.name, sourceValueOf(right, request)) };
  }
  throw notUnderstood("syntax error: expected <column> = <value> or <value> < <value>");
}

/**
 * Understands the query and picks the rows, with the account's permission and the read-only session.
 */
function plan(
  source: MemorySource,
  account: MemoryAccount,
  request: ExecuteRequest,
): MemoryQueryPlan {
  if (WRITE.test(request.sql)) {
    throw new SourceError("permission", "The session is read-only", {
      sourceMessage: "cannot run a write statement in a read-only session",
    });
  }
  const planned = planMemoryQuery((path) => source.table(path), request);
  assertCanRead(account);
  return planned;
}

function sizeOf(rows: readonly (readonly unknown[])[], table: MemoryTable): number {
  const encode = createRowEncoder(table.columns);
  return rows.reduce((total, row) => total + JSON.stringify(encode(row)).length, 0);
}

/** Delivers the rows by batches, with the source's pause, and stops if cancelled. */
export function memoryCursor(
  source: MemorySource,
  table: MemoryTable,
  rows: readonly (readonly unknown[])[],
  limits: ExecutionLimits,
  call: CallOptions,
): ResultCursor {
  const encode = createRowEncoder(table.columns);
  const batchRows = Math.max(1, limits.maxBatchRows);
  let bytesRead = 0;

  async function* batches(): AsyncGenerator<readonly Row[]> {
    source.activity.running += 1;
    try {
      for (let start = 0; start < rows.length && start < limits.maxRows; start += batchRows) {
        const delay = table.batchDelayMs ?? source.options.batchDelayMs ?? 0;
        if (delay > 0) await pause(delay, call.signal);
        call.signal.throwIfAborted();
        const end = Math.min(start + batchRows, limits.maxRows);
        const batch = rows.slice(start, end).map(encode);
        bytesRead += JSON.stringify(batch).length;
        yield batch;
      }
    } finally {
      source.activity.running -= 1;
      // With the `cancel` capability, cancelling stops the work in the source.
      if (call.signal.aborted) source.activity.cancelled += 1;
    }
  }

  return cursorFromBatches(table.columns, batches(), { stats: () => ({ bytesRead }) });
}

// ── The connector ──────────────────────────────────────────────────────────────────────

export function createMemorySqlConnector(sources: readonly MemorySource[]) {
  return defineConnector({
    manifest: MEMORY_SQL_MANIFEST,

    upgrades: {
      // From version 1 to 2: `server` became called `host`.
      1: {
        config: ({ server, ...rest }) => ({ ...rest, host: server }),
      },
    },

    test: (config, context) => testMemorySource(sources, config, context),

    async open(config, context) {
      const { source, account } = await reachMemorySource(sources, config, context);
      source.activity.openSessions += 1;
      let open = true;
      const assertOpen = () => {
        if (!open) throw new AppError("internal", "The session is closed");
      };

      const run = (request: ExecuteRequest): ReturnType<typeof plan> => {
        assertOpen();
        const planned = plan(source, account, request);
        const limit = request.limits.maxBytesRead;
        if (limit !== undefined && sizeOf(planned.table.rows, planned.table) > limit) {
          throw new SourceError("limit_exceeded", "The query would read more than allowed", {
            sourceMessage: "bytes read limit exceeded",
          });
        }
        source.activity.queries += 1;
        return planned;
      };

      return {
        async introspect(request) {
          assertOpen();
          assertCanRead(account);
          const all = source.options.tables;
          return {
            resources: all.slice(0, request.maxResources).map((table) => ({
              path: table.path,
              kind: table.kind ?? "table",
              columns: table.columns,
              rowCount: table.rows.length,
              ...(table.description === undefined ? {} : { description: table.description }),
            })),
            truncated: all.length > request.maxResources,
          };
        },

        async estimate(request) {
          assertOpen();
          const limits = { maxRows: 0, maxBatchRows: 1, timeoutMs: 0 };
          const { table } = plan(source, account, { ...request, limits });
          // This source reads the whole table to filter: that is what it costs.
          return { rows: table.rows.length, bytesRead: sizeOf(table.rows, table) };
        },

        async execute(request, call) {
          const { table, rows } = run(request);
          return memoryCursor(source, table, rows, request.limits, call);
        },

        async start(request) {
          const { table, rows } = run(request);
          return { job: source.createJob({ user: account.user, table, rows }).id };
        },

        async check(ticket) {
          assertOpen();
          const job = jobOf(source, account, ticket);
          if (job.stopped) throw new SourceError("unavailable", "The job was stopped");
          if (job.checksLeft > 0) {
            job.checksLeft -= 1;
            return "running";
          }
          return "done";
        },

        async collect(ticket, request, call) {
          assertOpen();
          const job = jobOf(source, account, ticket);
          if (job.stopped || job.checksLeft > 0) {
            throw new SourceError("unavailable", "The job has no result to collect");
          }
          return memoryCursor(source, job.table, job.rows, request.limits, call);
        },

        async stop(ticket) {
          assertOpen();
          const job = jobOf(source, account, ticket);
          if (job.checksLeft > 0 && !job.stopped) source.activity.cancelled += 1;
          job.stopped = true;
        },

        async close() {
          if (!open) return;
          open = false;
          source.activity.openSessions -= 1;
        },
      };
    },
  });
}

/** The job of a receipt. Only the account that launched it sees it. */
function jobOf(source: MemorySource, account: MemoryAccount, ticket: unknown) {
  const id =
    ticket !== null && typeof ticket === "object" && !Array.isArray(ticket)
      ? Reflect.get(ticket, "job")
      : undefined;
  const job = source.job(id);
  if (job.user !== account.user) {
    throw new SourceError("permission", "That job belongs to another credential");
  }
  return job;
}
