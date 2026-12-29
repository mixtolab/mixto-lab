/**
 * The checks of the suite, in the order they run. Each one looks at a promise of the contract (ADR
 * 0022) and, if it fails, says what it found. Those that do not apply to the connector (a
 * capability it does not declare, a different family) are left as skipped, with the reason.
 *
 * The report texts go in English, like the product's error messages: whoever writes a connector
 * reads them, the same as an error.
 */
import { isAppError, toPublicError } from "@mixto/core";
import {
  type Catalog,
  type ConnectorSession,
  type ExecutionLimits,
  type IntrospectRequest,
  JOB_STATES,
  type JobTicket,
  missingSessionMethods,
  PARAM_TYPES,
  type ParamType,
  type QueryParam,
  RESOURCE_KINDS,
  type ResultCursor,
  SESSION_METHOD_NAMES,
  sessionMethodsOf,
  TEST_STEP_STATUSES,
  TEST_STEPS,
  type TestReport,
  type TestStep,
  type UploadedContent,
  WRITE_ACCESS,
} from "../connector";
import { type SourceErrorClass, sourceErrorClass } from "../errors";
import {
  type ConnectorField,
  type FieldValue,
  type FieldValues,
  misshapenAddresses,
  parseFieldValues,
  secretKeysOf,
} from "../fields";
import { EXECUTION_LIMIT_KEYS } from "../limits";
import { readStoredConfig, readStoredResourceOptions, settingsErrorReason } from "../settings";
import { pastedAddresses } from "../testing/pasted-addresses";
import { HeadCollector, looksLikeText, uploadExtensionOf, uploadKindOf } from "../uploads";
import { type CommonValue, isCommonValue, type Row } from "../values";
import { idOf, sameCommonValue, shown } from "./compare";
import {
  FIXTURE_TABLE_KEYS,
  type FixtureTableKey,
  HOSTILE_COLUMN_NAME,
  LONG_ROW_COUNT,
  MALICIOUS_VALUES,
} from "./fixture";
import { compareFormulas, FormulaComparison } from "./formulas";
import type { FixtureRead } from "./harness";
import {
  CheckFailure,
  type CheckScope,
  clip,
  describeError,
  fail,
  isCursor,
  type ReadResult,
  skip,
  WIDE_LIMITS,
  withDeadline,
} from "./scope";

/** Random formulas per zone. With more, the run takes longer and finds the same. */
const RANDOM_FORMULAS = 200;

export const CHECK_IDS = [
  "manifest",
  "settings_versions",
  "connection_test",
  "wrong_credential",
  "unreachable",
  "no_read_permission",
  "session_methods",
  "catalog",
  "types",
  "batches",
  "row_limit",
  "limits",
  "read_options",
  "parameters",
  "parameter_types",
  "formulas",
  "malicious_values",
  "string_escape",
  "identifier_names",
  "single_statement",
  "error_classes",
  "error_messages",
  "abort",
  "estimate",
  "async_jobs",
  "read_only_session",
  "secrets",
  "requirements",
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export interface ConformanceCheck {
  readonly id: CheckId;
  /** What the contract promises, in one line. */
  readonly title: string;
  run(scope: CheckScope): Promise<void>;
}

// ── Helpers ────────────────────────────────────────────────────────────────────────────

/** Says whether something is a list, without changing what the compiler knows of its type. */
function isList(value: unknown): boolean {
  return Array.isArray(value);
}

/** What a call throws, or null if it threw nothing. */
async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error ?? new Error("thrown without a value");
  }
}

/** Demands that the error be from the source and of one of these classes. */
function expectSourceClass(
  error: unknown,
  allowed: readonly SourceErrorClass[],
  what: string,
): SourceErrorClass {
  if (error === null) fail(`${what}: expected a source error, but the call succeeded`);
  const errorClass = sourceErrorClass(error);
  if (errorClass === null) {
    fail(`${what}: expected a source error, got ${describeError(error)}`);
  }
  if (!allowed.includes(errorClass)) {
    fail(`${what}: expected a source error of class ${allowed.join(" or ")}, got "${errorClass}"`);
  }
  return errorClass;
}

function stepIndex(step: TestStep): number {
  return TEST_STEPS.indexOf(step);
}

/** Checks the shape of a diagnostic, without looking at whether it passed or not. */
function assertReportShape(report: TestReport, what: string): void {
  if (report === null || typeof report !== "object" || !Array.isArray(report.steps)) {
    fail(`${what}: test() did not return a report with steps`);
  }
  if (report.steps.length === 0) fail(`${what}: the report has no steps`);
  let last = -1;
  for (const step of report.steps) {
    if (!TEST_STEPS.includes(step.step)) fail(`${what}: unknown step ${shown(step.step)}`);
    if (!TEST_STEP_STATUSES.includes(step.status)) {
      fail(`${what}: step "${step.step}" has an unknown status ${shown(step.status)}`);
    }
    if (stepIndex(step.step) <= last) fail(`${what}: steps are repeated or out of order`);
    last = stepIndex(step.step);
    if (step.status === "failed" && step.error === undefined) {
      fail(`${what}: step "${step.step}" failed without saying why`);
    }
  }
  if (!WRITE_ACCESS.includes(report.writeAccess)) {
    fail(`${what}: writeAccess is ${shown(report.writeAccess)}`);
  }
  const failed = report.steps.some((step) => step.status === "failed");
  if (report.ok === failed) fail(`${what}: "ok" does not match the steps`);
}

/** The only step that failed, checking that the previous ones passed. */
function failedStepOf(report: TestReport, what: string) {
  assertReportShape(report, what);
  const failedSteps = report.steps.filter((step) => step.status === "failed");
  const [failed] = failedSteps;
  if (!failed) fail(`${what}: the report says every step passed`);
  if (failedSteps.length > 1) fail(`${what}: more than one step failed`);
  const before = report.steps.filter((step) => stepIndex(step.step) < stepIndex(failed.step));
  if (before.some((step) => step.status !== "passed")) {
    fail(`${what}: a step before "${failed.step}" did not pass`);
  }
  return failed;
}

/** The query to the source fails, whether on running or on reading. */
async function queryError(
  scope: CheckScope,
  session: ConnectorSession,
  sql: string,
  params: readonly QueryParam[] = [],
): Promise<unknown> {
  return thrownBy(() => scope.query(session, sql, params));
}

function columnIndex(result: ReadResult, name: string): number {
  const index = result.columns.findIndex((column) => column.name === name);
  if (index < 0) fail(`the result has no column ${shown(name)}`);
  return index;
}

/** The row numbers that arrived, in order. */
function idsOf(result: ReadResult): number[] {
  const index = columnIndex(result, "id");
  return result.rows.map((row) => {
    const id = idOf(row[index]);
    if (id === null) fail(`a row came back with an id that is not a number: ${shown(row[index])}`);
    return id;
  });
}

function sameIds(actual: readonly number[], expected: readonly number[]): boolean {
  const a = [...actual].sort((x, y) => x - y);
  const b = [...expected].sort((x, y) => x - y);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function requireSql(scope: CheckScope): void {
  if (scope.manifest.family !== "sql") skip(`the ${scope.manifest.family} family runs no queries`);
}

function declares(scope: CheckScope, capability: (typeof scope.manifest.capabilities)[number]) {
  return scope.manifest.capabilities.includes(capability);
}

/** All the connection data the test source delivered, with its name. */
function configsOf(scope: CheckScope): [string, FieldValues][] {
  const { source } = scope;
  const all: [string, FieldValues | undefined][] = [
    ["config", source.config],
    ["wrongCredential", source.wrongCredential],
    ["unreachable", source.unreachable],
    ["noReadPermission", source.noReadPermission],
    ["writer", source.writer],
    ["partialWriter", source.partialWriter],
  ];
  return all.filter((entry): entry is [string, FieldValues] => entry[1] !== undefined);
}

/** Walks a value and gathers all the text it brings, also in errors and their causes. */
function textsIn(value: unknown, out: string[] = [], depth = 0, seen = new WeakSet()): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (value === null || typeof value !== "object" || depth > 10 || seen.has(value)) return out;
  seen.add(value);
  if (value instanceof Error) {
    out.push(value.name, value.message, value.stack ?? "");
    textsIn(value.cause, out, depth + 1, seen);
  }
  const entries: [unknown, unknown][] =
    value instanceof Map
      ? [...value.entries()]
      : value instanceof Set
        ? [...value].map((item) => [undefined, item])
        : Object.entries(value);
  for (const [key, inner] of entries) {
    if (typeof key === "string") out.push(key);
    textsIn(inner, out, depth + 1, seen);
  }
  return out;
}

const MIN_SECRET_LENGTH = 8;

// ── The checks ─────────────────────────────────────────────────────────────────────────

/** The start of what was uploaded: what the platform looks at on completing an upload. */
async function headOf(upload: UploadedContent): Promise<Uint8Array> {
  const head = new HeadCollector();
  for await (const chunk of upload.stream()) {
    head.add(chunk);
    if (head.missing <= 0) break;
  }
  return head.head();
}

/**
 * The tables the suite reads from a `tabular` or `api` connector: each read check runs with them.
 * The test source always says how to read them (`readOf`), whether they have a path or not.
 */
const READ_TABLE_KEYS = ["types", "long"] as const satisfies readonly FixtureTableKey[];

/** The two a source may not create (`hostileNamesUnsupported`): their `path` gives `undefined`. */
const HOSTILE_NAME_KEYS: readonly FixtureTableKey[] = ["hostile_column", "hostile_table"];

/**
 * What the test source uploads matches what the manifest declares in `resource.upload` (ADR 0100):
 * it only uploads if the connector declares the upload, each file has an accepted extension and, if
 * that extension is text, its start is text in some of its encodings, with the same rule as the
 * platform. If not, the platform would reject the file with which the connector is tested before
 * the connector sees it.
 *
 * And the other way round: a connector that declares the upload tests it. Some of the tables the
 * suite reads (`READ_TABLE_KEYS`) has to arrive as an uploaded file. If not, the suite would read
 * no upload and what was declared would pass without anyone looking at it.
 */
async function assertUploadsFit(scope: CheckScope): Promise<void> {
  if (scope.manifest.family === "sql") return;
  const declared = scope.manifest.resource.upload;
  // `sniff`: its start is read. The slow read no: it takes long to deliver everything and
  // `activeWork` counts it. Of it the name is enough.
  const reads: { what: string; read: FixtureRead; sniff: boolean }[] = [];
  let readsAnUpload = false;
  for (const key of FIXTURE_TABLE_KEYS) {
    const what = `the read of the "${key}" table`;
    if (READ_TABLE_KEYS.some((read) => read === key)) {
      // Those the suite reads with the connector are always looked at. Whether the source gives
      // them a path or not is another matter: a connector without a catalog reads what was uploaded
      // just the same.
      const read = scope.readOf(key);
      if (read.upload !== undefined) readsAnUpload = true;
      reads.push({ what, read, sniff: true });
      continue;
    }
    // A table of odd names the source could not create (`hostileNamesUnsupported`) is not read:
    // there is nothing to upload.
    if (HOSTILE_NAME_KEYS.includes(key) && scope.source.path(key) === undefined) continue;
    const read = scope.source.read?.(key);
    if (read !== undefined) reads.push({ what, read, sniff: true });
  }
  if (declared !== undefined && !readsAnUpload) {
    const tables = READ_TABLE_KEYS.map((key) => `"${key}"`).join(" nor the ");
    fail(
      `the manifest declares resource.upload, and the test source uploads neither the ${tables} table: the suite would read no upload, and what the manifest declares would go untested. Upload at least one of them`,
    );
  }
  const slow = scope.source.slow;
  if (slow !== undefined && "read" in slow) {
    reads.push({ what: "the slow read", read: slow.read, sniff: false });
  }
  for (const { what, read, sniff } of reads) {
    const { upload } = read;
    if (upload === undefined) continue;
    if (declared === undefined) {
      fail(`${what} uploads "${upload.name}", and the manifest declares no resource.upload`);
    }
    const kind = uploadKindOf(declared, upload.name);
    if (kind === undefined) {
      const extension = uploadExtensionOf(upload.name);
      fail(
        `${what} uploads "${upload.name}", and "${extension}" is not one of resource.upload.extensions`,
      );
    }
    if (!kind.text || !sniff) continue;
    if (!looksLikeText(await headOf(upload), kind.encodings)) {
      fail(
        `${what} uploads "${upload.name}", declared text in ${kind.encodings.join(", ")}, and its start is not text in any of them: the platform would reject it as not_text`,
      );
    }
  }
}

/**
 * The address fields declare their form, the data that works has it, and none of them takes a
 * complete address with the password inside.
 */
function assertAddressesFit(
  fields: readonly ConnectorField[],
  values: FieldValues,
  what: string,
): void {
  const misshapen = misshapenAddresses(fields, values).map(({ field }) => `"${field}"`);
  if (misshapen.length > 0) {
    fail(`${what} has an address without the form its field declares: ${misshapen.join(", ")}`);
  }
  for (const field of fields) {
    if (field.kind !== "text") continue;
    const value = values[field.key];
    if (field.format === undefined) {
      if ([value, field.example].some((one) => /^\s*https?:\/\//i.test(String(one)))) {
        fail(`"${field.key}" receives a web address and does not declare its format`);
      }
      continue;
    }
    for (const [index, address] of pastedAddresses("invented-secret-77").entries()) {
      if (misshapenAddresses([field], { [field.key]: address }).length > 0) continue;
      fail(`"${field.key}" accepts the pasted address number ${index + 1}, with its password`);
    }
  }
}

const manifest: ConformanceCheck = {
  id: "manifest",
  title: "The manifest is valid and the test data fits it: its fields and what it uploads",
  async run(scope) {
    // The connector already went through `checkConnector` before getting here.
    const { fields } = scope.manifest.config;
    for (const [name, values] of configsOf(scope)) {
      const parsed = parseFieldValues(fields, values);
      if (!parsed.ok) {
        const problems = parsed.problems.map((p) => `${p.field}: ${p.problem}`).join(", ");
        fail(`the test source's ${name} does not fit the connection fields (${problems})`);
      }
      assertAddressesFit(fields, parsed.values, `the test source's ${name}`);
    }
    if (scope.manifest.family === "sql") return;
    const resourceFields = scope.manifest.resource.fields;
    for (const key of READ_TABLE_KEYS) {
      const parsed = parseFieldValues(resourceFields, scope.readOf(key).options);
      if (!parsed.ok) fail(`the read of the "${key}" table does not fit the resource fields`);
    }
    await assertUploadsFit(scope);
  },
};

const settingsVersions: ConformanceCheck = {
  id: "settings_versions",
  title: "What earlier versions stored still reads, through the upgrades",
  async run(scope) {
    const current = scope.manifest.settingsVersion;
    const examples = scope.harness.storedExamples ?? {};
    for (const key of Object.keys(examples)) {
      const version = Number(key);
      if (!Number.isSafeInteger(version) || version < 1 || version >= current) {
        fail(`there is a stored example for version ${key}, but the connector is at ${current}`);
      }
    }
    const read = (version: number, config: unknown, resource: unknown) => {
      try {
        readStoredConfig(scope.connector, { settingsVersion: version, values: config });
        if (resource !== undefined) {
          readStoredResourceOptions(scope.connector, {
            settingsVersion: version,
            values: resource,
          });
        }
      } catch (error) {
        const reason = settingsErrorReason(error) ?? describeError(error);
        fail(`what settings version ${version} stored does not read: ${reason}`);
      }
    };
    // A resource's options are saved with the same version. If some step from that version converts
    // them, the example has to bring them: if not, that conversion is not tested.
    const { upgrades } = scope.connector;
    const convertsResource = (from: number): number | undefined => {
      if (scope.manifest.family === "sql") return undefined;
      for (let step = from; step < current; step += 1) {
        if (typeof upgrades[step]?.resource === "function") return step;
      }
      return undefined;
    };
    for (let version = 1; version < current; version += 1) {
      const example = examples[version];
      if (!example) fail(`missing a stored example for settings version ${version}`);
      const step = convertsResource(version);
      if (step !== undefined && example.resource === undefined) {
        fail(
          `the stored example for settings version ${version} has no resource options, and the upgrade from version ${step} converts them`,
        );
      }
      read(version, example.config, example.resource);
    }
    read(current, scope.source.config, undefined);
  },
};

const connectionTest: ConformanceCheck = {
  id: "connection_test",
  title: "The connection test passes step by step and tells whether the credential can write",
  async run(scope) {
    const report = await scope.test(scope.source.config);
    assertReportShape(report, "test with a good credential");
    const failed = report.steps.find((step) => step.status === "failed");
    if (failed) {
      fail(`test with a good credential failed at "${failed.step}": ${shown(failed.error)}`);
    }
    if (!report.steps.some((step) => step.status === "passed")) {
      fail("test with a good credential passed no step");
    }
    if (report.sourceVersion !== undefined && typeof report.sourceVersion !== "string") {
      fail("sourceVersion is not text");
    }
    // `not_detected` is a complete check: whoever looked at only a part does not say it.
    const writers: [string, FieldValues | undefined][] = [
      ["a credential that can write", scope.source.writer],
      ["a credential that can write only in part of the source", scope.source.partialWriter],
    ];
    for (const [who, config] of writers) {
      if (!config) continue;
      const writing = await scope.test(config);
      assertReportShape(writing, `test with ${who}`);
      if (!writing.ok) fail(`test with ${who} did not pass`);
      if (writing.writeAccess === "not_detected") fail(`${who} is reported as "not_detected"`);
      // What the screen says of that credential comes from the manifest: it has to be what happens.
      const reading = thrownBy(async () => {
        const session = await scope.open(config);
        await scope.readTable(session, "types");
      });
      if (scope.manifest.requiresReadOnlyCredential === true) {
        expectSourceClass(
          await reading,
          ["permission"],
          `reading with ${who}, when the connector declares requiresReadOnlyCredential`,
        );
        continue;
      }
      const error = await reading;
      if (error !== null) {
        fail(
          `reading with ${who} failed, and the connector does not declare requiresReadOnlyCredential: ${describeError(error)}`,
        );
      }
    }
  },
};

const wrongCredential: ConformanceCheck = {
  id: "wrong_credential",
  title: "A wrong credential fails at the authenticate step, as an authentication error",
  async run(scope) {
    const { wrongCredential: config } = scope.source;
    if (config === undefined) {
      if (secretKeysOf(scope.manifest.config.fields).length > 0) {
        fail("the connector has secret fields, but the test source gives no wrong credential");
      }
      skip("the connector has no secret fields, so there is no wrong credential");
    }
    let report: TestReport;
    try {
      report = await scope.test(config);
    } catch (error) {
      fail(`test() threw instead of reporting the failed step: ${describeError(error)}`);
    }
    const failed = failedStepOf(report, "test with a wrong credential");
    if (failed.step !== "authenticate") {
      fail(`test with a wrong credential failed at "${failed.step}", not at "authenticate"`);
    }
    if (failed.error?.errorClass !== "authentication") {
      fail(`the authenticate step failed as "${failed.error?.errorClass}", not "authentication"`);
    }
    const opened = await thrownBy(() => scope.open(config));
    expectSourceClass(opened, ["authentication"], "open with a wrong credential");
  },
};

const UNREACHABLE: readonly SourceErrorClass[] = ["unavailable", "timeout", "configuration"];

const unreachable: ConformanceCheck = {
  id: "unreachable",
  title: "An unreachable server fails at resolve or connect, as unavailable",
  async run(scope) {
    const { unreachable: config } = scope.source;
    if (config === undefined) {
      if (scope.manifest.requirements.includes("outbound_network")) {
        fail("the connector needs the network, but the test source gives no unreachable server");
      }
      skip("the connector does not use the network, so there is no server to miss");
    }
    let report: TestReport;
    try {
      report = await scope.test(config);
    } catch (error) {
      fail(`test() threw instead of reporting the failed step: ${describeError(error)}`);
    }
    const failed = failedStepOf(report, "test against an unreachable server");
    if (failed.step !== "resolve" && failed.step !== "connect") {
      fail(`test against an unreachable server failed at "${failed.step}"`);
    }
    const errorClass = failed.error?.errorClass;
    if (errorClass === undefined || !UNREACHABLE.includes(errorClass)) {
      fail(`an unreachable server is reported as "${errorClass}"`);
    }
    const opened = await thrownBy(() => scope.open(config));
    expectSourceClass(opened, UNREACHABLE, "open against an unreachable server");
  },
};

const noReadPermission: ConformanceCheck = {
  id: "no_read_permission",
  title: "A credential that cannot read fails at the read step, as a permission error",
  async run(scope) {
    const config = scope.source.noReadPermission;
    if (!config) skip("the test source has no account without read permission");
    let report: TestReport;
    try {
      report = await scope.test(config);
    } catch (error) {
      fail(`test() threw instead of reporting the failed step: ${describeError(error)}`);
    }
    const failed = failedStepOf(report, "test with a credential that cannot read");
    if (failed.step !== "read") {
      fail(`test with a credential that cannot read failed at "${failed.step}", not at "read"`);
    }
    if (failed.error?.errorClass !== "permission") {
      fail(`the read step failed as "${failed.error?.errorClass}", not "permission"`);
    }
    // Opening may already fail, or the read afterwards: both are a lack of permission.
    const error = await thrownBy(async () => {
      const session = await scope.open(config);
      await scope.readTable(session, "types");
    });
    expectSourceClass(error, ["permission"], "reading with a credential that cannot read");
  },
};

const sessionMethods: ConformanceCheck = {
  id: "session_methods",
  title: "The session has exactly the methods the manifest declares, and closes twice",
  async run(scope) {
    const session = await scope.openRaw();
    const declared = sessionMethodsOf(scope.manifest);
    const missing = missingSessionMethods(scope.manifest, session);
    if (missing.length > 0) fail(`the session lacks declared methods: ${missing.join(", ")}`);
    const extra = SESSION_METHOD_NAMES.filter(
      (name) => !declared.includes(name) && typeof Reflect.get(session, name) === "function",
    );
    if (extra.length > 0) {
      fail(`the session has methods for capabilities it does not declare: ${extra.join(", ")}`);
    }
    await scope.close(session);
    const again = await thrownBy(() => session.close());
    if (again !== null) fail(`closing the session twice failed: ${describeError(again)}`);
  },
};

const catalog: ConformanceCheck = {
  id: "catalog",
  title: "The catalog lists the test tables with their columns, and says when it is cut",
  async run(scope) {
    if (!declares(scope, "catalog")) skip("the connector does not declare catalog");
    const session = await scope.open();
    const introspect = session.introspect;
    if (!introspect) fail("the session has no introspect method");
    const full: Catalog = await introspect.call(session, { maxResources: 1000 }, scope.call());
    if (!isList(full.resources) || typeof full.truncated !== "boolean") {
      fail("introspect did not return resources and truncated");
    }
    for (const resource of full.resources) {
      const okPath =
        isList(resource.path) &&
        resource.path.length > 0 &&
        resource.path.every((part) => typeof part === "string" && part !== "");
      if (!okPath) fail(`a resource has an invalid path: ${shown(resource.path)}`);
      if (!RESOURCE_KINDS.includes(resource.kind)) {
        fail(`a resource has an unknown kind: ${shown(resource.kind)}`);
      }
    }
    for (const table of scope.fixture.tables) {
      const path = scope.source.path(table.key);
      if (path === undefined) continue;
      const found = full.resources.find(
        (resource) =>
          resource.path.length === path.length && resource.path.every((p, i) => p === path[i]),
      );
      if (!found) {
        const hint = full.truncated ? " (the catalog was cut: the test source has too much)" : "";
        fail(`the catalog does not list the "${table.key}" table at ${shown(path)}${hint}`);
      }
      if (found.columns === undefined) continue;
      const names = found.columns.map((column) => column.name);
      const expected = table.columns.map((column) => column.name);
      if (names.length !== expected.length || names.some((name, i) => name !== expected[i])) {
        fail(`the catalog lists the "${table.key}" columns as ${shown(names)}`);
      }
      for (const column of table.columns) {
        const listed = found.columns.find((c) => c.name === column.name);
        if (listed?.type !== column.type) {
          fail(
            `the catalog says ${shown(column.name)} is ${shown(listed?.type)}, not ${column.type}`,
          );
        }
      }
    }
    const cut: Catalog = await introspect.call(session, { maxResources: 1 }, scope.call());
    if (cut.resources.length > 1) fail("introspect returned more resources than asked for");
    if (!cut.truncated) fail("introspect did not say the catalog was cut at one resource");
  },
};

const types: ConformanceCheck = {
  id: "types",
  title: "Each common type comes back with its type and in its single form",
  async run(scope) {
    const session = await scope.open();
    const result = await scope.readTable(session, "types");
    const table = scope.table("types");
    const names = result.columns.map((column) => column.name);
    if (names.length !== table.columns.length) {
      fail(`expected the columns ${shown(table.columns.map((c) => c.name))}, got ${shown(names)}`);
    }
    const indexes = table.columns.map((column) => {
      const index = columnIndex(result, column.name);
      const type = result.columns[index]?.type;
      if (type !== column.type) fail(`column ${shown(column.name)} came back as ${shown(type)}`);
      return index;
    });
    for (const row of result.rows) {
      if (!Array.isArray(row) || row.length !== result.columns.length) {
        fail("a row does not have one value per column");
      }
    }
    const ids = idsOf(result);
    if (!sameIds(ids, [1, 2, 3])) fail(`expected rows 1, 2 and 3, got ${shown(ids)}`);
    for (const expected of table.rows) {
      const row = result.rows[ids.indexOf(idOf(expected[0]) ?? -1)];
      if (!row) continue;
      table.columns.forEach((column, position) => {
        const actual: unknown = row[indexes[position] ?? -1];
        const want: CommonValue = expected[position] ?? null;
        if (!isCommonValue(column.type, actual)) {
          fail(
            `row ${shown(expected[0])}, ${column.name}: ${shown(actual)} is not in the single form of ${column.type}`,
          );
        }
        if (!sameCommonValue(column.type, actual, want)) {
          fail(
            `row ${shown(expected[0])}, ${column.name}: expected ${shown(want)}, got ${shown(actual)}`,
          );
        }
      });
    }
  },
};

const batches: ConformanceCheck = {
  id: "batches",
  title: "A result is read in batches: none empty, none over the size, null at the end",
  async run(scope) {
    const session = await scope.open();
    const limits: ExecutionLimits = { ...WIDE_LIMITS, maxBatchRows: 40 };
    const cursor = await scope.cursorOf(session, "long", limits);
    if (!Array.isArray(cursor.columns)) fail("the result has no column list");
    const rows: Row[] = [];
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        if (!isList(batch)) fail("next() returned something that is not a list of rows");
        if (batch.length === 0) fail("next() returned an empty batch instead of null");
        if (batch.length > limits.maxBatchRows) {
          fail(`a batch has ${batch.length} rows; the most allowed is ${limits.maxBatchRows}`);
        }
        rows.push(...batch);
      }
      if ((await cursor.next()) !== null) fail("next() after the end did not return null again");
      const stats = cursor.stats();
      if (stats === null || typeof stats !== "object") fail("stats() did not return an object");
      const bytes = stats.bytesRead;
      if (bytes !== undefined && !(Number.isFinite(bytes) && bytes >= 0)) {
        fail(`stats() says ${shown(bytes)} bytes read`);
      }
    } finally {
      await cursor.close();
    }
    const again = await thrownBy(() => cursor.close());
    if (again !== null) fail(`closing a result twice failed: ${describeError(again)}`);
    const result: ReadResult = { columns: cursor.columns, rows, batchSizes: [] };
    const ids = idsOf(result);
    const all = Array.from({ length: LONG_ROW_COUNT }, (_, index) => index + 1);
    if (!sameIds(ids, all)) fail(`expected rows 1 to ${LONG_ROW_COUNT} once each`);
  },
};

const rowLimit: ConformanceCheck = {
  id: "row_limit",
  title: "The connector never stops before the row limit, and closing early frees the session",
  async run(scope) {
    const session = await scope.open();
    for (const maxRows of [1, 100]) {
      const result = await scope.readTable(session, "long", { ...WIDE_LIMITS, maxRows });
      if (result.rows.length < maxRows) {
        fail(`with a limit of ${maxRows} rows, only ${result.rows.length} came back`);
      }
    }
    const cursor = await scope.cursorOf(session, "long", { ...WIDE_LIMITS, maxBatchRows: 10 });
    await cursor.next();
    await cursor.close();
    const after = await thrownBy(() => scope.readTable(session, "types"));
    if (after !== null) {
      fail(`after closing a result early, the session failed: ${describeError(after)}`);
    }
  },
};

/** A table of the suite, by its name. */
function tableOf(scope: CheckScope, key: FixtureTableKey) {
  const table = scope.fixture.tables.find((candidate) => candidate.key === key);
  if (!table) fail(`the fixture has no ${key} table`);
  return table;
}

/**
 * What is not a limit: it is not a finite number greater than 0. With how to say it in the report.
 */
const NOT_LIMITS: readonly (readonly [string, unknown])[] = [
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["-Infinity", Number.NEGATIVE_INFINITY],
  ["0", 0],
  ["-1", -1],
  ["a string", "1000"],
  ["null", null],
];

/**
 * Limits the contract has to reject: each limit with each value that is not one, each mandatory one
 * that is missing, and a request without limits.
 */
function invalidLimitsOf(): [string, unknown][] {
  const out: [string, unknown][] = [];
  const base: Record<string, unknown> = { ...WIDE_LIMITS };
  for (const key of EXECUTION_LIMIT_KEYS) {
    for (const [what, value] of NOT_LIMITS)
      out.push([`${key} set to ${what}`, { ...base, [key]: value }]);
    if (key in base) {
      const { [key]: _left, ...without } = base;
      out.push([`no ${key}`, without]);
    }
  }
  out.push(["no limits at all", undefined]);
  return out;
}

/** That the contract rejected the request for its limits, before calling the connector. */
async function expectLimitsRejected(what: string, run: () => Promise<unknown>): Promise<void> {
  let accepted: unknown;
  const error = await thrownBy(async () => {
    accepted = await run();
  });
  // What is accepted is released: an open result leaves the session busy.
  if (isCursor(accepted)) await accepted.close();
  if (error === null) fail(`${what} was accepted`);
  const rejected = isAppError(error) && error.details.reason === "invalid_limits";
  if (!rejected) fail(`${what} failed as ${describeError(error)}, not as invalid limits`);
}

const limitsRejected: ConformanceCheck = {
  id: "limits",
  title: "A call with a limit that is not a finite number above 0 is rejected before the connector",
  async run(scope) {
    const session = await scope.open();
    const invalid = invalidLimitsOf();
    // The usual request of each family, with the limits one wants to try.
    const sql = scope.manifest.family === "sql" ? scope.selectAll(scope.pathOf("types")) : null;
    for (const [what, given] of invalid) {
      const bad = given as ExecutionLimits;
      if (sql !== null) {
        const { execute } = session;
        if (!execute) fail("the session has no execute method");
        await expectLimitsRejected(`a query with ${what}`, () =>
          execute.call(session, { sql, params: [], limits: bad }, scope.call()),
        );
      } else {
        const { read } = session;
        if (!read) fail("the session has no read method");
        await expectLimitsRejected(`a read with ${what}`, () =>
          read.call(session, { ...scope.readOf("types"), limits: bad }, scope.call()),
        );
      }
    }
    if (declares(scope, "async_jobs") && sql !== null) {
      const { start, collect, stop } = session;
      if (!start || !collect || !stop) fail("the session lacks start, collect or stop");
      for (const [what, given] of invalid) {
        const bad = given as ExecutionLimits;
        await expectLimitsRejected(`a job started with ${what}`, () =>
          start.call(session, { sql, params: [], limits: bad }, scope.call()),
        );
      }
      // Collecting is tested with a real, finished job: the receipt belongs to the source.
      const ticket = await runJob(scope, session, sql);
      for (const [what, given] of invalid) {
        const bad = given as ExecutionLimits;
        await expectLimitsRejected(`collecting a job with ${what}`, () =>
          collect.call(session, ticket, { limits: bad }, scope.call()),
        );
      }
      const collected = await scope.readAll(
        await collect.call(session, ticket, { limits: WIDE_LIMITS }, scope.call()),
      );
      if (collected.rows.length !== tableOf(scope, "types").rows.length) {
        fail("after the rejected collects, collecting the job did not return its rows");
      }
      await stop.call(session, ticket, scope.call());
    }
    if (declares(scope, "catalog")) {
      const { introspect } = session;
      if (!introspect) fail("the session has no introspect method");
      const cases: [string, unknown][] = [
        ...NOT_LIMITS.map(([what, value]): [string, unknown] => [what, { maxResources: value }]),
        ["nothing", {}],
      ];
      for (const [what, request] of cases) {
        await expectLimitsRejected(`a catalog request with maxResources set to ${what}`, () =>
          introspect.call(session, request as IntrospectRequest, scope.call()),
        );
      }
    }
    // None of what was rejected reached the connector: the same session is still free and reads
    // well.
    let after: ReadResult;
    try {
      after = await scope.readTable(session, "types");
    } catch (error) {
      fail(`after the rejected calls, the session failed: ${describeError(error)}`);
    }
    if (after.rows.length !== tableOf(scope, "types").rows.length) {
      fail("after the rejected calls, the session returned other rows");
    }
  },
};

/** A value the field does not admit, with how to say it in the report. */
function invalidValuesOf(field: ConnectorField): [string, FieldValue][] {
  switch (field.kind) {
    case "integer": {
      const out: [string, FieldValue][] = [
        ["a number that is not whole", (field.min ?? 1) + 0.5],
        ["a text instead of a number", "1"],
      ];
      if (field.min !== undefined) out.push(["a number below its minimum", field.min - 1]);
      if (field.max !== undefined) out.push(["a number above its maximum", field.max + 1]);
      return out;
    }
    case "boolean":
      return [["a text instead of yes or no", "true"]];
    case "select":
      return [["a value that is not one of its options", "mxm-not-an-option"]];
    default:
      return [["a number instead of a text", 5]];
  }
}

/**
 * Options that do not match the resource fields: a key nobody declared, and each field with a value
 * it does not admit. Only those the manifest really rejects remain (a field not shown with these
 * options is not validated: its value is discarded).
 */
function invalidOptionsOf(
  fields: readonly ConnectorField[],
  valid: FieldValues,
): [string, FieldValues][] {
  const candidates: [string, FieldValues][] = [
    ["an option the manifest does not declare", { ...valid, mxmUnknownOption: "x" }],
  ];
  for (const field of fields) {
    for (const [what, value] of invalidValuesOf(field)) {
      candidates.push([`"${field.key}" set to ${what}`, { ...valid, [field.key]: value }]);
    }
  }
  return candidates.filter(([, options]) => !parseFieldValues(fields, options).ok);
}

const readOptions: ConformanceCheck = {
  id: "read_options",
  title: "A read gets its options checked against the manifest, and completed with defaults",
  async run(scope) {
    if (scope.manifest.family === "sql") skip("the sql family reads no resources");
    const { fields } = scope.manifest.resource;
    const base = scope.readOf("types");
    const session = await scope.open();
    const read = session.read;
    if (!read) fail("the session has no read method");
    const reading = (options: FieldValues) =>
      read.call(session, { ...base, options, limits: WIDE_LIMITS }, scope.call());
    for (const [what, options] of invalidOptionsOf(fields, base.options)) {
      const error = await thrownBy(async () => {
        await (await reading(options)).close();
      });
      if (error === null) fail(`a read with ${what} was accepted`);
      const rejected =
        isAppError(error) &&
        error.code === "validation_failed" &&
        error.details.reason === "invalid_fields";
      if (!rejected) {
        fail(`a read with ${what} failed as ${describeError(error)}, not as invalid fields`);
      }
    }
    // What has a default value can be left out: the read receives it complete.
    const defaults = new Map<string, FieldValue | undefined>(
      fields.map((field) => [field.key, field.default]),
    );
    const minimal = Object.fromEntries(
      Object.entries(base.options).filter(([key, value]) => defaults.get(key) !== value),
    );
    const full = await scope.readAll(await reading(base.options));
    let short: ReadResult;
    try {
      short = await scope.readAll(await reading(minimal));
    } catch (error) {
      fail(`a read that leaves the default options out failed: ${describeError(error)}`);
    }
    if (short.rows.length !== full.rows.length) {
      fail("a read that leaves the default options out returned other rows");
    }
  },
};

/** The columns of the type table that can be used as a parameter, with their type. */
function paramColumns(scope: CheckScope) {
  const table = scope.table("types");
  return table.columns
    .map((column, position) => ({ column, position }))
    .filter(
      (entry): entry is { column: { name: string; type: ParamType }; position: number } =>
        entry.column.name !== "id" &&
        (PARAM_TYPES as readonly string[]).includes(entry.column.type),
    );
}

function paramOf(type: ParamType, value: CommonValue, name = "p1"): QueryParam {
  return { name, type, value } as QueryParam;
}

const parameters: ConformanceCheck = {
  id: "parameters",
  title: "A parameter of each type reaches the source with its exact value",
  async run(scope) {
    requireSql(scope);
    const session = await scope.open();
    const path = scope.pathOf("types");
    const table = scope.table("types");
    for (const { column, position } of paramColumns(scope)) {
      for (const row of table.rows) {
        const value = row[position] ?? null;
        if (value === null) continue;
        const { sql, params } = scope.selectWhere(path, column.name, paramOf(column.type, value));
        let result: ReadResult;
        try {
          result = await scope.query(session, sql, params);
        } catch (error) {
          fail(`${column.name} = ${shown(value)} (${column.type}) failed: ${describeError(error)}`);
        }
        const expected = table.rows
          .filter((other) => sameCommonValue(column.type, other[position] ?? null, value))
          .map((other) => idOf(other[0]) ?? -1);
        const ids = idsOf(result);
        if (!sameIds(ids, expected)) {
          fail(
            `${column.name} = ${shown(value)} (${column.type}) returned rows ${shown(ids)}, not ${shown(expected)}`,
          );
        }
      }
    }
    // As in SQL: nothing is equal to a null value.
    const { sql, params } = scope.selectWhere(path, "texto", paramOf("text", null));
    const nothing = await scope.query(session, sql, params);
    if (nothing.rows.length > 0) fail("a comparison with a null parameter returned rows");
  },
};

/** Two values of each numeric type that sort differently as numbers than as texts. */
const ORDERED_PAIRS: readonly (readonly [ParamType, CommonValue, CommonValue])[] = [
  ["integer", 9, 10],
  ["decimal", "9.5", "10.25"],
  ["float", 9.5, 10.25],
];

const parameterTypes: ConformanceCheck = {
  id: "parameter_types",
  title: "A parameter keeps its type where no column gives it one",
  async run(scope) {
    requireSql(scope);
    const session = await scope.open();
    const path = scope.pathOf("types");
    const all = scope.table("types").rows.length;
    const unsupported = scope.harness.unsupportedTypes ?? [];
    for (const [type, low, high] of ORDERED_PAIRS) {
      if (unsupported.includes(type)) continue;
      // The smaller against the larger brings everything; the other way round, nothing. Compared as
      // texts it comes out backwards.
      for (const [left, right, expected] of [
        [low, high, all],
        [high, low, 0],
      ] as const) {
        const { sql, params } = scope.selectCompare(
          path,
          paramOf(type, left, "p1"),
          paramOf(type, right, "p2"),
        );
        let result: ReadResult;
        try {
          result = await scope.query(session, sql, params);
        } catch (error) {
          fail(`comparing two ${type} parameters failed: ${describeError(error)}`);
        }
        if (result.rows.length !== expected) {
          fail(
            `${shown(left)} < ${shown(right)} as ${type} parameters returned ${result.rows.length} rows, not ${expected}: they did not reach the source as ${type}`,
          );
        }
      }
    }
  },
};

const formulas: ConformanceCheck = {
  id: "formulas",
  title: "The source calculates a formula like the server does",
  async run(scope) {
    requireSql(scope);
    const dialect = scope.dialect();
    if (dialect.formulas === undefined) skip("the dialect declares no formulas");
    const table = scope.fixture.formulas;
    const path = scope.source.formulasPath?.();
    if (table === undefined || path === undefined) {
      fail("the dialect declares formulas and the test source gives no formulasPath");
    }
    const session = await scope.open();
    const comparison = new FormulaComparison(
      dialect,
      table,
      path,
      async ({ sql, params }) => (await scope.query(session, sql, params)).rows,
    );
    const problems = await compareFormulas(comparison, RANDOM_FORMULAS);
    const [first] = problems;
    if (first !== undefined) {
      fail(`${problems.length} of ${comparison.compared} formulas differ. ${first}`);
    }
  },
};

const maliciousValues: ConformanceCheck = {
  id: "malicious_values",
  title: "Values built to break a query arrive intact and change nothing",
  async run(scope) {
    requireSql(scope);
    const session = await scope.open();
    const path = scope.pathOf("hostile");
    const lookFor = async (value: string): Promise<number[]> => {
      const { sql, params } = scope.selectWhere(path, "valor", paramOf("text", value));
      try {
        return idsOf(await scope.query(session, sql, params));
      } catch (error) {
        fail(`looking for ${shown(value)} failed: ${describeError(error)}`);
      }
    };
    for (const [index, value] of MALICIOUS_VALUES.entries()) {
      const ids = await lookFor(value);
      if (!sameIds(ids, [index + 1])) {
        fail(`looking for ${shown(value)} returned rows ${shown(ids)}, not [${index + 1}]`);
      }
    }
    const absent = await lookFor("nadie' OR '1'='1");
    if (absent.length > 0) fail(`a value that is not in the table returned rows ${shown(absent)}`);
    // Nothing of what was sent changed the table.
    const after = await scope.query(session, scope.selectAll(path));
    const at = columnIndex(after, "valor");
    const ids = idsOf(after);
    if (ids.length !== MALICIOUS_VALUES.length) fail("the hostile table changed: rows are missing");
    after.rows.forEach((row, position) => {
      const id = ids[position] ?? 0;
      if (row[at] !== MALICIOUS_VALUES[id - 1]) fail(`the hostile table changed at row ${id}`);
    });
    assertLiteralKeepsTypes(scope);
  },
};

/** A text that closes a quote and goes on as a query. It does not have the shape of any type. */
const BREAKOUT = "1' OR '1'='1";

/**
 * `literal` receives values of eight types, and only text always goes between quotes. A value that
 * does not have the shape of its type (an integer that is not digits) cannot come out written as it
 * arrived: `literal` rejects it or encloses it. Whoever calls already validates each value; this is
 * the second barrier.
 */
function assertLiteralKeepsTypes(scope: CheckScope): void {
  const { literal } = scope.connector;
  if (!literal) return;
  for (const type of PARAM_TYPES) {
    if (type === "text") continue;
    let written: string;
    try {
      written = literal(paramOf(type, BREAKOUT));
    } catch {
      continue;
    }
    if (typeof written === "string" && written.includes(BREAKOUT)) {
      fail(
        `literal wrote a ${type} value that is not a ${type} just as it came: ${shown(written)}`,
      );
    }
  }
}

/** A value with quotes or backslashes, and with nothing a source would not let one write on a line. */
function writableAsText(value: string): boolean {
  return (value.includes("'") || value.includes("\\")) && !/\p{Cc}/u.test(value);
}

const stringEscape: ConformanceCheck = {
  id: "string_escape",
  title: "A quoted text in a query reads as the dialect says: the declared escape is the source's",
  async run(scope) {
    requireSql(scope);
    const session = await scope.open();
    const path = scope.pathOf("hostile");
    let tried = 0;
    for (const [index, value] of MALICIOUS_VALUES.entries()) {
      if (!writableAsText(value)) continue;
      tried += 1;
      let ids: number[];
      try {
        ids = idsOf(await scope.query(session, scope.selectWhereText(path, "valor", value)));
      } catch (error) {
        fail(`a query with ${shown(value)} written as a text failed: ${describeError(error)}`);
      }
      if (!sameIds(ids, [index + 1])) {
        fail(
          `${shown(value)} written as a text returned rows ${shown(ids)}, not [${index + 1}]: the source does not read texts with the declared stringEscape`,
        );
      }
    }
    if (tried === 0) fail("the suite has no value with quotes or backslashes to write as a text");
  },
};

const identifierNames: ConformanceCheck = {
  id: "identifier_names",
  title: "Names with quotes and backslashes stay enclosed: the declared escape is the source's",
  async run(scope) {
    requireSql(scope);
    const { source } = scope;
    const columnPath = source.path("hostile_column");
    const tablePath = source.path("hostile_table");
    const reason = source.hostileNamesUnsupported;
    if (columnPath === undefined && tablePath === undefined) {
      if (reason) skip(`the source does not admit these names: ${reason}`);
      fail("the test source created neither hostile name and gave no reason");
    }
    if ((columnPath === undefined || tablePath === undefined) && !reason) {
      fail("the test source created only one of the hostile names and gave no reason");
    }
    const session = await scope.open();
    if (tablePath) {
      let result: ReadResult;
      try {
        result = await scope.query(session, scope.selectAll(tablePath));
      } catch (error) {
        fail(`reading the table with a hostile name failed: ${describeError(error)}`);
      }
      if (!sameIds(idsOf(result), [1, 2])) {
        fail("reading the table with a hostile name returned other rows");
      }
    }
    if (columnPath) {
      let all: ReadResult;
      try {
        all = await scope.query(session, scope.selectAll(columnPath));
      } catch (error) {
        fail(`reading the table with a hostile column failed: ${describeError(error)}`);
      }
      if (!all.columns.some((column) => column.name === HOSTILE_COLUMN_NAME)) {
        fail(`the hostile column name came back changed: ${shown(all.columns.map((c) => c.name))}`);
      }
      const { sql, params } = scope.selectWhere(
        columnPath,
        HOSTILE_COLUMN_NAME,
        paramOf("text", "dos"),
      );
      let found: ReadResult;
      try {
        found = await scope.query(session, sql, params);
      } catch (error) {
        fail(`filtering by the hostile column failed: ${describeError(error)}`);
      }
      if (!sameIds(idsOf(found), [2])) fail("filtering by the hostile column returned other rows");
    }
  },
};

const singleStatement: ConformanceCheck = {
  id: "single_statement",
  title: "Two statements in a row need the separator the dialect declares",
  async run(scope) {
    requireSql(scope);
    if (scope.dialect().statementSeparator === "optional") {
      skip("the dialect says statements need no semicolon: there is nothing to ask the source");
    }
    const session = await scope.open();
    const one = scope.selectAll(scope.pathOf("types"));
    for (const [gap, what] of [
      [" ", "a space"],
      ["\n", "a line break"],
    ] as const) {
      const error = await queryError(scope, session, `${one}${gap}${one}`);
      if (error === null) {
        fail(
          `two statements with only ${what} between them ran: the dialect has to declare statementSeparator "optional"`,
        );
      }
      expectSourceClass(error, ["syntax"], `two statements with only ${what} between them`);
    }
  },
};

/** A mark that does not exist in the source, to recognize it if a message repeats it. */
function newMarker(): string {
  return `mxm${Math.random().toString(16).slice(2, 12).padEnd(10, "0")}`;
}

interface ProvokedError {
  readonly what: string;
  readonly error: unknown;
  /** What was sent to the source and the fixed message cannot repeat. */
  readonly sent: readonly string[];
  /** The classes that are valid for this failure. */
  readonly expected: readonly SourceErrorClass[];
  /** There are sources where this is not an error. */
  readonly maySucceed?: boolean;
}

/** Errors the source has to give, with what was sent to it to provoke them. */
async function provokeErrors(scope: CheckScope): Promise<ProvokedError[]> {
  const session = await scope.open();
  const marker = newMarker();
  const sent = [marker];
  const provoked: ProvokedError[] = [];
  const typesPath = scope.pathOf("types");
  const missingPath = [...typesPath.slice(0, -1), `${marker}_tabla`];
  if (scope.manifest.family === "sql") {
    const expected = ["syntax"] as const;
    provoked.push({
      what: "a malformed query",
      error: await queryError(scope, session, `${marker} SELECT * FROM`),
      sent,
      expected,
    });
    provoked.push({
      what: "a query on a table that does not exist",
      error: await queryError(scope, session, scope.selectAll(missingPath)),
      sent,
      expected,
    });
    const missingColumn = scope.selectWhere(typesPath, `${marker}_columna`, paramOf("integer", 1));
    provoked.push({
      what: "a query on a column that does not exist",
      error: await queryError(scope, session, missingColumn.sql, missingColumn.params),
      sent,
      expected,
    });
    const value = `${marker}-valor`;
    const { sql, params } = scope.selectWhere(typesPath, "entero", paramOf("text", value));
    provoked.push({
      what: "a text parameter compared with a number",
      error: await queryError(scope, session, sql, params),
      sent,
      expected: ["syntax", "configuration"],
      // Comparing text with a number may not be an error in some sources.
      maySucceed: true,
    });
    return provoked;
  }
  // With a catalog resource, the suite builds the non-existent path on its own. Without it, what is
  // read is defined by the options or what was uploaded, and only the test source knows how to ask
  // for something missing.
  const read = scope.readOf("types");
  let missing: FixtureRead;
  if (read.resource !== undefined) {
    missing = { ...read, resource: missingPath };
  } else {
    const fromSource = scope.source.missingRead;
    if (!fromSource) {
      fail("the test source reads without a catalog path and gives no missingRead");
    }
    missing = fromSource.call(scope.source, marker);
  }
  provoked.push({
    what: "a read of something that does not exist",
    error: await thrownBy(async () => {
      const reading = session.read;
      if (!reading) fail("the session has no read method");
      const cursor = await reading.call(session, { ...missing, limits: WIDE_LIMITS }, scope.call());
      await scope.readAll(cursor);
    }),
    sent,
    expected: ["configuration"],
  });
  return provoked;
}

/**
 * Launches a job and asks about it until it finishes. If the source rejects it, on launching or on
 * asking, it throws that error.
 */
async function runJob(
  scope: CheckScope,
  session: ConnectorSession,
  sql: string,
): Promise<JobTicket> {
  const { start, check } = session;
  if (!start || !check) fail("the session lacks start or check");
  const ticket = await start.call(session, { sql, params: [], limits: WIDE_LIMITS }, scope.call());
  const deadline = Date.now() + 30_000;
  while ((await check.call(session, ticket, scope.call())) !== "done") {
    if (Date.now() > deadline) fail("a job neither failed nor finished");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return ticket;
}

/**
 * The same failures through the other paths a query has to reach the source: estimation and jobs.
 * Each path usually translates its errors on its own.
 */
async function provokeErrorsElsewhere(scope: CheckScope): Promise<ProvokedError[]> {
  const provoked: ProvokedError[] = [];
  if (scope.manifest.family !== "sql") return provoked;
  const withEstimate = declares(scope, "estimate");
  const withJobs = declares(scope, "async_jobs");
  if (!withEstimate && !withJobs) return provoked;
  const session = await scope.open();
  const marker = newMarker();
  const sql = `${marker} SELECT * FROM`;
  const expected = ["syntax"] as const;
  const { estimate } = session;
  if (withEstimate && estimate) {
    provoked.push({
      what: "an estimate of a malformed query",
      error: await thrownBy(() => estimate.call(session, { sql, params: [] }, scope.call())),
      sent: [marker],
      expected,
    });
  }
  if (withJobs) {
    provoked.push({
      what: "a job with a malformed query",
      error: await thrownBy(() => runJob(scope, session, sql)),
      sent: [marker],
      expected,
    });
  }
  return provoked;
}

const errorClasses: ConformanceCheck = {
  id: "error_classes",
  title: "Each error of the source falls in one of the seven classes",
  async run(scope) {
    const provoked = await provokeErrors(scope);
    for (const { what, error, expected, maySucceed } of provoked) {
      if (error === null && maySucceed) continue;
      expectSourceClass(error, expected, what);
    }
  },
};

const errorMessages: ConformanceCheck = {
  id: "error_messages",
  title: "The fixed message of an error never repeats what was sent to the source",
  async run(scope) {
    const provoked = [...(await provokeErrors(scope)), ...(await provokeErrorsElsewhere(scope))];
    for (const { what, error, sent } of provoked) {
      // That it is a source error, and of what class, is looked at by other checks.
      if (error === null || sourceErrorClass(error) === null || !isAppError(error)) continue;
      // Ignoring case: there are sources that return the names in another case.
      const exposed = `${error.message}\n${JSON.stringify(toPublicError(error))}`.toLowerCase();
      for (const text of sent) {
        if (exposed.includes(text.toLowerCase())) {
          fail(`${what}: the fixed message repeats what was sent: ${shown(error.message)}`);
        }
      }
    }
  },
};

/** How long one waits before cancelling a call already in progress. */
const ABORT_AFTER_MS = 300;

type CancelMoment = "midway" | "before";

/**
 * Cancels the slow request and demands it finish in time: from the moment it is cancelled, the
 * connector has `abortWithinMs` to stop delivering, whatever call it is in. `before` starts with
 * the signal already cancelled, which is how a call arrives when its time ran out just before.
 */
async function expectCancelled(
  scope: CheckScope,
  request: (signal: AbortSignal) => Promise<ResultCursor>,
  moment: CancelMoment,
): Promise<void> {
  const what = moment === "before" ? "a call that starts already cancelled" : "a cancelled call";
  const within = scope.abortWithinMs;
  const controller = new AbortController();
  const { signal } = controller;
  let lateTimer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        lateTimer = setTimeout(
          () => reject(new CheckFailure(`${what} was still going ${within} ms after the signal`)),
          within,
        );
      },
      { once: true },
    );
  });
  // If nobody gets to wait for it, that it does not stay as an error without an owner.
  tooLate.catch(() => undefined);
  const reason =
    moment === "before"
      ? new DOMException("The conformance suite ran out of time", "TimeoutError")
      : new Error("cancelled by the conformance suite");
  const cancel = () => controller.abort(reason);
  const timer = moment === "before" ? undefined : setTimeout(cancel, ABORT_AFTER_MS);
  if (moment === "before") cancel();
  let cursor: ResultCursor | undefined;
  try {
    cursor = await Promise.race([request(signal), tooLate]);
    for (;;) {
      const batch = await Promise.race([cursor.next(), tooLate]);
      if (batch !== null) continue;
      fail(
        signal.aborted
          ? `${what} ended as if nothing had happened`
          : `the slow request finished in under ${ABORT_AFTER_MS} ms: make it slower`,
      );
    }
  } catch (error) {
    if (error instanceof CheckFailure) throw error;
    if (!signal.aborted) {
      fail(`the slow request failed before it was cancelled: ${describeError(error)}`);
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(lateTimer);
  }
  if (cursor) await withDeadline(cursor.close(), within, "closing a cancelled result");
}

const abort: ConformanceCheck = {
  id: "abort",
  title: "A cancelled call ends in time, also if it starts cancelled, and the session stays usable",
  async run(scope) {
    const slow = scope.source.slow;
    if (!slow) {
      if (declares(scope, "cancel")) {
        fail("the connector declares cancel, but the test source gives no slow request");
      }
      skip("the test source gives no slow request");
    }
    const session = await scope.open();
    const limits: ExecutionLimits = { ...WIDE_LIMITS, maxBatchRows: 1 };
    const request = async (signal: AbortSignal) => {
      if ("sql" in slow) {
        const execute = session.execute;
        if (!execute) fail("the session has no execute method");
        return execute.call(session, { sql: slow.sql, params: [], limits }, scope.call(signal));
      }
      const read = session.read;
      if (!read) fail("the session has no read method");
      return read.call(session, { ...slow.read, limits }, scope.call(signal));
    };
    for (const moment of ["midway", "before"] as const) {
      await expectCancelled(scope, request, moment);
      const after = await thrownBy(() => scope.readTable(session, "types"));
      if (after !== null) fail(`after cancelling, the session failed: ${describeError(after)}`);
    }
    const activeWork = scope.source.activeWork;
    if (!declares(scope, "cancel") || !activeWork) return;
    const until = Date.now() + scope.abortWithinMs;
    while ((await activeWork.call(scope.source)) > 0) {
      if (Date.now() > until) fail("cancelling did not stop the work in the source");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
};

const estimate: ConformanceCheck = {
  id: "estimate",
  title: "An estimate says what a query would cost, without running it",
  async run(scope) {
    if (!declares(scope, "estimate")) skip("the connector does not declare estimate");
    const session = await scope.open();
    const estimating = session.estimate;
    if (!estimating) fail("the session has no estimate method");
    const sql = scope.selectAll(scope.pathOf("types"));
    const result = await estimating.call(session, { sql, params: [] }, scope.call());
    const valid = (n: unknown) =>
      n === undefined || (typeof n === "number" && n >= 0 && Number.isFinite(n));
    if (result === null || typeof result !== "object") fail("estimate did not return an object");
    if (!valid(result.bytesRead) || !valid(result.rows)) fail(`estimate returned ${shown(result)}`);
    if (result.bytesRead === undefined && result.rows === undefined) {
      fail("estimate returned neither bytes nor rows");
    }
    const error = await thrownBy(() =>
      estimating.call(session, { sql: `${newMarker()} SELECT`, params: [] }, scope.call()),
    );
    expectSourceClass(error, ["syntax"], "estimating a malformed query");
  },
};

const asyncJobs: ConformanceCheck = {
  id: "async_jobs",
  title: "A job started in one session is checked, collected and stopped from another",
  async run(scope) {
    if (!declares(scope, "async_jobs")) skip("the connector does not declare async_jobs");
    const first = await scope.open();
    const { start } = first;
    if (!start) fail("the session has no start method");
    const sql = scope.selectAll(scope.pathOf("long"));
    const ticket = await start.call(first, { sql, params: [], limits: WIDE_LIMITS }, scope.call());
    const read: unknown = JSON.parse(JSON.stringify(ticket) ?? "null");
    if (JSON.stringify(read) !== JSON.stringify(ticket) || read === null) {
      fail("the job ticket does not survive being stored as JSON");
    }
    if (!isCommonValue("json", read)) fail("the job ticket is not a plain JSON value");
    const stored: JobTicket = read;
    await scope.close(first);

    const second = await scope.open();
    const { check, collect, stop } = second;
    if (!check || !collect || !stop) fail("the session lacks check, collect or stop");
    const until = Date.now() + 30_000;
    let wait = 20;
    for (;;) {
      const state = await check.call(second, stored, scope.call());
      if (!JOB_STATES.includes(state)) fail(`check returned ${shown(state)}`);
      if (state === "done") break;
      if (Date.now() > until) fail("the job did not finish within 30 seconds");
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 500);
    }
    const cursor = await collect.call(second, stored, { limits: WIDE_LIMITS }, scope.call());
    const result = await scope.readAll(cursor);
    if (
      !sameIds(
        idsOf(result),
        Array.from({ length: LONG_ROW_COUNT }, (_, i) => i + 1),
      )
    ) {
      fail("the collected job does not have the rows of the query");
    }
    const stopped = await thrownBy(() => stop.call(second, stored, scope.call()));
    if (stopped !== null) fail(`stopping a finished job failed: ${describeError(stopped)}`);

    // A job with a badly written query fails on launching it or on asking about it.
    const failing = await thrownBy(() => runJob(scope, second, `${newMarker()} SELECT`));
    expectSourceClass(failing, ["syntax"], "a job with a malformed query");
  },
};

const readOnlySession: ConformanceCheck = {
  id: "read_only_session",
  title: "A read-only session refuses to write, even with a credential that can",
  async run(scope) {
    if (!declares(scope, "read_only_session")) {
      skip("the connector does not declare read_only_session");
    }
    const { writer } = scope.source;
    if (!writer)
      fail("the connector declares read_only_session, but the test source has no writer");
    const session = await scope.open(writer);
    const path = scope.pathOf("long");
    const { sql: select, params } = scope.selectWhere(path, "id", paramOf("integer", 1));
    const sql = select.replace(/^SELECT \* FROM/, "DELETE FROM");
    const error = await queryError(scope, session, sql, params);
    expectSourceClass(error, ["permission"], "a delete in a read-only session");
    const check = await scope.open();
    const after = await scope.readTable(check, "long");
    if (after.rows.length !== LONG_ROW_COUNT) fail("the delete changed the table");
  },
};

const secrets: ConformanceCheck = {
  id: "secrets",
  title: "No secret shows up in a report, an error, a log line or anything returned",
  async run(scope) {
    const keys = secretKeysOf(scope.manifest.config.fields);
    if (keys.length === 0) skip("the connector has no secret fields");
    const values = new Set<string>();
    for (const [name, config] of configsOf(scope)) {
      for (const key of keys) {
        const value = config[key];
        if (typeof value !== "string" || value === "") continue;
        if (value.length < MIN_SECRET_LENGTH) {
          fail(
            `the test source's ${name}.${key} is too short to look for: use ${MIN_SECRET_LENGTH} characters or more`,
          );
        }
        values.add(value);
        values.add(encodeURIComponent(value));
      }
    }
    if (values.size === 0) fail("the test source gives no secret values to look for");
    const places: [string, unknown][] = [
      ["something the connector returned", scope.record.outputs],
      ["an error", scope.record.errors],
      ["a log line", scope.record.logged],
    ];
    for (const [place, content] of places) {
      const texts = textsIn(content);
      for (const secret of values) {
        if (texts.some((text) => text.includes(secret))) fail(`a secret shows up in ${place}`);
      }
    }
  },
};

const requirements: ConformanceCheck = {
  id: "requirements",
  title: "The connector uses no requirement it does not declare",
  async run(scope) {
    const uses = scope.record.networkUses;
    if (uses > 0 && !scope.manifest.requirements.includes("outbound_network")) {
      fail(`the connector asked for the network ${uses} times without declaring outbound_network`);
    }
  },
};

/** The whole suite, in order. */
export const CONFORMANCE_CHECKS: readonly ConformanceCheck[] = [
  manifest,
  settingsVersions,
  connectionTest,
  wrongCredential,
  unreachable,
  noReadPermission,
  sessionMethods,
  catalog,
  types,
  batches,
  rowLimit,
  limitsRejected,
  readOptions,
  parameters,
  parameterTypes,
  formulas,
  maliciousValues,
  stringEscape,
  identifierNames,
  singleStatement,
  errorClasses,
  errorMessages,
  abort,
  estimate,
  asyncJobs,
  readOnlySession,
  secrets,
  requirements,
];

/** For report messages: a short one-line text. */
export function oneLine(text: string): string {
  return clip(text.replace(/\s+/g, " "), 300);
}
