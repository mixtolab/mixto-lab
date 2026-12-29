/**
 * Un conector de mentira de la familia `sql`, sobre la fuente en memoria. Declara todas las
 * capacidades y cumple cada una, para que el contrato quede ejercitado entero.
 *
 * Entiende las pocas formas de consulta que arma la suite de conformidad, suficientes para
 * probar que los parámetros viajan aparte del texto y con su tipo:
 *
 *   select * from "tienda"."pedidos" where "cliente" = $1
 *   select * from "tienda"."pedidos" where "total" = CAST($1 AS numeric)
 *   select * from "tienda"."pedidos" where CAST($1 AS bigint) < CAST($2 AS bigint)
 *   select * from "tienda"."pedidos" where "cliente" = 'O''Brien'
 *
 * Su fuente recibe los valores como texto, como una base de verdad: una marca sola toma el tipo
 * de la columna con que se compara y, si no tiene columna al lado, es un texto. Por eso su
 * dialecto declara el nombre de cada tipo (`parameterTypes`) y la marca va con él. En un texto
 * entre comillas simples se repite la comilla, y la barra invertida es un carácter más.
 *
 * Su `settingsVersion` es 2: en la versión 1 el servidor se guardaba como `server`, y la
 * conversión lo pasa a `host`.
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

/** Los datos de conexión de la fuente en memoria. Los comparten los dos conectores de mentira. */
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
    // Los valores le llegan como texto: sin su tipo en la marca, compararía 9 con 10 como textos.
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
  // Llega a la fuente por la red, aunque sea una red de mentira.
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

/** Llega hasta la fuente y presenta la credencial. Cada paso que falla lanza su error. */
export async function reachMemorySource(
  sources: readonly MemorySource[],
  config: Connection,
  context: ConnectorContext,
): Promise<Reached> {
  const endpoint = await context.network.endpoint({ host: config.host, port: config.port });
  const source = sourceAt(sources, endpoint.host, endpoint.port);
  return { source, account: source.signIn(config.user, config.password) };
}

/** La prueba de conexión por pasos, igual para los dos conectores de mentira. */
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
    // Mira todo lo que la cuenta puede escribir, no solo la primera tabla.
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

// ── La consulta ────────────────────────────────────────────────────────────────────────

const WRITE = /^\s*(?:insert|update|delete|drop|create|alter|truncate|merge|grant)\b/i;

function syntax(message: string, sourceMessage: string): SourceError {
  return new SourceError("syntax", message, { sourceMessage });
}

const notUnderstood = (sourceMessage: string) =>
  syntax("The source could not understand the query", sourceMessage);

/** Algo que se compara: una columna, un parámetro (solo o con su tipo) o un texto escrito. */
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

/** El tipo de la fuente que nombra un `CAST`, por el nombre que declara el manifiesto. */
function castKeyOf(typeName: string): ParameterTypeKey {
  const wanted = typeName.trim().replace(/\s+/g, " ").toLowerCase();
  const declared: ParameterTypes = MEMORY_SQL_MANIFEST.dialect.parameterTypes;
  const key = PARAMETER_TYPE_KEYS.find((candidate) => declared[candidate] === wanted);
  if (key === undefined) throw notUnderstood(`type "${wanted}" does not exist`);
  return key;
}

/** Un lector de la consulta, carácter por carácter, como el de una fuente de verdad. */
class QueryReader {
  private at = 0;
  constructor(private readonly text: string) {}

  private skipSpaces(): void {
    while (this.at < this.text.length && /\s/.test(this.text[this.at] ?? "")) this.at += 1;
  }

  /** Termina la consulta, con un punto y coma al final si quiere. Dos sentencias no pasan. */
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

  /** Un nombre: entre comillas dobles, con la comilla repetida, o sin comillas. */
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

  /** Lo que va entre dos comillas. La comilla repetida es la comilla; la barra, un carácter más. */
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

/** El tipo común de lo que nombra un `CAST`: las dos formas de `datetime` son `datetime`. */
function commonTypeOfCast(key: ParameterTypeKey): CommonType {
  return key === "instant" ? "datetime" : key;
}

/** Un valor ya leído: su texto, como lo recibe la fuente, y el tipo que le dio un `CAST`. */
interface SourceValue {
  readonly text: string | null;
  readonly cast?: ParameterTypeKey;
}

/** El valor de un parámetro como texto, que es como esta fuente lo recibe. */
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

/** Lee un texto como valor de un tipo. Lo que no se puede leer es un error de la consulta. */
function readAs(type: CommonType, text: string): unknown {
  try {
    if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
    if (type === "float") return toCommonValue(type, Number(text));
    return toCommonValue(type, text);
  } catch (error) {
    if (!isAppError(error)) throw error;
    // El mensaje no repite el valor: es de quien pregunta.
    throw syntax(
      "A value does not match the type of its column",
      `invalid input syntax for type ${type}`,
    );
  }
}

/** Las filas donde la columna es igual al valor. Una marca sola toma el tipo de la columna. */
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
  // Como en SQL: nada es igual a un valor nulo.
  if (value.text === null) return [];
  const wanted = JSON.stringify(readAs(column.type, value.text));
  return table.rows.filter(
    (row) => JSON.stringify(toCommonValue(column.type, row[index])) === wanted,
  );
}

const NUMERIC: readonly CommonType[] = ["integer", "decimal", "float"];

/**
 * Compara dos valores sin ninguna columna al lado. Sin `CAST`, esta fuente no tiene de dónde
 * sacar su tipo y los compara como textos: es lo que hace una base que recibe los parámetros
 * como texto, y por eso el dialecto declara `parameterTypes`.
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
 * Lee una consulta de las que arma la suite de conformidad y elige las filas: entiende justo
 * esas formas, con nombres entre comillas dobles, marcas `$n` y los nombres de tipo de este
 * dialecto. Lo que no entiende es un error de sintaxis.
 *
 * Sirve a cualquier fuente de mentira en memoria con ese mismo dialecto: quien escribe el arnés
 * de un conector `sql` sin una base de verdad no tiene que escribir su propio lector. `tableAt`
 * dice qué tabla hay en una ruta.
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

/** Entiende la consulta y elige las filas, con el permiso de la cuenta y la sesión de solo lectura. */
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

/** Entrega las filas por lotes, con la pausa de la fuente, y se detiene si se cancela. */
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
      // Con la capacidad `cancel`, cancelar detiene el trabajo en la fuente.
      if (call.signal.aborted) source.activity.cancelled += 1;
    }
  }

  return cursorFromBatches(table.columns, batches(), { stats: () => ({ bytesRead }) });
}

// ── El conector ────────────────────────────────────────────────────────────────────────

export function createMemorySqlConnector(sources: readonly MemorySource[]) {
  return defineConnector({
    manifest: MEMORY_SQL_MANIFEST,

    upgrades: {
      // De la versión 1 a la 2: `server` pasó a llamarse `host`.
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
          // Esta fuente lee la tabla entera para filtrar: eso es lo que cuesta.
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

/** El trabajo de un comprobante. Solo lo ve la cuenta que lo lanzó. */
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
