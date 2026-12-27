/**
 * Una bodega de mentira, en memoria, que habla el mismo protocolo REST que la de verdad (lo
 * justo para el conector): pedir una ficha de acceso con una llave firmada, ensayar una consulta
 * sin ejecutarla, lanzar un trabajo con un nombre elegido, esperar su resultado por páginas,
 * cortarlo, listar el catálogo y preguntar qué permisos se tienen sobre una tabla.
 *
 * Es una función `(Request) => Response`, sin sockets: así el arnés la usa dentro del proceso
 * (los archivos de ayuda de prueba no pueden importar `node:http`, regla 5 de `check-deps`) y
 * una prueba la pone detrás de un servidor local para recorrer también la puerta a la red.
 *
 * Rechaza lo que la fuente de verdad rechaza: una firma que no es de la cuenta, una ficha que no
 * existe o venció, una cuenta sin permiso, un proyecto que no existe, un nombre de tabla que
 * ninguna fuente admite en un conjunto de datos, un tope de bytes que se pasa. Los datos son
 * inventados.
 *
 * Cuenta lo que pasa (`stats`) para que las pruebas puedan afirmar, por ejemplo, que una consulta
 * rechazada por su costo nunca llegó a ejecutarse.
 */
import { createVerify, type KeyObject } from "node:crypto";
import type { CommonValue } from "@mixto/connectors";
import { type Operand, parseSimSql, SimSqlError, type SimStatement } from "./sim-sql";

/** Los tipos de un parámetro que se comparan como números. */
const NUMERIC_TYPES = new Set(["INT64", "NUMERIC", "BIGNUMERIC", "FLOAT64"]);

/** Qué puede hacer una cuenta de la fuente de mentira. */
export type SimAccess = "none" | "read" | "write";

export interface SimAccount {
  readonly email: string;
  readonly publicKey: KeyObject;
  readonly access: SimAccess;
  /**
   * Tablas en que la cuenta puede escribir aunque su acceso sea de lectura, por nombre. En la
   * fuente de verdad un permiso se puede dar tabla por tabla.
   */
  readonly writableTables?: readonly string[];
}

export interface SimColumn {
  readonly name: string;
  /** Tipo como lo escribe la API: `STRING`, `INTEGER`, `NUMERIC`, `TIMESTAMP`... */
  readonly type: string;
}

export interface SimTable {
  readonly dataset: string;
  readonly name: string;
  readonly columns: readonly SimColumn[];
  /** Cada valor en la forma única de su tipo común. */
  readonly rows: readonly (readonly CommonValue[])[];
  /** Cuántos bytes diría la fuente que lee una consulta sobre ella. Por defecto, su tamaño. */
  readonly scanBytes?: number;
  /**
   * Cuántos bytes dice el ensayo, si no es lo mismo que se lee al ejecutar. En la fuente de
   * verdad pasa con las tablas externas, cuyo ensayo puede decir cero.
   */
  readonly dryRunBytes?: number;
  /** Cuánto tarda en terminar un trabajo que la lee. */
  readonly runMs?: number;
}

export interface SimOptions {
  readonly projectId: string;
  readonly accounts: readonly SimAccount[];
  readonly tables: readonly SimTable[];
  /** Cuánto dura una ficha de acceso, en segundos. */
  readonly tokenSeconds?: number;
  /** El reloj, en milisegundos. */
  readonly now?: () => number;
  /**
   * Dónde corren los trabajos. Por defecto `US`. Fuera de las dos ubicaciones de varias
   * regiones (`US` y `EU`), la documentación de la fuente de verdad pide la ubicación para
   * preguntar por un trabajo, leer su resultado o cortarlo. Sin ella, esta contesta que el
   * trabajo no existe.
   */
  readonly location?: string;
  /** Tablas por las que la fuente no deja preguntar los permisos (responde 403), por nombre. */
  readonly permissionCheckDenied?: readonly string[];
  /**
   * Lo que el ensayo y el trabajo dicen que es una consulta, en vez de lo que dice el analizador
   * de mentira: `null` lo deja fuera de la respuesta. Para probar que el conector no deja pasar
   * nada que no sea un `SELECT`, diga lo que diga la fuente.
   */
  readonly statementTypeOf?: (sql: string) => string | null | undefined;
}

export interface SimStats {
  /** Ensayos (`dryRun`): no ejecutan nada. */
  dryRuns: number;
  /** Trabajos que se lanzaron de verdad. */
  jobsStarted: number;
  /** Trabajos que se cortaron antes de terminar. */
  jobsCancelled: number;
  /** Filas que un trabajo borró. */
  rowsDeleted: number;
  /** Fichas de acceso entregadas. */
  tokensIssued: number;
  /** Peticiones a la API que traían una ficha que no vale. */
  rejectedTokens: number;
  /** Pedidos de ficha rechazados por la firma. */
  rejectedAssertions: number;
  /** Veces que se preguntó qué permisos tiene la cuenta sobre una tabla. */
  permissionChecks: number;
}

export interface SimulatedSource {
  handle(request: Request): Promise<Response>;
  readonly stats: Readonly<SimStats>;
  /** Cuántos trabajos siguen corriendo. */
  running(): number;
  /** Las filas de una tabla tal como están ahora. */
  rowsOf(dataset: string, table: string): readonly (readonly CommonValue[])[] | undefined;
  /** Invalida todas las fichas entregadas, como si la fuente las revocara. */
  revokeTokens(): void;
  /** Las peticiones que llegaron, en orden, sin cuerpo ni cabeceras. */
  readonly requests: readonly string[];
}

// ── Respuestas ─────────────────────────────────────────────────────────────────────────

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=UTF-8" },
  });
}

function failure(status: number, reason: string, message: string): Response {
  return json(status, {
    error: { code: status, message, status: reason.toUpperCase(), errors: [{ reason, message }] },
  });
}

function oauthFailure(status: number, error: string, description: string): Response {
  return json(status, { error, error_description: description });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ── Valores en el formato de la API ────────────────────────────────────────────────────

/** Microsegundos desde 1970 de un instante `AAAA-MM-DDTHH:mm:ss[.fracción]Z`. */
function microsOf(instant: string): bigint {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(instant);
  const base = match?.[1];
  if (base === undefined) throw new Error("not an instant");
  const seconds = BigInt(Math.floor(Date.parse(`${base}Z`) / 1000));
  return seconds * 1_000_000n + BigInt((match?.[2] ?? "").padEnd(6, "0") || "0");
}

function wire(type: string, value: CommonValue, int64Timestamps: boolean): unknown {
  if (value === null) return null;
  switch (type) {
    case "TIMESTAMP": {
      const micros = microsOf(String(value));
      return int64Timestamps ? micros.toString() : `${Number(micros) / 1_000_000}`;
    }
    case "JSON":
      return JSON.stringify(value);
    case "INTEGER":
    case "FLOAT":
    case "BOOLEAN":
      return String(value);
    default:
      return String(value);
  }
}

/** Cuánto pesa una fila, más o menos, para decir cuántos bytes leería una consulta. */
function sizeOf(table: SimTable): number {
  return Buffer.byteLength(JSON.stringify(table.rows));
}

// ── Comparar un valor de la tabla con un parámetro ─────────────────────────────────────

interface Bound {
  readonly type: string;
  readonly value: string | null;
}

const TEXT_FAMILY: Readonly<Record<string, string>> = {
  STRING: "text",
  INT64: "number",
  INTEGER: "number",
  FLOAT64: "number",
  FLOAT: "number",
  NUMERIC: "number",
  BIGNUMERIC: "number",
  BOOL: "bool",
  BOOLEAN: "bool",
  DATE: "date",
  DATETIME: "datetime",
  TIMESTAMP: "timestamp",
  TIME: "time",
};

/** Un decimal como entero escalado, para compararlo sin perder cifras. */
function scaled(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new SimSqlError("Invalid numeric value");
  const fraction = (match[3] ?? "").padEnd(40, "0");
  const total = BigInt(`${match[2]}${fraction}`);
  return match[1] === "-" ? -total : total;
}

function same(column: SimColumn, cell: CommonValue, bound: Bound): boolean {
  if (bound.value === null || cell === null) return false;
  const family = TEXT_FAMILY[column.type] ?? "text";
  switch (family) {
    case "number":
      if (column.type === "FLOAT" || column.type === "FLOAT64") {
        return Number(cell) === Number(bound.value);
      }
      return scaled(String(cell)) === scaled(bound.value);
    case "bool":
      return String(cell) === bound.value;
    default:
      return String(cell) === bound.value;
  }
}

/** Dice si un parámetro puede compararse con una columna. Comparar peras con manzanas falla. */
function comparable(column: SimColumn, bound: Bound): boolean {
  const left = TEXT_FAMILY[column.type] ?? "text";
  const right = TEXT_FAMILY[bound.type.toUpperCase()] ?? "text";
  return left === right;
}

// ── La fuente ──────────────────────────────────────────────────────────────────────────

interface Job {
  readonly id: string;
  readonly location: string;
  readonly startedAt: number;
  readonly finishAt: number;
  cancelled: boolean;
  readonly error: { readonly reason: string; readonly message: string } | undefined;
  readonly fields: readonly SimColumn[];
  readonly rows: readonly (readonly CommonValue[])[];
  readonly bytes: number;
  readonly statementType: string | null;
}

interface Session {
  readonly email: string;
  readonly expiresAt: number;
}

/** Las ubicaciones de varias regiones: con ellas no hace falta decir dónde está un trabajo. */
const MULTI_REGIONS = new Set(["US", "EU"]);

/**
 * Los nombres que la fuente admite. Una tabla: letras, marcas, números, conectores, guiones y
 * espacios. Una columna: la documentación de la fuente (nombres flexibles) admite lo mismo y
 * además algunos signos (`&`, `%`, `=`, `+`, `:`, `'`, `<`, `>`, `#`, `|`), y no admite comillas
 * dobles, comillas invertidas, corchetes ni barras invertidas. Aquí se aplica la regla de la
 * tabla a las dos: es más estricta con la columna y deja fuera los mismos nombres raros de la
 * suite, que es lo que importa.
 */
const NAME = /^[\p{L}\p{M}\p{N}\p{Pc}\p{Pd} ]{1,1024}$/u;

export function createSimulatedSource(options: SimOptions): SimulatedSource {
  for (const table of options.tables) {
    const names = [table.dataset, table.name, ...table.columns.map((column) => column.name)];
    for (const name of names) {
      if (!NAME.test(name)) throw new Error("The simulated source does not admit that name");
    }
  }
  const now = options.now ?? (() => Date.now());
  const jobLocation = options.location ?? "US";
  const tokenSeconds = options.tokenSeconds ?? 3600;
  const accounts = new Map(options.accounts.map((account) => [account.email, account]));
  const tables = new Map<string, { table: SimTable; rows: (readonly CommonValue[])[] }>();
  for (const table of options.tables) {
    tables.set(`${table.dataset}\u0000${table.name}`, { table, rows: [...table.rows] });
  }
  const jobs = new Map<string, Job>();
  const sessions = new Map<string, Session>();
  const stats: SimStats = {
    dryRuns: 0,
    jobsStarted: 0,
    jobsCancelled: 0,
    rowsDeleted: 0,
    tokensIssued: 0,
    rejectedTokens: 0,
    rejectedAssertions: 0,
    permissionChecks: 0,
  };
  const requests: string[] = [];
  let counter = 0;

  const isRunning = (job: Job) => !job.cancelled && now() < job.finishAt;
  const running = () => [...jobs.values()].filter(isRunning).length;

  // ── La ficha de acceso ───────────────────────────────────────────────────────────────

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const assertion = form.get("assertion") ?? "";
    const reject = () => {
      stats.rejectedAssertions += 1;
      return oauthFailure(400, "invalid_grant", "Invalid JWT Signature.");
    };
    if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      return oauthFailure(400, "unsupported_grant_type", "Invalid grant_type");
    }
    const parts = assertion.split(".");
    if (parts.length !== 3) return reject();
    const [header, claims, signature] = parts as [string, string, string];
    let head: unknown;
    let body: unknown;
    try {
      head = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
      body = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
    } catch {
      return reject();
    }
    if (!isRecord(head) || !isRecord(body) || head.alg !== "RS256") return reject();
    const account = typeof body.iss === "string" ? accounts.get(body.iss) : undefined;
    if (account === undefined) return reject();
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(account.publicKey, Buffer.from(signature, "base64url"));
    // La firma, el destinatario y el vencimiento tienen que calzar.
    if (!valid || body.aud !== request.url) return reject();
    if (typeof body.exp !== "number" || body.exp * 1000 <= now()) return reject();
    stats.tokensIssued += 1;
    counter += 1;
    const value = `ya29.sim-${counter}-${Math.random().toString(16).slice(2, 14)}`;
    sessions.set(value, { email: account.email, expiresAt: now() + tokenSeconds * 1000 });
    return json(200, { access_token: value, expires_in: tokenSeconds, token_type: "Bearer" });
  }

  // ── La API ───────────────────────────────────────────────────────────────────────────

  function accountOf(request: Request): SimAccount | undefined {
    const header = request.headers.get("authorization") ?? "";
    const value = header.startsWith("Bearer ") ? header.slice(7) : "";
    const session = sessions.get(value);
    if (session === undefined || session.expiresAt <= now()) return undefined;
    return accounts.get(session.email);
  }

  function resolveTable(path: readonly string[]) {
    const parts = [...path];
    if (parts.length === 3) {
      const project = parts.shift();
      if (project !== options.projectId) {
        return { error: failure(404, "notFound", `Not found: Project ${project}`) };
      }
    }
    const [dataset, name] = parts;
    const found = tables.get(`${dataset}\u0000${name}`);
    if (found === undefined) {
      return {
        error: failure(
          404,
          "notFound",
          `Not found: Table ${options.projectId}:${dataset}.${name} was not found in location ${jobLocation}`,
        ),
      };
    }
    return { entry: found };
  }

  interface Bounds {
    readonly bounds: readonly Bound[];
  }

  function boundsOf(configuration: Record<string, unknown>): Bounds {
    const query = isRecord(configuration.query) ? configuration.query : {};
    const list = Array.isArray(query.queryParameters) ? query.queryParameters : [];
    return {
      bounds: list.map((raw: unknown): Bound => {
        const item = isRecord(raw) ? raw : {};
        const type = isRecord(item.parameterType) ? item.parameterType.type : undefined;
        const value = isRecord(item.parameterValue) ? item.parameterValue.value : undefined;
        return {
          type: typeof type === "string" ? type : "STRING",
          value: typeof value === "string" ? value : null,
        };
      }),
    };
  }

  /** Planea una consulta: a qué tabla va, qué filas trae y cuántos bytes leería. */
  function plan(
    statement: SimStatement,
    bounds: readonly Bound[],
  ):
    | { error: Response }
    | {
        fields: readonly SimColumn[];
        rows: readonly (readonly CommonValue[])[];
        bytes: number;
        dryRunBytes: number;
        runMs: number;
        entry?: { table: SimTable; rows: (readonly CommonValue[])[] };
        matching: (row: readonly CommonValue[]) => boolean;
      } {
    if (bounds.length !== statement.paramCount) {
      return {
        error: failure(
          400,
          "invalidQuery",
          `Query parameter count (${bounds.length}) does not match the marks in the query (${statement.paramCount})`,
        ),
      };
    }
    if (statement.table === undefined) {
      return {
        fields: [{ name: "f0_", type: "INTEGER" }],
        rows: [[Number(statement.select?.constant ?? 1)]],
        bytes: 0,
        dryRunBytes: 0,
        runMs: 0,
        matching: () => true,
      };
    }
    const resolved = resolveTable(statement.table);
    if (resolved.error !== undefined) return { error: resolved.error };
    const entry = resolved.entry;
    if (entry === undefined) return { error: failure(500, "internalError", "Table lookup failed") };
    const { table } = entry;
    let matching: (row: readonly CommonValue[]) => boolean = () => true;
    const boundOf = (value: Operand): Bound => {
      if (value.kind === "param") return bounds[value.index] ?? { type: "STRING", value: null };
      if (value.kind === "text") return { type: "STRING", value: value.value };
      return { type: "INT64", value: value.value };
    };
    if (statement.where?.kind === "values") {
      // Dos valores sin columna al lado: cada parámetro llega con el tipo que manda el protocolo.
      const left = boundOf(statement.where.left);
      const right = boundOf(statement.where.right);
      const numeric = NUMERIC_TYPES.has(left.type) && NUMERIC_TYPES.has(right.type);
      if (left.type !== right.type && !numeric) {
        return {
          error: failure(
            400,
            "invalidQuery",
            `No matching signature for operator < for argument types: ${left.type}, ${right.type} at [1:1]`,
          ),
        };
      }
      const holds =
        left.value !== null &&
        right.value !== null &&
        (numeric ? Number(left.value) < Number(right.value) : left.value < right.value);
      matching = () => holds;
    } else if (statement.where !== undefined) {
      const { column, value } = statement.where;
      const position = table.columns.findIndex((candidate) => candidate.name === column);
      const found = table.columns[position];
      if (found === undefined) {
        return {
          error: failure(400, "invalidQuery", `Unrecognized name: ${column} at [1:1]`),
        };
      }
      const bound = boundOf(value);
      if (!comparable(found, bound)) {
        return {
          error: failure(
            400,
            "invalidQuery",
            `No matching signature for operator = for argument types: ${found.type}, ${bound.type} at [1:1]`,
          ),
        };
      }
      matching = (row) => {
        try {
          return same(found, row[position] ?? null, bound);
        } catch {
          return false;
        }
      };
    }
    const bytes = table.scanBytes ?? sizeOf(table);
    return {
      fields: table.columns,
      rows: entry.rows,
      bytes,
      dryRunBytes: table.dryRunBytes ?? bytes,
      runMs: table.runMs ?? 0,
      entry,
      matching,
    };
  }

  function statementOf(
    configuration: Record<string, unknown>,
  ): { statement: SimStatement; statementType: string | null } | Response {
    const sql = isRecord(configuration.query) ? configuration.query.query : undefined;
    if (typeof sql !== "string") return failure(400, "invalid", "Query text is required");
    try {
      const statement = parseSimSql(sql);
      const told = options.statementTypeOf?.(sql);
      return { statement, statementType: told === undefined ? statement.statementType : told };
    } catch (error) {
      if (error instanceof SimSqlError) return failure(400, "invalidQuery", error.message);
      throw error;
    }
  }

  function jobResource(job: Job, dryRun: boolean) {
    const done = !isRunning(job);
    return {
      kind: "bigquery#job",
      jobReference: { projectId: options.projectId, jobId: job.id, location: job.location },
      status: {
        state: done ? "DONE" : "RUNNING",
        ...(done && job.error !== undefined
          ? { errorResult: { reason: job.error.reason, message: job.error.message } }
          : {}),
      },
      statistics: {
        totalBytesProcessed: String(job.bytes),
        query: {
          ...(job.statementType === null ? {} : { statementType: job.statementType }),
          totalBytesProcessed: String(job.bytes),
          totalBytesProcessedAccuracy: dryRun ? "UPPER_BOUND" : "PRECISE",
        },
      },
    };
  }

  async function insertJob(account: SimAccount, body: Record<string, unknown>): Promise<Response> {
    const configuration = isRecord(body.configuration) ? body.configuration : {};
    const parsed = statementOf(configuration);
    if (parsed instanceof Response) return parsed;
    const { statement, statementType } = parsed;
    const { bounds } = boundsOf(configuration);
    const planned = plan(statement, bounds);
    if ("error" in planned) return planned.error;
    const dryRun = configuration.dryRun === true;
    const reference = isRecord(body.jobReference) ? body.jobReference : {};
    counter += 1;
    const id = typeof reference.jobId === "string" ? reference.jobId : `dry_${counter}`;
    const base = {
      id,
      location: jobLocation,
      fields: planned.fields,
      bytes: planned.bytes,
      statementType,
      cancelled: false,
    };
    if (dryRun) {
      stats.dryRuns += 1;
      const job: Job = {
        ...base,
        bytes: planned.dryRunBytes,
        startedAt: now(),
        finishAt: now(),
        error: undefined,
        rows: [],
      };
      return json(200, { ...jobResource(job, true), schema: { fields: planned.fields } });
    }
    if (jobs.has(id)) return failure(409, "duplicate", "Already Exists: Job");
    // Una escritura de verdad solo la hace una cuenta que puede escribir.
    if (statementType !== "SELECT" && account.access !== "write") {
      return failure(403, "accessDenied", "Access Denied: the account cannot modify data");
    }
    stats.jobsStarted += 1;
    const startedAt = now();
    const cap = isRecord(configuration.query) ? configuration.query.maximumBytesBilled : undefined;
    const timeout = Number(configuration.jobTimeoutMs ?? Number.POSITIVE_INFINITY);
    let error: Job["error"];
    let duration = planned.runMs;
    if (typeof cap === "string" && Number(cap) < planned.bytes) {
      error = {
        reason: "bytesBilledLimitExceeded",
        message: `Query exceeded limit for bytes billed: ${cap}. ${planned.bytes} or higher required.`,
      };
      duration = 0;
    } else if (timeout < planned.runMs) {
      error = { reason: "timeout", message: "Job timed out" };
      duration = timeout;
    }
    let rows = planned.rows.filter(planned.matching);
    if (
      statement.statementType === "DELETE" &&
      planned.entry !== undefined &&
      error === undefined
    ) {
      const removed = rows.length;
      const keep = planned.entry.rows.filter((row) => !planned.matching(row));
      planned.entry.rows.splice(0, planned.entry.rows.length, ...keep);
      stats.rowsDeleted += removed;
      rows = [];
    }
    if (statement.limit !== undefined) rows = rows.slice(0, statement.limit);
    const job: Job = {
      ...base,
      startedAt,
      finishAt: startedAt + duration,
      error,
      rows,
    };
    jobs.set(id, job);
    return json(200, jobResource(job, false));
  }

  async function results(job: Job, url: URL, signal: AbortSignal): Promise<Response> {
    const wait = Math.min(Number(url.searchParams.get("timeoutMs") ?? 10_000), 30_000);
    const deadline = now() + wait;
    while (isRunning(job) && now() < deadline) {
      if (signal.aborted) throw signal.reason;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const reference = { projectId: options.projectId, jobId: job.id, location: job.location };
    if (isRunning(job))
      return json(200, {
        kind: "bigquery#getQueryResultsResponse",
        jobComplete: false,
        jobReference: reference,
      });
    if (job.cancelled) {
      return failure(400, "stopped", "Job execution was cancelled: User requested cancellation");
    }
    if (job.error !== undefined) return failure(400, job.error.reason, job.error.message);
    const size = Math.max(1, Math.min(Number(url.searchParams.get("maxResults") ?? 50), 10_000));
    const start = Number(url.searchParams.get("pageToken") ?? 0);
    const int64 = url.searchParams.get("formatOptions.useInt64Timestamp") === "true";
    const page = job.rows.slice(start, start + size);
    const next = start + size < job.rows.length ? String(start + size) : undefined;
    return json(200, {
      kind: "bigquery#getQueryResultsResponse",
      jobComplete: true,
      jobReference: reference,
      schema: { fields: job.fields.map((f) => ({ name: f.name, type: f.type, mode: "NULLABLE" })) },
      totalRows: String(job.rows.length),
      totalBytesProcessed: String(job.bytes),
      rows: page.map((row) => ({
        f: row.map((cell, index) => ({
          v: wire(job.fields[index]?.type ?? "STRING", cell, int64),
        })),
      })),
      ...(next === undefined ? {} : { pageToken: next }),
    });
  }

  function listPage(items: readonly unknown[], url: URL, key: string): Response {
    const size = Math.max(1, Number(url.searchParams.get("maxResults") ?? 50));
    const start = Number(url.searchParams.get("pageToken") ?? 0);
    const page = items.slice(start, start + size);
    return json(200, {
      [key]: page,
      totalItems: items.length,
      ...(start + size < items.length ? { nextPageToken: String(start + size) } : {}),
    });
  }

  async function api(request: Request, url: URL): Promise<Response> {
    const account = accountOf(request);
    if (account === undefined) {
      stats.rejectedTokens += 1;
      return failure(401, "authError", "Invalid Credentials");
    }
    // /bigquery/v2/projects/{p}/...
    const rest = url.pathname
      .replace(/^.*?\/bigquery\/v2\//, "")
      .split("/")
      .map(decodeURIComponent);
    const [root, project, collection, id, action] = rest;
    if (root !== "projects" || project === undefined) return failure(404, "notFound", "Not found");
    if (account.access === "none") {
      return failure(
        403,
        "accessDenied",
        `Access Denied: Project ${project}: User does not have bigquery.jobs.create permission`,
      );
    }
    if (project !== options.projectId) {
      return failure(404, "notFound", `Not found: Project ${project}`);
    }
    const method = request.method;
    /** Un trabajo por su nombre, con la ubicación que pide la fuente de verdad. */
    const jobOf = (name: string): Job | undefined => {
      const job = jobs.get(name);
      if (job === undefined || MULTI_REGIONS.has(job.location)) return job;
      return url.searchParams.get("location") === job.location ? job : undefined;
    };
    if (collection === "jobs" && id === undefined && method === "POST") {
      const body: unknown = await request.json();
      return insertJob(account, isRecord(body) ? body : {});
    }
    if (collection === "jobs" && id !== undefined && action === "cancel" && method === "POST") {
      const job = jobOf(id);
      if (job === undefined) return failure(404, "notFound", `Not found: Job ${project}:${id}`);
      if (isRunning(job)) {
        job.cancelled = true;
        stats.jobsCancelled += 1;
      }
      return json(200, { kind: "bigquery#jobCancelResponse", job: jobResource(job, false) });
    }
    if (collection === "jobs" && id !== undefined && action === undefined && method === "GET") {
      const job = jobOf(id);
      if (job === undefined) return failure(404, "notFound", `Not found: Job ${project}:${id}`);
      return json(200, jobResource(job, false));
    }
    if (collection === "queries" && id !== undefined && method === "GET") {
      const job = jobOf(id);
      if (job === undefined) return failure(404, "notFound", `Not found: Job ${project}:${id}`);
      return results(job, url, request.signal);
    }
    if (collection === "datasets" && id === undefined && method === "GET") {
      const names = [...new Set([...tables.values()].map(({ table }) => table.dataset))].sort();
      return listPage(
        names.map((datasetId) => ({ datasetReference: { projectId: project, datasetId } })),
        url,
        "datasets",
      );
    }
    if (collection === "datasets" && id !== undefined && action === "tables" && rest.length === 5) {
      const list = [...tables.values()]
        .filter(({ table }) => table.dataset === id)
        .map(({ table }) => ({
          tableReference: { projectId: project, datasetId: id, tableId: table.name },
          type: "TABLE",
        }));
      return listPage(list, url, "tables");
    }
    if (collection === "datasets" && id !== undefined && action !== undefined) {
      return tableRoute(account, project, id, rest.slice(4));
    }
    return failure(404, "notFound", "Not found");
  }

  function tableRoute(
    account: SimAccount,
    project: string,
    dataset: string,
    rest: readonly string[],
  ): Response {
    // rest: ["tables", "<tabla>"] o ["tables", "<tabla>:testIamPermissions"]
    const [, last] = rest;
    if (last === undefined) return failure(404, "notFound", "Not found");
    const [name, verb] = last.split(":");
    const entry = tables.get(`${dataset}\u0000${name}`);
    if (entry === undefined) {
      return failure(404, "notFound", `Not found: Table ${project}:${dataset}.${name}`);
    }
    const { table } = entry;
    if (verb === "testIamPermissions") {
      stats.permissionChecks += 1;
      if (options.permissionCheckDenied?.includes(table.name)) {
        return failure(403, "accessDenied", `Access Denied: Table ${project}:${dataset}.${name}`);
      }
      const writes =
        account.access === "write" || (account.writableTables?.includes(table.name) ?? false);
      return json(200, {
        permissions: writes ? ["bigquery.tables.updateData", "bigquery.tables.delete"] : [],
      });
    }
    return json(200, {
      kind: "bigquery#table",
      tableReference: { projectId: project, datasetId: dataset, tableId: table.name },
      type: "TABLE",
      numRows: String(entry.rows.length),
      schema: {
        fields: table.columns.map((c) => ({ name: c.name, type: c.type, mode: "NULLABLE" })),
      },
    });
  }

  return {
    stats,
    requests,
    running,
    rowsOf: (dataset, table) => tables.get(`${dataset}\u0000${table}`)?.rows,
    revokeTokens: () => sessions.clear(),
    async handle(request) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/token" && request.method === "POST") return token(request);
      if (url.pathname.includes("/bigquery/v2/")) return api(request, url);
      return failure(404, "notFound", "Not found");
    },
  };
}
