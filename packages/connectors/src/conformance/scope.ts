/**
 * Lo que tiene a mano cada comprobación de la suite: el conector ya revisado, la fuente de
 * prueba, contextos que anotan todo lo que el conector escribe, y ayudas para consultar y leer.
 *
 * Todo lo que el conector devuelve o lanza queda anotado (`RunRecord`): al final, la suite
 * busca ahí los secretos y revisa que no haya usado la red sin declararlo.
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

// ── Cómo termina una comprobación ──────────────────────────────────────────────────────

/** La comprobación encontró algo que el contrato no permite. */
export class CheckFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckFailure";
  }
}

/** La comprobación no aplica a este conector. El motivo queda en el informe. */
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

/** Corta un texto largo para el informe. */
export function clip(text: string, max = 200): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Un error en pocas palabras, para el informe. Los secretos se quitan después, al armarlo. */
export function describeError(error: unknown): string {
  const errorClass = sourceErrorClass(error);
  if (errorClass !== null && isAppError(error)) {
    return `source error "${errorClass}" (${clip(error.message, 120)})`;
  }
  if (isAppError(error)) return `${error.code} error (${clip(error.message, 160)})`;
  if (error instanceof Error) return `${error.name} (${clip(error.message, 160)})`;
  return clip(String(error), 160);
}

// ── Lo anotado durante la corrida ──────────────────────────────────────────────────────

export interface LoggedLine {
  readonly level: string;
  readonly msg: string;
  readonly fields: unknown;
}

export interface RunRecord {
  /** Lo que el conector devolvió y puede llevar texto: diagnósticos, catálogos, filas. */
  readonly outputs: unknown[];
  /** Lo que el conector lanzó, tal cual. */
  readonly errors: unknown[];
  readonly logged: LoggedLine[];
  /** Cuántas veces el conector pidió la red. */
  networkUses: number;
}

export function newRunRecord(): RunRecord {
  return { outputs: [], errors: [], logged: [], networkUses: 0 };
}

// ── El alcance de una comprobación ─────────────────────────────────────────────────────

export interface ReadResult {
  readonly columns: readonly ColumnInfo[];
  readonly rows: readonly Row[];
  readonly batchSizes: readonly number[];
}

/** Límites amplios, para cuando la comprobación no mira los límites. */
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
  /** Las sesiones que abrió esta comprobación y siguen abiertas. Se cierran al terminar. */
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

  /** Un contexto nuevo: anota lo que el conector escribe y cuántas veces pide la red. */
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

  /** Anota lo que lanzó el conector y lo vuelve a lanzar. */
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

  /** Abre una sesión que anota lo que lanza y lo que devuelve. Se cierra sola al terminar. */
  async open(config: FieldValues = this.source.config): Promise<ConnectorSession> {
    const raw = await this.noted(() => this.connector.open(config, this.context()));
    const session = this.watch(raw);
    this.sessions.add(session);
    return session;
  }

  /** La sesión tal cual la entregó el conector, para mirar qué métodos trae. */
  async openRaw(config: FieldValues = this.source.config): Promise<ConnectorSession> {
    const raw = await this.noted(() => this.connector.open(config, this.context()));
    this.sessions.add(raw);
    return raw;
  }

  async close(session: ConnectorSession): Promise<void> {
    this.sessions.delete(session);
    await this.noted(() => session.close());
  }

  /** Cierra lo que haya quedado abierto. No espera más de lo razonable. */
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
   * La misma sesión, con cada método envuelto para anotar lo que lanza y lo que devuelve. Los
   * métodos se buscan por nombre, así también sirven los que vienen de una clase.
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
    // Las columnas y las filas también son algo que el conector devuelve: quedan anotadas.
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

  // ── Las tablas de la suite ───────────────────────────────────────────────────────────

  table(key: FixtureTableKey): FixtureTable {
    const table = this.fixture.tables.find((t) => t.key === key);
    if (!table) throw new AppError("internal", `The conformance fixture has no table ${key}`);
    return table;
  }

  /** La ruta de una tabla de la suite. Falla si la fuente de prueba no la creó. */
  pathOf(key: FixtureTableKey): readonly string[] {
    const path = this.source.path(key);
    if (path === undefined || path.length === 0) {
      fail(`the test source did not create the "${key}" table`);
    }
    return path;
  }

  /** Lo que la fuente de prueba dice que hay que pedir para leer una tabla (`tabular`, `api`). */
  readOf(key: FixtureTableKey): FixtureRead {
    const read = this.source.read?.(key);
    if (!read) fail(`the test source does not say how to read the "${key}" table`);
    return read;
  }

  // ── Consultas (familia sql) ──────────────────────────────────────────────────────────

  /** El dialecto del conector. Solo lo tiene la familia `sql`. */
  dialect(): SqlDialect {
    if (this.manifest.family !== "sql") {
      throw new AppError("internal", "Only a sql connector receives queries");
    }
    return this.manifest.dialect;
  }

  /** Un valor en el texto: la marca del dialecto, o lo que escribe `literal` si no tiene. */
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
   * `SELECT * FROM <tabla> WHERE <columna> = <valor>`. El valor viaja aparte, con la marca del
   * dialecto; si el dialecto no tiene parámetros, lo escribe `literal`, del conector.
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
   * `SELECT * FROM <tabla> WHERE <valor> < <valor>`: dos parámetros sin ninguna columna al lado
   * que les dé tipo. Trae todas las filas o ninguna, según cómo los compare la fuente.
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
   * `SELECT * FROM <tabla> WHERE <columna> = '<texto>'`, con el texto escrito en la consulta
   * como dice el `stringEscape` del dialecto. Solo lo usa la suite, para comprobar que lo
   * declarado es lo que lee la fuente: el motor nunca pega un valor en el texto.
   */
  selectWhereText(path: readonly string[], column: string, text: string): string {
    const dialect = this.dialect();
    const written =
      dialect.stringEscape === "backslash"
        ? // Primero la barra: si no, la que se antepone a la comilla se escaparía de nuevo.
          text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
        : text.replaceAll("'", "''");
    return `${this.selectAll(path)} WHERE ${quoteIdentifier(dialect, column)} = '${written}'`;
  }

  // ── Leer ─────────────────────────────────────────────────────────────────────────────

  /**
   * Lee un resultado entero y lo cierra. Es tolerante: los lotes vacíos se saltan. Las reglas
   * del protocolo de lotes las revisa su propia comprobación.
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

  /** Ejecuta una consulta (`sql`) y la lee entera. */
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

  /** Lee una tabla de la suite, con la consulta o la lectura que corresponda a la familia. */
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

/** Si algo tiene la forma de un resultado que se puede leer y cerrar. */
export function isCursor(value: unknown): value is ResultCursor {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "next") === "function" &&
    typeof Reflect.get(value, "close") === "function"
  );
}

/** Espera una promesa, pero no más que `ms`. Al pasarse, falla la comprobación. */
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
