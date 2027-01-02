/**
 * The connector contract: what the product asks of any data source.
 *
 * A connector is three things:
 * - Its manifest (`manifest.ts`): what it declares about itself.
 * - `test`: tests a connection and returns a diagnosis by steps.
 * - `open`: opens a session against the source. The other methods go on the session.
 *
 * Session rules, the same for all connectors:
 * - A session serves one call at a time, and while a result stays open the session is busy: it
 *   receives no other call until that result is closed. To query in parallel more sessions are
 *   opened; how many and for how long is decided by the caller, not the connector.
 * - Whoever opens a session always closes it, also after an error or cancelling. Closing the
 *   session also releases the results that were left open.
 * - The connector keeps nothing between sessions and sees nothing of the app: not the database, not
 *   the cache, not other connections. It receives its connection data already validated and a
 *   context.
 * - It never opens a network connection on its own: it asks for the destination from
 *   `context.network`.
 * - It never writes a secret in an error or in the log.
 *
 * Which methods the session has depends on what the manifest declares:
 * - `sql` family: `execute`. `tabular` and `api` families: `read`.
 * - `catalog`: `introspect`. `estimate`: `estimate`.
 * - `async_jobs`: `start`, `check`, `collect` and `stop`.
 *
 * Errors: a problem of the source is thrown as `SourceError`, with one of the seven classes.
 * Anything else the connector throws is treated as a failure of its own. The original message of
 * the source does not go out through the API on its own: the route delivers it to whoever has
 * permission.
 *
 * Cancelling: each call receives a signal. When it fires, the pending call must end soon, with any
 * error, and release what it had. With the `cancel` capability, the work at the source is also
 * stopped; without it, the caller abandons the result.
 */
import { AppError, isAppError, type Logger } from "@mixto/core";
import type { SourceErrorData } from "./errors";
import { toSourceErrorData } from "./errors";
import { assertFieldValues, type ConnectorField, type FieldValues } from "./fields";
import { assertExecutionLimits, assertMaxResources } from "./limits";
import {
  type Capability,
  type ConfigOf,
  type ConnectorManifest,
  parseManifest,
  type ResourceOptionsOf,
} from "./manifest";
import type { ColumnInfo, CommonType, CommonValue, JsonValue, Row } from "./values";

// ── What the connector receives ─────────────────────────────────────────────────────────

/** Where the connector wants to connect, just as the person wrote it. */
export interface NetworkTarget {
  readonly host: string;
  readonly port: number;
}

/** Where it really must connect. */
export interface NetworkEndpoint {
  /** An already checked address, or a local end if there is a transport in between. */
  readonly host: string;
  readonly port: number;
  /** The name the person wrote: it is the one checked in the certificate. */
  readonly serverName: string;
}

/** A name with one or more servers behind it, listed in the DNS (SRV records). */
export interface NetworkService {
  readonly host: string;
  /** The service name, without its underscore: `mongodb` asks for `_mongodb._tcp`. */
  readonly service: string;
}

/**
 * A connector's only gateway to the network. Whoever implements it checks each destination after
 * resolving the name and before connecting, and it is also the point where a transport (a tunnel)
 * is added without touching any connector.
 */
export interface ConnectorNetwork {
  /**
   * Prepares the path to a server and says where to connect. A destination not permitted is
   * rejected with a `SourceError` of class `configuration`.
   */
  endpoint(target: NetworkTarget): Promise<NetworkEndpoint>;
  /**
   * Asks the DNS which servers provide a service. The answer is **where one wants to go, not where
   * one may go**: each server still has to be requested from `endpoint`, as if a person had typed
   * it. Nothing is stored: every call asks again (ADR 0293).
   *
   * It is optional because not every path can ask (a tunnel, for example). The app always provides
   * it; whoever uses it says what happens when it is missing.
   */
  discover?(service: NetworkService): Promise<readonly NetworkTarget[]>;
  /** A `fetch` that checks the destination on each hop, also after a redirect. */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
}

/** The app's log. It hides secrets, but the connector must not write them all the same. */
export type ConnectorLog = Pick<Logger, "debug" | "info" | "warn" | "error">;

/** What a connector receives on testing a connection or opening a session. */
export interface ConnectorContext {
  /**
   * Cancels the test or the opening, and nothing else: once open, the session does not depend on
   * this signal. Each call on the session brings its own.
   */
  readonly signal: AbortSignal;
  /** It serves as long as the session lasts, in case the connector needs to connect again. */
  readonly network: ConnectorNetwork;
  /** It serves as long as the session lasts. */
  readonly log: ConnectorLog;
}

/** What comes with each call on a session. */
export interface CallOptions {
  readonly signal: AbortSignal;
}

// ── Queries ──────────────────────────────────────────────────────────────────────────

/** Types the value of a parameter can have. */
export const PARAM_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
] as const satisfies readonly CommonType[];

export type ParamType = (typeof PARAM_TYPES)[number];

/**
 * A value that goes along with the query. It travels apart from the text, with its type, so that
 * the source receives it as a parameter of its own. The value goes in the single form of its common
 * type.
 */
export type QueryParam = {
  [T in ParamType]: {
    /** Name set by the engine (`p1`, `p2`), not by the person. */
    readonly name: string;
    readonly type: T;
    readonly value: CommonValue<T>;
  };
}[ParamType];

/**
 * Limits of an execution. The caller enforces them anyway; the connector receives them to ask less
 * work of the source when it can.
 *
 * Each one is a finite number greater than 0. The contract enforces it before calling the connector
 * (`checkConnector`, ADR 0106): a `NaN`, an infinity, a 0, a negative or something that is not a
 * number never reaches the connector, in any method that receives limits (`execute`, `read`,
 * `start` and `collect`; `introspect` checks its `maxResources` the same way). What arrives is a
 * frozen copy with only these four.
 */
export interface ExecutionLimits {
  /**
   * Rows that are going to be read, including the extra row with which the cut is detected. The
   * connector may stop producing rows after this amount, never before.
   */
  readonly maxRows: number;
  /** Rows per batch, at most. */
  readonly maxBatchRows: number;
  /** Time left to finish, in milliseconds. When it is up, the call is cancelled. */
  readonly timeoutMs: number;
  /** Cap of bytes the source may read, for sources that charge per read. */
  readonly maxBytesRead?: number;
}

/** A query ready for the source: a single read statement. */
export interface ExecuteRequest {
  /** The final text, with the parameter placeholders in the dialect style. */
  readonly sql: string;
  /** The values, in the order of their placeholders. */
  readonly params: readonly QueryParam[];
  readonly limits: ExecutionLimits;
  /**
   * The first row of the answer is only known after reading everything: it is a total, or one row for each
   * group. A source that works such an answer out faster when it is told it will not be stopped halfway can do
   * it (ADR 0482). It changes neither the rows nor how they are delivered, and ignoring it is right.
   */
  readonly whole?: boolean;
}

export interface EstimateRequest {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}

/** What a query would cost, without running it. It brings at least one of the two figures. */
export interface Estimate {
  readonly bytesRead?: number;
  readonly rows?: number;
}

/** What the source reports of an execution. */
export interface SourceStats {
  readonly bytesRead?: number;
}

/**
 * A result that is read in batches. Whoever asks for it always calls `close`, whether they read all
 * of it, a part or nothing.
 */
export interface ResultCursor {
  readonly columns: readonly ColumnInfo[];
  /**
   * The next batch, with at least one row, or `null` when there are no more. Each row brings one
   * value per column, in the single form of its type. It is called one at a time.
   */
  next(): Promise<readonly Row[] | null>;
  /** What the source reported so far. It is complete when `next` returned `null`. */
  stats(): SourceStats;
  /** Releases everything the result had taken. Calling it twice is not an error. */
  close(): Promise<void>;
}

// ── Catalog ───────────────────────────────────────────────────────────────────────────

export const RESOURCE_KINDS = ["table", "view", "other"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** Something of the source that has rows and columns: a table, a view, a file, a sheet. */
export interface CatalogResource {
  /**
   * Where it is, from the general to the particular, with the source's names:
   * `["ventas", "pedidos"]`. Each source has whatever depth it has.
   */
  readonly path: readonly string[];
  readonly kind: ResourceKind;
  /** Its columns, if they are known without reading the resource. */
  readonly columns?: readonly ColumnInfo[];
  /** The comment it has in the source. */
  readonly description?: string;
  /** How many rows it has, more or less, if the source says it without counting them. */
  readonly rowCount?: number;
}

export interface IntrospectRequest {
  /**
   * How many resources to return at most. A finite number greater than 0, like the limits of an
   * execution: the contract checks it before calling the connector (ADR 0106).
   */
  readonly maxResources: number;
}

export interface Catalog {
  readonly resources: readonly CatalogResource[];
  /** The source has more resources than those returned. */
  readonly truncated: boolean;
}

// ── Reading a resource (tabular and api families) ─────────────────────────────────────

/** Content a person uploaded, for example a file. */
export interface UploadedContent {
  /** The name it was uploaded with. */
  readonly name: string;
  /** Size in bytes. */
  readonly size: number;
  /** The content, from start to end. It can be asked for more than once. */
  stream(): AsyncIterable<Uint8Array>;
}

export interface ReadRequest<Options = FieldValues> {
  /**
   * The catalog resource being read. It is missing when the options or what was uploaded define it.
   */
  readonly resource?: readonly string[];
  /**
   * The resource options, already validated against the manifest fields and with their default
   * values. The contract does it before calling the connector (`checkConnector`): with options that
   * do not match, `read` is not even called.
   */
  readonly options: Options;
  /**
   * Types a person corrected, by column name. The connector delivers those columns with that type,
   * or fails with a `configuration` class error if the content does not allow it.
   */
  readonly typeOverrides?: Readonly<Record<string, CommonType>>;
  /** The uploaded content, when the manifest declares `resource.upload`. */
  readonly upload?: UploadedContent;
  readonly limits: ExecutionLimits;
}

// ── Jobs collected later (`async_jobs` capability) ───────────────────────────

/**
 * The receipt of a launched job. It is small plain data that is kept between calls. It carries no
 * secrets, and serves from any session of the same connection.
 */
export type JobTicket = JsonValue;

export const JOB_STATES = ["running", "done"] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface CollectRequest {
  readonly limits: ExecutionLimits;
}

// ── Connection test ─────────────────────────────────────────────────────────────────

/**
 * The steps of a connection test, in order. A connector reports those that apply to it:
 * - `resolve`: finding the server by its name.
 * - `connect`: opening the connection.
 * - `authenticate`: presenting the credential.
 * - `read`: checking that the credential can read.
 * - `write_check`: finding out whether the credential can also write.
 *
 * Those that do not apply to it are not reported: a local source, without a network, has no
 * `resolve`, and one without a credential has no `authenticate`. No step is mandatory, except that
 * there is at least one.
 */
export const TEST_STEPS = ["resolve", "connect", "authenticate", "read", "write_check"] as const;
export type TestStep = (typeof TEST_STEPS)[number];

export const TEST_STEP_STATUSES = ["passed", "failed", "skipped"] as const;
export type TestStepStatus = (typeof TEST_STEP_STATUSES)[number];

export interface TestStepResult {
  readonly step: TestStep;
  readonly status: TestStepStatus;
  /**
   * Why it failed, when it failed, with the original message of the source: the diagnosis is for
   * whoever administers the connection.
   */
  readonly error?: SourceErrorData;
}

/**
 * Whether the credential can write to the source. The product only reads, and the credential is the
 * only real guarantee of that: that is why the test finds it out and the interface warns about it.
 *
 * - `detected`: at least one write permission was found.
 * - `not_detected`: the connector checked everything its source lets be checked and found none. It
 *   is not a guarantee (a function of the source may write), but it is a complete check.
 * - `unknown`: it could not be found out, or only a part was checked and there was none there.
 *   Whoever looks at a single table, or cuts at a cap, does not say `not_detected`.
 */
export const WRITE_ACCESS = ["detected", "not_detected", "unknown"] as const;
export type WriteAccess = (typeof WRITE_ACCESS)[number];

export interface TestReport {
  /** No step failed. */
  readonly ok: boolean;
  readonly steps: readonly TestStepResult[];
  readonly writeAccess: WriteAccess;
  /** The version the source reports, to show. */
  readonly sourceVersion?: string;
}

/**
 * Is a connection that passed its test left unqueried? It happens if the connector asks for a
 * credential that does not write (`requiresReadOnlyCredential`) and the test did not end up
 * confirming it. A test that failed already says why it is no good.
 */
export function refusesQueries(
  manifest: Pick<ConnectorManifest, "requiresReadOnlyCredential">,
  report: Pick<TestReport, "ok" | "writeAccess">,
): boolean {
  return (
    manifest.requiresReadOnlyCredential === true &&
    report.ok &&
    report.writeAccess !== "not_detected"
  );
}

/** Builds the diagnosis from its steps. */
export function testReport(
  steps: readonly TestStepResult[],
  extra: { readonly writeAccess?: WriteAccess; readonly sourceVersion?: string } = {},
): TestReport {
  return {
    ok: steps.every((step) => step.status !== "failed"),
    steps,
    writeAccess: extra.writeAccess ?? "unknown",
    ...(extra.sourceVersion === undefined ? {} : { sourceVersion: extra.sourceVersion }),
  };
}

/**
 * The result of a step that failed. It only accepts source errors: any other is a connector failure
 * and goes on its way.
 */
export function failedStep(step: TestStep, error: unknown): TestStepResult {
  const data = toSourceErrorData(error);
  if (data === null) throw error;
  return { step, status: "failed", error: data };
}

// ── Session ─────────────────────────────────────────────────────────────────────────────

/** All the methods a session can have. Each connector has those it declares. */
export interface SessionMethods<Options = FieldValues> {
  /** The source's resources with their columns. */
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  /** How much the query would cost, without running it. */
  estimate(request: EstimateRequest, call: CallOptions): Promise<Estimate>;
  /** Runs the query at the source and delivers the result in batches. */
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  /** Delivers the rows of a resource in batches. */
  read(request: ReadRequest<Options>, call: CallOptions): Promise<ResultCursor>;
  /** Launches the query at the source and returns at once with its receipt. */
  start(request: ExecuteRequest, call: CallOptions): Promise<JobTicket>;
  /**
   * Says whether the job is still running or finished. If it failed, it throws the source error.
   */
  check(ticket: JobTicket, call: CallOptions): Promise<JobState>;
  /** Delivers the result of a finished job. */
  collect(ticket: JobTicket, request: CollectRequest, call: CallOptions): Promise<ResultCursor>;
  /** Stops the job at the source. Stopping one that already finished is not an error. */
  stop(ticket: JobTicket, call: CallOptions): Promise<void>;
}

export type SessionMethodName = keyof SessionMethods;

/** All the methods a session can have, besides `close`. */
export const SESSION_METHOD_NAMES: readonly SessionMethodName[] = [
  "introspect",
  "estimate",
  "execute",
  "read",
  "start",
  "check",
  "collect",
  "stop",
];

/** A session seen by the caller, without knowing which connector it belongs to. */
export interface ConnectorSession extends Partial<SessionMethods> {
  /** Closes the session and releases its connections. Calling it twice is not an error. */
  close(): Promise<void>;
}

type Declares<
  M extends ConnectorManifest,
  C extends Capability,
> = C extends M["capabilities"][number] ? true : false;

type MethodNamesOf<M extends ConnectorManifest> =
  | (M extends { readonly family: "sql" } ? "execute" : "read")
  | (Declares<M, "catalog"> extends true ? "introspect" : never)
  | (Declares<M, "estimate"> extends true ? "estimate" : never)
  | (Declares<M, "async_jobs"> extends true ? "start" | "check" | "collect" | "stop" : never);

/**
 * The session that corresponds to a manifest: exactly the methods it declares. That way a connector
 * that declares a capability and does not implement it does not compile.
 */
export type SessionOf<M extends ConnectorManifest> = string extends M["id"]
  ? ConnectorSession
  : Pick<SessionMethods<ResourceOptionsOf<M>>, MethodNamesOf<M>> & { close(): Promise<void> };

/** The session methods a manifest requires. */
export function sessionMethodsOf(manifest: ConnectorManifest): SessionMethodName[] {
  const names: SessionMethodName[] = [manifest.family === "sql" ? "execute" : "read"];
  const declared: readonly Capability[] = manifest.capabilities;
  if (declared.includes("catalog")) names.push("introspect");
  if (declared.includes("estimate")) names.push("estimate");
  if (declared.includes("async_jobs")) names.push("start", "check", "collect", "stop");
  return names;
}

/** The methods the manifest promises and the session does not have. Empty if it complies. */
export function missingSessionMethods(
  manifest: ConnectorManifest,
  session: ConnectorSession,
): SessionMethodName[] {
  return sessionMethodsOf(manifest).filter((name) => typeof session[name] !== "function");
}

// ── What is stored and its conversion ────────────────────────────────────────────────────────

/** Converts what was stored with one version to the shape of the next version. */
export type SettingsUpgrade = (
  values: Readonly<Record<string, unknown>>,
) => Record<string, unknown>;

/**
 * The conversion of each version of what is stored to the next: `upgrades[1]` takes from 1 to 2.
 * Each step says how the connection data, the options of a resource, or both change. What did not
 * change in a step is left without a function.
 */
export type SettingsUpgrades = Readonly<
  Record<number, { readonly config?: SettingsUpgrade; readonly resource?: SettingsUpgrade }>
>;

// ── Connector ───────────────────────────────────────────────────────────────────────────

export interface Connector<M extends ConnectorManifest = ConnectorManifest> {
  readonly manifest: M;
  /**
   * Tests the connection and returns the diagnosis by steps. A problem of the source is not thrown:
   * it goes in the step that failed.
   */
  test(config: ConfigOf<M>, context: ConnectorContext): Promise<TestReport>;
  /** Opens a session. If the source rejects it, it throws a `SourceError`. */
  open(config: ConfigOf<M>, context: ConnectorContext): Promise<SessionOf<M>>;
  /**
   * Writes a value as safe text inside a query. Only connectors whose dialect declares `inline`
   * parameters have it.
   */
  readonly literal?: (param: QueryParam) => string;
  readonly upgrades: SettingsUpgrades;
}

/**
 * Any connector, as seen by whoever does not know which it is: the registry, the engine, the
 * routes. Every `Connector<M>` is also an `AnyConnector`. Whoever uses it like this first validates
 * the connection data against the manifest and asks about each method before calling it.
 */
export interface AnyConnector {
  readonly manifest: ConnectorManifest;
  test(config: FieldValues, context: ConnectorContext): Promise<TestReport>;
  open(config: FieldValues, context: ConnectorContext): Promise<ConnectorSession>;
  readonly literal?: (param: QueryParam) => string;
  readonly upgrades: SettingsUpgrades;
}

/** What whoever makes a connector writes. */
export type ConnectorDefinition<M extends ConnectorManifest> = {
  readonly manifest: M;
  test(config: ConfigOf<M>, context: ConnectorContext): Promise<TestReport>;
  open(config: ConfigOf<M>, context: ConnectorContext): Promise<SessionOf<M>>;
  readonly upgrades?: SettingsUpgrades;
} & (M extends { readonly dialect: { readonly parameters: { readonly style: "inline" } } }
  ? { readonly literal: (param: QueryParam) => string }
  : { readonly literal?: never });

const UPGRADE_KEY = /^[1-9]\d*$/;

/** Problems of a connector that the manifest alone does not show. */
function definitionProblems(manifest: ConnectorManifest, definition: object): string[] {
  const problems: string[] = [];
  const read = (key: string): unknown => Reflect.get(definition, key);
  for (const method of ["test", "open"]) {
    if (typeof read(method) !== "function") problems.push(`"${method}" must be a function`);
  }
  const inline = manifest.family === "sql" && manifest.dialect.parameters.style === "inline";
  const literal = read("literal");
  if (inline && typeof literal !== "function") {
    problems.push('a dialect with inline parameters needs a "literal" function');
  }
  if (!inline && literal !== undefined) {
    problems.push('"literal" is only used by a dialect with inline parameters');
  }
  const upgrades = read("upgrades") ?? {};
  if (upgrades === null || typeof upgrades !== "object" || Array.isArray(upgrades)) {
    problems.push('"upgrades" must be an object');
    return problems;
  }
  for (let version = 1; version < manifest.settingsVersion; version += 1) {
    if (!Object.hasOwn(upgrades, version)) {
      problems.push(`missing upgrade from settings version ${version} to ${version + 1}`);
    }
  }
  for (const [key, step] of Object.entries(upgrades)) {
    if (!UPGRADE_KEY.test(key) || Number(key) >= manifest.settingsVersion) {
      problems.push(`upgrade "${key}" does not lead to any settings version`);
      continue;
    }
    if (step === null || typeof step !== "object") {
      problems.push(`upgrade "${key}" must be an object`);
      continue;
    }
    for (const part of ["config", "resource"]) {
      const convert: unknown = Reflect.get(step, part);
      if (convert !== undefined && typeof convert !== "function") {
        problems.push(`upgrade "${key}.${part}" must be a function`);
      }
    }
  }
  return problems;
}

/**
 * The connectors that already went through `checkConnector`. Since no one can change them, they
 * hold.
 */
const CHECKED = new WeakSet<object>();

/**
 * Checks that what `open` returned is a session with everything the manifest promises. If not, it
 * closes it if it can and fails: it is an error of the connector, not of the source.
 */
async function assertSession(manifest: ConnectorManifest, session: unknown): Promise<void> {
  const isObject = session !== null && typeof session === "object";
  const closes = isObject && typeof Reflect.get(session, "close") === "function";
  const missing: string[] = isObject
    ? sessionMethodsOf(manifest).filter((name) => typeof Reflect.get(session, name) !== "function")
    : [...sessionMethodsOf(manifest)];
  if (!closes) missing.push("close");
  if (missing.length === 0) return;
  if (isObject && closes) {
    try {
      await Reflect.apply(Reflect.get(session, "close"), session, []);
    } catch {
      // What matters is the error below: the session is no good.
    }
  }
  throw new AppError(
    "internal",
    `Connector "${manifest.id}" opened a session without: ${missing.join(", ")}`,
    { details: { reason: "invalid_session", connector: manifest.id, missing } },
  );
}

/**
 * The methods that receive limits, with the position of the request that brings them: `collect`
 * receives the job receipt first. `introspect` brings its cap in `maxResources`.
 */
const LIMITED_REQUEST_AT: Readonly<Partial<Record<SessionMethodName, number>>> = {
  introspect: 0,
  execute: 0,
  read: 0,
  start: 0,
  collect: 1,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Leaves in the log a request the contract rejected for its limits: the connector, the method, the
 * problem of each limit and the error message, which repeats no text of the caller.
 *
 * The error is internal, so whoever asked does not see its detail, and whoever calls the connector
 * may change it for another or not note it (the API answers an internal error without writing
 * anything). That is why whoever detects it notes it: a bad limit is a platform failure, and
 * without this line no trace is left of which one it was or where it came from.
 */
function logInvalidLimits(log: ConnectorLog, error: unknown): void {
  if (!isAppError(error) || error.details.reason !== "invalid_limits") return;
  const { connector, method, problems } = error.details;
  log.error("connector.invalid_limits", { connector, method, problems, detail: error.message });
}

/**
 * The same session, with each request checked before reaching the connector:
 * - In `execute`, `read`, `start` and `collect`, the limits have to be finite numbers greater than
 *   0 (`assertExecutionLimits`). The connector receives a new copy with only the contract limits.
 *   In `introspect`, the same for `maxResources`. It holds also for a method the manifest does not
 *   declare: the caller can ask about the method and use it all the same. Each rejection is left in
 *   the log (`log`, that of the context the session was opened with) before throwing the error.
 * - In `read` of a `tabular` or `api` connector, the options are validated against the resource
 *   fields and completed with their default values.
 *
 * The other methods pass as they are, also those the manifest does not declare: that a session
 * brings extra methods is still seen by whoever checks it.
 */
function guardedSession(
  manifest: ConnectorManifest,
  session: ConnectorSession,
  log: ConnectorLog,
): ConnectorSession {
  const fields: readonly ConnectorField[] | undefined =
    manifest.family === "sql" ? undefined : manifest.resource.fields;
  const methods: Record<string, unknown> = {};
  for (const name of [...SESSION_METHOD_NAMES, "close"] as const) {
    const method: unknown = Reflect.get(session, name);
    if (typeof method !== "function") continue;
    const at = name === "close" ? undefined : LIMITED_REQUEST_AT[name];
    if (at === undefined) {
      methods[name] = (...args: unknown[]): unknown => Reflect.apply(method, session, args);
      continue;
    }
    methods[name] = async (...args: unknown[]): Promise<unknown> => {
      const request: unknown = args[at];
      const where = { connector: manifest.id, method: name };
      // Without a request there are no limits: it fails just like a request without `limits`.
      const given = isRecord(request) ? request : {};
      let checked: Record<string, unknown>;
      try {
        checked =
          name === "introspect"
            ? { ...given, maxResources: assertMaxResources(given, where) }
            : { ...given, limits: assertExecutionLimits(Reflect.get(given, "limits"), where) };
      } catch (error) {
        // Only the check of the limits: what fails afterwards (the options, the connector) is not a
        // rejection of the contract for limits and goes on its way without this line.
        logInvalidLimits(log, error);
        throw error;
      }
      if (name === "read" && fields !== undefined) {
        checked.options = assertFieldValues(fields, Reflect.get(given, "options"));
      }
      const forwarded = [...args];
      forwarded[at] = checked;
      return Reflect.apply(method, session, forwarded);
    };
  }
  // `assertSession` already checked that the session brings `close` and each declared method.
  return Object.freeze(methods) as unknown as ConnectorSession;
}

/**
 * Checks something that says it is a connector and returns it in a form no one can change. It
 * serves also for what did not go through the compiler, like a connector written by a third party.
 *
 * What it returns enforces four promises of the contract on each call, even if the caller or the
 * connector are careless:
 * - `test` and `open` receive the connection data validated against the manifest fields, with their
 *   default values. With data that does not match, the connector is not even called: it fails with
 *   `validation_failed` and the problem of each field, without its value.
 * - The session `open` delivers has `close` and each method the manifest declares. If not, it is
 *   closed and fails with an internal error.
 * - `read` receives the resource options validated and completed like the connection data, against
 *   `resource.fields`. With options that do not match the connector is not called either.
 * - `execute`, `read`, `start` and `collect` receive limits that are finite numbers greater than 0,
 *   and `introspect` a `maxResources` likewise. With one that is not, the connector is not called:
 *   it fails with an internal error, reason `invalid_limits`, which names each limit and its
 *   problem, and leaves the same in the context log (`connector.invalid_limits`), because an
 *   internal error reaches whoever asked without detail (ADR 0106).
 */
export function checkConnector(definition: unknown): AnyConnector {
  if (definition === null || typeof definition !== "object") {
    throw new AppError("validation_failed", "A connector must be an object", {
      details: { reason: "invalid_connector" },
    });
  }
  // Already checked and frozen: checking it again would only wrap it once more.
  if (CHECKED.has(definition)) return definition as AnyConnector;
  const manifest = parseManifest(Reflect.get(definition, "manifest"));
  const problems = definitionProblems(manifest, definition);
  if (problems.length > 0) {
    const lines = problems.map((problem) => `  - ${problem}`).join("\n");
    throw new AppError("validation_failed", `Invalid connector "${manifest.id}":\n${lines}`, {
      details: { reason: "invalid_connector", connector: manifest.id, problems },
    });
  }
  // `definitionProblems` already checked that each piece exists and is a function: hence its type.
  const source = definition as {
    readonly test: AnyConnector["test"];
    readonly open: AnyConnector["open"];
    readonly literal?: (param: QueryParam) => string;
    readonly upgrades?: SettingsUpgrades;
  };
  const upgrades: Record<number, SettingsUpgrades[number]> = {};
  for (const [key, step] of Object.entries(source.upgrades ?? {})) {
    upgrades[Number(key)] = Object.freeze({ ...step });
  }
  // The functions are taken now: changing afterwards what was delivered does not change the
  // connector.
  const { test, open, literal } = source;
  const { fields } = manifest.config;
  const checked: AnyConnector = Object.freeze({
    manifest,
    async test(config: FieldValues, context: ConnectorContext) {
      return test.call(source, assertFieldValues(fields, config), context);
    },
    async open(config: FieldValues, context: ConnectorContext) {
      const session = await open.call(source, assertFieldValues(fields, config), context);
      await assertSession(manifest, session);
      return guardedSession(manifest, session, context.log);
    },
    ...(literal === undefined
      ? {}
      : { literal: (param: QueryParam) => literal.call(source, param) }),
    upgrades: Object.freeze(upgrades),
  });
  CHECKED.add(checked);
  return checked;
}

/**
 * Declares a connector. It checks the manifest and that the connector has what the manifest
 * promises, and returns it in a form no one can change.
 */
export function defineConnector<const M extends ConnectorManifest>(
  definition: ConnectorDefinition<M>,
): Connector<M> {
  // The checked copy has the same shape as what was declared: that is why it keeps its type.
  return checkConnector(definition) as unknown as Connector<M>;
}
