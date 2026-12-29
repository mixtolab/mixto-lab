/**
 * The conformance suite on the fake connectors: all three pass it, also one without a catalog and a
 * local source, and each version broken on purpose fails in the corresponding check, and only in
 * that one.
 */
import { describe, expect, it } from "vitest";
import {
  type AnyConnector,
  type CollectRequest,
  type ConnectorContext,
  type ConnectorSession,
  checkConnector,
  type ExecuteRequest,
  type ExecutionLimits,
  failedStep,
  type IntrospectRequest,
  type QueryParam,
  type ResultCursor,
  type TestReport,
  testReport,
  type UploadedContent,
} from "../connector";
import { cursorFromBatches } from "../cursor";
import { SourceError, type SourceErrorClass, sourceErrorClass } from "../errors";
import type { FieldValues, TextField } from "../fields";
import { type ConnectorManifest, quoteIdentifier } from "../manifest";
import {
  CONFORMANCE_NAMESPACE,
  createMemoryInlineConnector,
  createMemoryRowsConnector,
  createMemorySource,
  createMemorySqlConnector,
  createTestContext,
  MEMORY_INLINE_MANIFEST,
  MEMORY_ROWS_MANIFEST,
  MEMORY_SQL_MANIFEST,
  MEMORY_SQL_STORED_V1,
  type MemoryHarnessOptions,
  type MemorySource,
  type MemoryTable,
  memoryCursor,
  memoryHarness,
  memoryInlineHarness,
  memoryInlineLiteral,
  memoryRowsHarness,
  memorySqlHarness,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "../testing";
import { isCommonValue } from "../values";
import { type CheckId, CONFORMANCE_CHECKS } from "./checks";
import {
  conformanceFixture,
  type FixtureTableKey,
  HOSTILE_COLUMN_NAME,
  HOSTILE_TABLE_NAME,
  MALICIOUS_VALUES,
} from "./fixture";
import type { ConformanceHarness } from "./harness";
import { failedChecks, formatReport, runConformance } from "./run";
import { CheckFailure, CheckScope, newRunRecord, WIDE_LIMITS } from "./scope";

const SLOW = 30_000;

function statusOf(report: Awaited<ReturnType<typeof runConformance>>, id: CheckId) {
  return report.checks.find((check) => check.id === id)?.status;
}

// ── How to break a connector ───────────────────────────────────────────────────────────

type SessionChange = (
  session: ConnectorSession,
  config: FieldValues,
  context: ConnectorContext,
) => ConnectorSession;

/** The same connector, with some pieces changed. */
function changed(base: AnyConnector, change: Partial<AnyConnector>): AnyConnector {
  return {
    manifest: base.manifest,
    test: (config, context) => base.test(config, context),
    open: (config, context) => base.open(config, context),
    upgrades: base.upgrades,
    ...(base.literal ? { literal: base.literal } : {}),
    ...change,
  };
}

/** The same connector, with its session changed. */
function withSession(base: AnyConnector, change: SessionChange): AnyConnector {
  return changed(base, {
    open: async (config, context) => change(await base.open(config, context), config, context),
  });
}

/** The same connector, with `execute` changed. */
function withExecute(
  base: AnyConnector,
  execute: (
    original: (request: ExecuteRequest, signal: AbortSignal) => Promise<ResultCursor>,
    request: ExecuteRequest,
    signal: AbortSignal,
  ) => Promise<ResultCursor>,
): AnyConnector {
  return withSession(base, (session) => ({
    ...session,
    close: () => session.close(),
    execute: (request, call) =>
      execute(
        (r, signal) => {
          if (!session.execute) throw new Error("no execute");
          return session.execute.call(session, r, { signal });
        },
        request,
        call.signal,
      ),
  }));
}

/** A result with its rows changed. */
function mapRows(cursor: ResultCursor, change: (value: unknown) => unknown): ResultCursor {
  return {
    ...cursor,
    columns: cursor.columns,
    next: async () => {
      const batch = await cursor.next();
      return batch === null ? null : (batch.map((row) => row.map(change)) as never);
    },
    stats: () => cursor.stats(),
    close: () => cursor.close(),
  };
}

/** A diagnostic with the error class of its steps changed. */
function reclassReport(
  report: TestReport,
  from: SourceErrorClass,
  to: SourceErrorClass,
): TestReport {
  return {
    ...report,
    steps: report.steps.map((step) =>
      step.error?.errorClass === from
        ? { ...step, error: { ...step.error, errorClass: to } }
        : step,
    ),
  };
}

function reclass(error: unknown, from: SourceErrorClass, to: SourceErrorClass): unknown {
  return sourceErrorClass(error) === from
    ? new SourceError(to, "The source failed", { cause: error })
    : error;
}

/** The same source error, with another fixed message. The rest stays the same. */
function reworded(
  error: unknown,
  message: (fixed: string, sourceMessage: string) => string,
): unknown {
  const errorClass = sourceErrorClass(error);
  if (errorClass === null || !(error instanceof SourceError)) return error;
  const { sourceMessage } = error;
  return new SourceError(errorClass, message(error.message, sourceMessage ?? ""), {
    ...(sourceMessage === undefined ? {} : { sourceMessage }),
  });
}

function harnessWith(
  connector: (sources: readonly MemorySource[]) => AnyConnector,
  options: Omit<MemoryHarnessOptions, "connector"> = {},
) {
  return memoryHarness({ connector, ...options });
}

const sqlHarnessWith = (change: (base: AnyConnector) => AnyConnector) =>
  harnessWith((sources) => change(createMemorySqlConnector(sources)), {
    storedExamples: { 1: MEMORY_SQL_STORED_V1 },
  });

/** The memory connector, which does not open with the accounts said because they can write. */
const refusing = (base: AnyConnector, users: readonly string[]): AnyConnector =>
  changed(base, {
    open: async (config, context) => {
      if (users.includes(String(config.user))) {
        throw new SourceError("permission", "The credential can write");
      }
      return base.open(config, context);
    },
  });

/**
 * The same connector, which declares that it asks for a credential that does not write (ADR 0286).
 */
const requiringReadOnly = (base: AnyConnector): AnyConnector =>
  changed(base, {
    manifest: {
      ...base.manifest,
      capabilities: base.manifest.capabilities.filter((name) => name !== "read_only_session"),
      requiresReadOnlyCredential: true,
    },
  });

// ── A connector without a catalog: an option says what is read ─────────────────────────

const label = { en: "Label", es: "Etiqueta" };

/**
 * `memory-rows` without a catalog: the table goes in an option, like the path in an API connector.
 */
const BY_OPTION_MANIFEST = {
  ...MEMORY_ROWS_MANIFEST,
  id: "memory-by-option",
  resource: { fields: [{ key: "table", kind: "text", label, required: true }] },
  capabilities: ["cancel", "streaming"],
} as const satisfies ConnectorManifest;

function byOptionConnector(sources: readonly MemorySource[]): AnyConnector {
  const base: AnyConnector = createMemoryRowsConnector(sources);
  return changed(base, {
    manifest: BY_OPTION_MANIFEST,
    open: async (config, context) => {
      const session = await base.open(config, context);
      return {
        close: () => session.close(),
        read: (request, call) => {
          if (!session.read) throw new Error("no read");
          const resource = [CONFORMANCE_NAMESPACE, String(request.options.table)];
          return session.read.call(session, { ...request, options: {}, resource }, call);
        },
      };
    },
  });
}

/**
 * Its harness: each read goes through the option, and the non-existent one carries the suite's
 * mark.
 */
function byOptionHarness(
  options: {
    readonly change?: (base: AnyConnector) => AnyConnector;
    readonly withoutMissingRead?: boolean;
  } = {},
): ConformanceHarness {
  const change = options.change ?? ((base: AnyConnector) => base);
  const base = harnessWith((sources) => change(byOptionConnector(sources)));
  return {
    ...base,
    start: async (fixture) => {
      const source = await base.start(fixture);
      const nameOf = (key: string) => fixture.tables.find((t) => t.key === key)?.name ?? "";
      return {
        ...source,
        read: (key) => ({ options: { table: nameOf(key) } }),
        slow: { read: { options: { table: "lento" } } },
        ...(options.withoutMissingRead
          ? {}
          : { missingRead: (marker: string) => ({ options: { table: `${marker}_tabla` } }) }),
      };
    },
  };
}

// ── A local source: without network or credential ──────────────────────────────────────

const LOCAL_FOLDER = "datos-inventados";

const LOCAL_MANIFEST = {
  contract: 3,
  id: "memory-local",
  version: "1.0.0",
  name: { en: "Local tables", es: "Tablas locales" },
  family: "tabular",
  settingsVersion: 1,
  config: { fields: [{ key: "folder", kind: "text", label, required: true }] },
  resource: { fields: [] },
  capabilities: ["catalog"],
  // It reads from the server where the installation runs: it does not go out to the network.
  requirements: ["local_files"],
} as const satisfies ConnectorManifest;

/**
 * A connector that reads from its own machine. `usesNetwork` breaks it: it asks for the network
 * without declaring it.
 */
function localHarness(options: { readonly usesNetwork?: boolean } = {}): ConformanceHarness {
  const source = createMemorySource({ address: "local", port: 0, accounts: [], tables: [] });
  const tables: MemoryTable[] = [];
  const missing = () => new SourceError("configuration", "That folder does not exist");
  const connector: AnyConnector = {
    manifest: LOCAL_MANIFEST,
    upgrades: {},
    // It reports only the steps that apply to it: without network there is no `resolve`, and
    // without credential there is no `authenticate`.
    test: async (config) => {
      if (config.folder !== LOCAL_FOLDER) return testReport([failedStep("connect", missing())]);
      return testReport(
        [
          { step: "connect", status: "passed" },
          { step: "read", status: "passed" },
          { step: "write_check", status: "passed" },
        ],
        { writeAccess: "not_detected" },
      );
    },
    open: async (config, context) => {
      if (config.folder !== LOCAL_FOLDER) throw missing();
      if (options.usesNetwork) await context.network.endpoint({ host: SAMPLE_HOST, port: 1 });
      return {
        introspect: async (request) => ({
          resources: tables.slice(0, request.maxResources).map((table) => ({
            path: table.path,
            kind: "table" as const,
            columns: table.columns,
          })),
          truncated: tables.length > request.maxResources,
        }),
        read: async (request, call) => {
          const table = tables.find((t) => t.path.join("/") === request.resource?.join("/"));
          if (!table) throw new SourceError("configuration", "That resource does not exist");
          return memoryCursor(source, table, table.rows, request.limits, call);
        },
        close: async () => {},
      };
    },
  };
  return {
    connector,
    abortWithinMs: 1000,
    checkTimeoutMs: 20_000,
    start: async (fixture) => {
      tables.splice(0, tables.length);
      for (const table of fixture.tables) {
        tables.push({ path: [LOCAL_FOLDER, table.name], columns: table.columns, rows: table.rows });
      }
      const pathOf = (key: string) => {
        const table = fixture.tables.find((t) => t.key === key);
        return table ? [LOCAL_FOLDER, table.name] : undefined;
      };
      return {
        network: createTestContext({ hosts: { [SAMPLE_HOST]: "10.20.30.40" } }).network,
        config: { folder: LOCAL_FOLDER },
        path: pathOf,
        read: (key) => {
          const path = pathOf(key);
          return path ? { resource: path, options: {} } : { options: {} };
        },
        stop: async () => {},
      };
    },
  };
}

// ── The suite data ─────────────────────────────────────────────────────────────────────

describe("los datos de la suite", () => {
  it("cada valor tiene la forma única de su tipo", () => {
    for (const table of conformanceFixture().tables) {
      for (const row of table.rows) {
        table.columns.forEach((column, index) => {
          expect(isCommonValue(column.type, row[index] ?? null)).toBe(true);
        });
      }
    }
  });

  it("los valores maliciosos son distintos entre sí y no están vacíos", () => {
    expect(new Set(MALICIOUS_VALUES).size).toBe(MALICIOUS_VALUES.length);
    expect(MALICIOUS_VALUES.every((value) => value.length > 0)).toBe(true);
  });

  it("los nombres raros traen las tres comillas de cierre y barras invertidas", () => {
    for (const name of [HOSTILE_COLUMN_NAME, HOSTILE_TABLE_NAME]) {
      for (const mark of ['"', "`", "]", "\\"]) expect(name).toContain(mark);
    }
  });

  it("deja fuera las columnas de los tipos que la fuente no tiene", () => {
    const types = conformanceFixture(["json", "binary"]).tables[0];
    expect(types?.columns.map((column) => column.type)).not.toContain("json");
    expect(types?.columns.map((column) => column.type)).not.toContain("binary");
    expect(types?.rows.every((row) => row.length === types.columns.length)).toBe(true);
  });
});

// ── The fake connectors pass ───────────────────────────────────────────────────────────

describe("los conectores de mentira pasan la suite", () => {
  it("la suite tiene 28 comprobaciones", () => {
    expect(CONFORMANCE_CHECKS).toHaveLength(28);
    expect(new Set(CONFORMANCE_CHECKS.map((check) => check.id)).size).toBe(28);
  });

  it("memory-sql pasa todo lo que vale para sql", { timeout: SLOW }, async () => {
    const report = await runConformance(memorySqlHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(report.ok).toBe(true);
    // The only thing that does not apply to it: it reads no resources, so it has no read options,
    // and a fake source does not know how to calculate, so it declares no formulas.
    expect(report.checks.map((check) => [check.id, check.status])).toEqual(
      CONFORMANCE_CHECKS.map((check) => [
        check.id,
        check.id === "read_options" || check.id === "formulas" ? "skipped" : "passed",
      ]),
    );
  });

  it("memory-rows pasa, y salta lo que solo vale para sql", { timeout: SLOW }, async () => {
    const report = await runConformance(memoryRowsHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    const skipped = report.checks.filter((c) => c.status === "skipped").map((c) => c.id);
    expect(skipped).toEqual([
      "parameters",
      "parameter_types",
      "formulas",
      "malicious_values",
      "string_escape",
      "identifier_names",
      "single_statement",
      "estimate",
      "async_jobs",
      "read_only_session",
    ]);
    expect(statusOf(report, "read_options")).toBe("passed");
  });

  it("memory-inline pasa: su `literal` y su escape de nombres resisten", {
    timeout: SLOW,
  }, async () => {
    const report = await runConformance(memoryInlineHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(statusOf(report, "malicious_values")).toBe("passed");
    expect(statusOf(report, "identifier_names")).toBe("passed");
    // Without parameters, `literal` writes each value with its type, and the texts with
    // backslashes.
    expect(statusOf(report, "parameter_types")).toBe("passed");
    expect(statusOf(report, "string_escape")).toBe("passed");
    expect(statusOf(report, "single_statement")).toBe("passed");
  });

  it("un conector sin catálogo pasa: el arnés le entrega la lectura que tiene que fallar", {
    timeout: SLOW,
  }, async () => {
    const report = await runConformance(byOptionHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(statusOf(report, "catalog")).toBe("skipped");
    expect(statusOf(report, "error_classes")).toBe("passed");
    expect(statusOf(report, "error_messages")).toBe("passed");
    expect(statusOf(report, "read_options")).toBe("passed");
  });

  it("una fuente local pasa: sin red, sin credencial y con solo los pasos que le aplican", {
    timeout: SLOW,
  }, async () => {
    const report = await runConformance(localHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    const skipped = report.checks.filter((c) => c.status === "skipped").map((c) => c.id);
    expect(skipped).toEqual([
      "wrong_credential",
      "unreachable",
      "no_read_permission",
      "parameters",
      "parameter_types",
      "formulas",
      "malicious_values",
      "string_escape",
      "identifier_names",
      "single_statement",
      "abort",
      "estimate",
      "async_jobs",
      "read_only_session",
      "secrets",
    ]);
    expect(statusOf(report, "connection_test")).toBe("passed");
    expect(statusOf(report, "requirements")).toBe("passed");
  });

  it("uno que declara que no lee con una cuenta que escribe pasa si la rechaza", async () => {
    const report = await runConformance(
      sqlHarnessWith((base) => requiringReadOnly(refusing(base, ["editora", "editora-parcial"]))),
      { only: ["manifest", "connection_test"] },
    );
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(statusOf(report, "connection_test")).toBe("passed");
  });

  it("una fuente local que sale a la red sin declararlo no pasa", { timeout: SLOW }, async () => {
    const report = await runConformance(localHarness({ usesNetwork: true }));
    expect(failedChecks(report), formatReport(report)).toEqual(["requirements"]);
  });

  it("una fuente que no admite nombres raros salta esa comprobación y dice por qué", async () => {
    const report = await runConformance(
      harnessWith(createMemorySqlConnector, {
        storedExamples: { 1: MEMORY_SQL_STORED_V1 },
        hostileNamesUnsupported: "table names only take letters and digits",
      }),
      { only: ["identifier_names", "catalog"] },
    );
    const check = report.checks.find((c) => c.id === "identifier_names");
    expect(check?.status).toBe("skipped");
    expect(check?.detail).toContain("letters and digits");
    expect(statusOf(report, "catalog")).toBe("passed");
  });

  it("el informe no imprime los secretos de prueba", async () => {
    const leaky = sqlHarnessWith((base) =>
      changed(base, {
        test: async (config) => {
          throw new Error(`no conecta con ${String(config.password)}`);
        },
      }),
    );
    const report = await runConformance(leaky, { only: ["connection_test"] });
    expect(statusOf(report, "connection_test")).toBe("failed");
    const text = formatReport(report);
    expect(text).toContain("[secret]");
    expect(text).not.toContain("clave-de-prueba");
  });

  it("el informe tampoco imprime un secreto que quedó cortado, ni escrito como en una dirección", async () => {
    const leaky = (message: (password: string) => string) =>
      sqlHarnessWith((base) =>
        changed(base, {
          test: async (config) => {
            throw new Error(message(String(config.password)));
          },
        }),
      );
    // The text of an error is cut at 160 characters: the secret is left half.
    const cut = await runConformance(
      leaky((password) => `${"x".repeat(150)}${password}`),
      { only: ["connection_test"] },
    );
    expect(formatReport(cut)).toContain("[secret]…");
    expect(formatReport(cut)).not.toContain(SAMPLE_PASSWORD.slice(0, 5));

    const encoded = await runConformance(
      memoryHarness({
        connector: (sources) => {
          const base: AnyConnector = createMemorySqlConnector(sources);
          return changed(base, {
            test: async (config) => {
              throw new Error(`no conecta: ${encodeURIComponent(String(config.password))}`);
            },
          });
        },
        storedExamples: { 1: MEMORY_SQL_STORED_V1 },
        password: "clave de prueba/7f3a",
      }),
      { only: ["connection_test"] },
    );
    expect(formatReport(encoded)).toContain("[secret]");
    expect(formatReport(encoded)).not.toContain("clave%20de");
  });

  it("una fuente de prueba que no se apaga no hace perder el informe", async () => {
    const base = memorySqlHarness();
    const stopping = (stop: () => Promise<void>) => ({
      ...base,
      checkTimeoutMs: 300,
      start: async (fixture: Parameters<typeof base.start>[0]) => ({
        ...(await base.start(fixture)),
        stop,
      }),
    });
    const throws = await runConformance(
      stopping(async () => {
        throw new Error("the container is gone");
      }),
      { only: ["manifest", "connection_test"] },
    );
    expect(throws.ok).toBe(true);
    expect(statusOf(throws, "connection_test")).toBe("passed");
    const hangs = await runConformance(
      stopping(() => new Promise<void>(() => undefined)),
      { only: ["manifest"] },
    );
    expect(hangs.ok).toBe(true);
  });
});

describe("las opciones de una lectura", () => {
  it("la suite pide lecturas con cada opción que el manifiesto no admite", {
    timeout: SLOW,
  }, async () => {
    // `memory-rows` does not check its options: the contract rejects them.
    const seen: FieldValues[] = [];
    const harness = harnessWith((sources) =>
      withSession(createMemoryRowsConnector(sources), (session) => ({
        ...session,
        close: () => session.close(),
        read: (request, call) => {
          if (!session.read) throw new Error("no read");
          seen.push(request.options);
          return session.read.call(session, request, call);
        },
      })),
    );
    const report = await runConformance(harness, { only: ["read_options"] });
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    // Only options that match, and complete, reach the connector.
    expect(seen.length).toBeGreaterThan(0);
    for (const options of seen) expect(options).toEqual({ separator: "comma" });
  });
});

describe("los límites de cada llamado", () => {
  /** That a received limit is a finite number greater than 0, as the contract promises. */
  const isLimit = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  const validLimits = (limits: ExecutionLimits) =>
    isLimit(limits.maxRows) &&
    isLimit(limits.maxBatchRows) &&
    isLimit(limits.timeoutMs) &&
    (limits.maxBytesRead === undefined || isLimit(limits.maxBytesRead));

  it("la suite pide cada método con límites que no valen, y al conector no le llega ninguno", {
    timeout: SLOW,
  }, async () => {
    // The fake connectors do not check their limits: the contract rejects them.
    const seen: { method: string; valid: boolean }[] = [];
    const note = (method: string, valid: boolean) => seen.push({ method, valid });
    const sql = sqlHarnessWith((base) =>
      withSession(base, (session) => ({
        ...session,
        close: () => session.close(),
        introspect: (request: IntrospectRequest, call) => {
          if (!session.introspect) throw new Error("no introspect");
          note("introspect", isLimit(request.maxResources));
          return session.introspect.call(session, request, call);
        },
        execute: (request: ExecuteRequest, call) => {
          if (!session.execute) throw new Error("no execute");
          note("execute", validLimits(request.limits));
          return session.execute.call(session, request, call);
        },
        start: (request: ExecuteRequest, call) => {
          if (!session.start) throw new Error("no start");
          note("start", validLimits(request.limits));
          return session.start.call(session, request, call);
        },
        collect: (ticket, request: CollectRequest, call) => {
          if (!session.collect) throw new Error("no collect");
          note("collect", validLimits(request.limits));
          return session.collect.call(session, ticket, request, call);
        },
      })),
    );
    const rows = harnessWith((sources) =>
      withSession(createMemoryRowsConnector(sources), (session) => ({
        ...session,
        close: () => session.close(),
        read: (request, call) => {
          if (!session.read) throw new Error("no read");
          note("read", validLimits(request.limits));
          return session.read.call(session, request, call);
        },
      })),
    );
    for (const harness of [sql, rows]) {
      const report = await runConformance(harness, { only: ["limits"] });
      expect(failedChecks(report), formatReport(report)).toEqual([]);
      expect(statusOf(report, "limits")).toBe("passed");
    }
    // Only what was valid reached the connector: launching and collecting the real job, and the
    // read at the end. No catalog request arrived: the suite only sends them with a cap that is not
    // valid.
    expect(new Set(seen.map((entry) => entry.method))).toEqual(
      new Set(["execute", "start", "collect", "read"]),
    );
    expect(seen.filter((entry) => !entry.valid)).toEqual([]);
  });

  it("sobre una sesión que el contrato no revisó, la comprobación falla", {
    timeout: SLOW,
  }, async () => {
    // What would happen without the contract's check: the session receives the odd limit and reads
    // just the same.
    const harness = memoryRowsHarness();
    const fixture = conformanceFixture(harness.unsupportedTypes);
    const source = await harness.start(fixture);
    const checked = checkConnector(harness.connector);
    const unchecked = changed(checked, {
      open: async (config, context) => {
        const session = await checked.open(config, context);
        return {
          close: () => session.close(),
          read: (request, call) => {
            if (!session.read) throw new Error("no read");
            return session.read.call(session, { ...request, limits: WIDE_LIMITS }, call);
          },
        };
      },
    });
    const scope = new CheckScope({
      connector: unchecked,
      harness,
      source,
      fixture,
      record: newRunRecord(),
    });
    const check = CONFORMANCE_CHECKS.find((candidate) => candidate.id === "limits");
    try {
      const failure = await check?.run(scope).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CheckFailure);
      expect((failure as CheckFailure).message).toBe("a read with maxRows set to NaN was accepted");
    } finally {
      await scope.closeAll();
      await source.stop();
    }
  });
});

describe("lo que una fuente de prueba puede no tener", () => {
  /**
   * The same test source, without the wrong credential or without the server that does not answer.
   */
  function without(missing: "wrongCredential" | "unreachable") {
    const base = memorySqlHarness();
    return {
      ...base,
      start: async (fixture: Parameters<typeof base.start>[0]) => {
        const { [missing]: _left, ...source } = await base.start(fixture);
        return source;
      },
    };
  }

  it("un conector con secretos o con red no pasa sin una credencial equivocada ni un servidor caído", async () => {
    const wrong = await runConformance(without("wrongCredential"), { only: ["wrong_credential"] });
    expect(failedChecks(wrong)).toEqual(["wrong_credential"]);
    expect(wrong.checks.find((c) => c.id === "wrong_credential")?.detail).toContain(
      "gives no wrong credential",
    );
    const unreachable = await runConformance(without("unreachable"), { only: ["unreachable"] });
    expect(failedChecks(unreachable)).toEqual(["unreachable"]);
    expect(unreachable.checks.find((c) => c.id === "unreachable")?.detail).toContain(
      "gives no unreachable server",
    );
  });

  it("un conector sin catálogo no pasa sin la lectura que tiene que fallar", {
    timeout: SLOW,
  }, async () => {
    const report = await runConformance(byOptionHarness({ withoutMissingRead: true }));
    expect(failedChecks(report), formatReport(report)).toEqual(["error_classes", "error_messages"]);
    for (const id of ["error_classes", "error_messages"] as const) {
      expect(report.checks.find((c) => c.id === id)?.detail).toContain("gives no missingRead");
    }
  });

  it("sin una cuenta que escribe solo en una parte, esa mitad no se comprueba", async () => {
    const base = memorySqlHarness();
    const harness = {
      ...base,
      start: async (fixture: Parameters<typeof base.start>[0]) => {
        const { partialWriter: _left, ...source } = await base.start(fixture);
        return source;
      },
    };
    const report = await runConformance(harness, { only: ["connection_test"] });
    expect(failedChecks(report)).toEqual([]);
  });
});

// ── What the test source uploads (ADR 0100) ────────────────────────────────────────────

/** An uploaded content made of bytes in memory. */
function uploaded(name: string, bytes: Uint8Array): UploadedContent {
  return {
    name,
    size: bytes.byteLength,
    async *stream() {
      yield bytes;
    },
  };
}

const CSV = new TextEncoder().encode("id\n1\n");
/** The start of a zip, like a spreadsheet workbook's: it brings nulls and control characters. */
const ZIP = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00]);

/** `memory-rows`, with what its test source uploads and, if asked, another manifest. */
function uploadingHarness(options: {
  readonly upload?: (key: FixtureTableKey) => UploadedContent | undefined;
  readonly slow?: UploadedContent;
  readonly manifest?: ConnectorManifest;
  /** Tables the source could not create: they have no path, and asking to read them fails. */
  readonly notCreated?: readonly FixtureTableKey[];
  /** Tables the source gives no path, although they can be read. */
  readonly withoutPath?: readonly FixtureTableKey[];
  /** All the reads go through the catalog: the test source uploads nothing. */
  readonly byResource?: boolean;
  /** Only these tables are uploaded; the others go through the catalog. */
  readonly only?: readonly FixtureTableKey[];
}): ConformanceHarness {
  const base = memoryRowsHarness();
  const { manifest } = options;
  return {
    ...base,
    connector: manifest === undefined ? base.connector : changed(base.connector, { manifest }),
    start: async (fixture) => {
      const source = await base.start(fixture);
      const notCreated = (key: FixtureTableKey) => options.notCreated?.includes(key) === true;
      return {
        ...source,
        path: (key) =>
          notCreated(key) || options.withoutPath?.includes(key) ? undefined : source.path(key),
        read: (key) => {
          if (notCreated(key)) throw new Error(`the "${key}" table was not created`);
          if (options.byResource || options.only?.includes(key) === false) {
            return { resource: source.path(key) ?? [], options: {} };
          }
          const read = source.read?.(key) ?? { options: {} };
          const upload = options.upload?.(key);
          return upload === undefined ? read : { ...read, upload };
        },
        ...(options.slow === undefined
          ? {}
          : { slow: { read: { options: {}, upload: options.slow } } }),
      };
    },
  };
}

/** `memory-rows` that also accepts spreadsheet workbooks, and does not declare them text. */
const WITH_BOOKS_MANIFEST = {
  ...MEMORY_ROWS_MANIFEST,
  resource: {
    ...MEMORY_ROWS_MANIFEST.resource,
    upload: { extensions: ["csv", "xlsx"], text: [{ extension: "csv", encodings: ["utf-8"] }] },
  },
} as const satisfies ConnectorManifest;

async function manifestCheck(harness: ConformanceHarness) {
  const report = await runConformance(harness, { only: ["manifest"] });
  const check = report.checks.find((c) => c.id === "manifest");
  return { status: check?.status, detail: check?.detail ?? "" };
}

describe("lo que sube la fuente de prueba calza con lo declarado (manifest)", () => {
  it("archivos de texto con una extensión declarada texto pasan", async () => {
    const result = await manifestCheck(
      uploadingHarness({ upload: (key) => uploaded(`${key}.csv`, CSV) }),
    );
    expect(result).toEqual({ status: "passed", detail: "" });
  });

  it("una extensión que el conector no acepta no pasa", async () => {
    const result = await manifestCheck(
      uploadingHarness({ upload: (key) => uploaded(`${key}.json`, CSV) }),
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toContain(
      'the read of the "types" table uploads "types.json", and "json" is not one of resource.upload.extensions',
    );
  });

  it("lo que no es texto con una extensión declarada texto no pasa: la plataforma lo rechazaría", async () => {
    const result = await manifestCheck(
      uploadingHarness({ upload: (key) => uploaded(`${key}.csv`, ZIP) }),
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toContain(
      'uploads "types.csv", declared text in utf-8, and its start is not text in any of them',
    );
    // Text, but in an encoding the connector does not declare (it only declares UTF-8).
    const latin = Uint8Array.from([0x69, 0x64, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
    const other = await manifestCheck(
      uploadingHarness({ upload: (key) => uploaded(`${key}.csv`, latin) }),
    );
    expect(other.status).toBe("failed");
  });

  it("lo mismo con una extensión que el conector no declara texto pasa", async () => {
    const result = await manifestCheck(
      uploadingHarness({
        manifest: WITH_BOOKS_MANIFEST,
        upload: (key) => uploaded(`${key}.xlsx`, ZIP),
      }),
    );
    expect(result).toEqual({ status: "passed", detail: "" });
  });

  it("un conector que no declara subidas no recibe archivos", async () => {
    const { upload: _upload, ...resource } = MEMORY_ROWS_MANIFEST.resource;
    const result = await manifestCheck(
      uploadingHarness({
        manifest: { ...MEMORY_ROWS_MANIFEST, resource },
        upload: (key) => uploaded(`${key}.csv`, CSV),
      }),
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toContain(
      'uploads "types.csv", and the manifest declares no resource.upload',
    );
  });

  it("de la lectura lenta se mira el nombre y no se lee el contenido", async () => {
    const untouchable: UploadedContent = {
      name: "lento.csv",
      size: 1,
      stream() {
        throw new Error("la lectura lenta no se lee aquí");
      },
    };
    expect(await manifestCheck(uploadingHarness({ slow: untouchable }))).toEqual({
      status: "passed",
      detail: "",
    });
    const wrong = await manifestCheck(
      uploadingHarness({ slow: { ...untouchable, name: "lento.json" } }),
    );
    expect(wrong.status).toBe("failed");
    expect(wrong.detail).toContain('the slow read uploads "lento.json"');
  });

  it("una tabla que la fuente no pudo crear no se lee", async () => {
    const result = await manifestCheck(
      uploadingHarness({
        upload: (key) => uploaded(`${key}.csv`, CSV),
        notCreated: ["hostile_column", "hostile_table"],
      }),
    );
    expect(result).toEqual({ status: "passed", detail: "" });
  });

  it("un conector que declara subidas y cuya fuente de prueba no sube nada no pasa", async () => {
    // `memory-rows` declares `upload` and also reads from its catalog. With all the reads through
    // the catalog, the suite reads no upload and what was declared would be left untested.
    const result = await manifestCheck(uploadingHarness({ byResource: true }));
    expect(result.status).toBe("failed");
    expect(result.detail).toContain(
      'the manifest declares resource.upload, and the test source uploads neither the "types" nor the "long" table',
    );
    // The slow read does not count: its content is not read.
    const onlySlow = await manifestCheck(
      uploadingHarness({ byResource: true, slow: uploaded("lento.csv", CSV) }),
    );
    expect(onlySlow.status).toBe("failed");
    // Neither is a table the suite does not read from a `tabular` connector.
    const onlyHostile = await manifestCheck(
      uploadingHarness({ upload: (key) => uploaded(`${key}.csv`, CSV), only: ["hostile"] }),
    );
    expect(onlyHostile.status).toBe("failed");
    for (const failed of [onlySlow, onlyHostile]) {
      expect(failed.detail).toContain("the suite would read no upload");
    }
    // With only one of the two the suite reads, it passes.
    for (const key of ["types", "long"] as const) {
      const one = await manifestCheck(
        uploadingHarness({ upload: (k) => uploaded(`${k}.csv`, CSV), only: [key] }),
      );
      expect(one, key).toEqual({ status: "passed", detail: "" });
    }
  });

  it("lo que se sube para una tabla que la suite lee se mira aunque no tenga ruta", async () => {
    // A connector without a catalog may not give a table a path. What it uploads for it the
    // connector reads just the same, so it is looked at the same.
    for (const key of ["types", "long"] as const) {
      const result = await manifestCheck(
        uploadingHarness({
          upload: (k) => uploaded(k === key ? `${k}.json` : `${k}.csv`, CSV),
          withoutPath: [key],
        }),
      );
      expect(result.status, key).toBe("failed");
      expect(result.detail).toContain(
        `the read of the "${key}" table uploads "${key}.json", and "json" is not one of resource.upload.extensions`,
      );
    }
  });

  it("de un archivo largo se lee solo el comienzo que mira la plataforma", async () => {
    let chunks = 0;
    const endless: UploadedContent = {
      name: "largo.csv",
      size: Number.MAX_SAFE_INTEGER,
      async *stream() {
        for (;;) {
          chunks += 1;
          yield new Uint8Array(1024).fill(0x61);
        }
      },
    };
    const result = await manifestCheck(uploadingHarness({ upload: () => endless }));
    expect(result).toEqual({ status: "passed", detail: "" });
    // Five tables, 8 KiB of each.
    expect(chunks).toBe(5 * 8);
  });
});

// ── Each broken version fails where it should ──────────────────────────────────────────

interface BrokenCase {
  readonly what: string;
  readonly expected: CheckId;
  readonly harness: () => ConformanceHarness;
}

const BROKEN: readonly BrokenCase[] = [
  {
    what: "le falta el ejemplo guardado de la versión 1",
    expected: "settings_versions",
    harness: () => harnessWith(createMemorySqlConnector),
  },
  {
    what: "la prueba de conexión desordena los pasos",
    expected: "connection_test",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          test: async (config, context) => {
            const report = await base.test(config, context);
            return report.ok ? { ...report, steps: [...report.steps].reverse() } : report;
          },
        }),
      ),
  },
  {
    what: "dice que no puede escribir a una cuenta que escribe en una tabla que no es la primera",
    expected: "connection_test",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          // Like whoever looks only at the first table: there this account cannot write.
          test: async (config, context) => {
            const report = await base.test(config, context);
            return config.user === "editora-parcial"
              ? { ...report, writeAccess: "not_detected" }
              : report;
          },
        }),
      ),
  },
  {
    what: "no lee con una cuenta que escribe y no lo declara",
    expected: "connection_test",
    harness: () => sqlHarnessWith((base) => refusing(base, ["editora-parcial"])),
  },
  {
    what: "declara que no lee con una cuenta que escribe, y lee con la que escribe en una parte",
    expected: "connection_test",
    harness: () => sqlHarnessWith((base) => requiringReadOnly(refusing(base, ["editora"]))),
  },
  {
    what: "informa una credencial equivocada como fuente caída",
    expected: "wrong_credential",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          test: async (config, context) =>
            reclassReport(await base.test(config, context), "authentication", "unavailable"),
          open: async (config, context) => {
            try {
              return await base.open(config, context);
            } catch (error) {
              throw reclass(error, "authentication", "unavailable");
            }
          },
        }),
      ),
  },
  {
    what: "informa un servidor caído como credencial equivocada",
    expected: "unreachable",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          test: async (config, context) =>
            reclassReport(await base.test(config, context), "unavailable", "authentication"),
          open: async (config, context) => {
            try {
              return await base.open(config, context);
            } catch (error) {
              throw reclass(error, "unavailable", "authentication");
            }
          },
        }),
      ),
  },
  {
    what: "su prueba de conexión informa la falta de permiso como error de sintaxis",
    expected: "no_read_permission",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          test: async (config, context) =>
            reclassReport(await base.test(config, context), "permission", "syntax"),
        }),
      ),
  },
  {
    what: "su sesión trae un método de una capacidad que no declara",
    expected: "session_methods",
    harness: () =>
      harnessWith((sources) =>
        withSession(createMemoryRowsConnector(sources), (session) => ({
          ...session,
          close: () => session.close(),
          estimate: async () => ({ rows: 1 }),
        })),
      ),
  },
  {
    what: "su catálogo cambia el tipo de una columna",
    expected: "catalog",
    harness: () =>
      sqlHarnessWith((base) =>
        withSession(base, (session) => ({
          ...session,
          close: () => session.close(),
          introspect: async (request, call) => {
            if (!session.introspect) throw new Error("no introspect");
            const catalog = await session.introspect.call(session, request, call);
            return {
              ...catalog,
              resources: catalog.resources.map((resource) => ({
                ...resource,
                ...(resource.columns
                  ? {
                      columns: resource.columns.map((column) =>
                        column.name === "flotante"
                          ? { ...column, type: "decimal" as const }
                          : column,
                      ),
                    }
                  : {}),
              })),
            };
          },
        })),
      ),
  },
  {
    what: "entrega un entero grande sin convertir",
    expected: "types",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) =>
          mapRows(await original(request, signal), (value) =>
            typeof value === "string" && /^\d{16,}$/.test(value) ? BigInt(value) : value,
          ),
        ),
      ),
  },
  {
    what: "entrega un lote vacío antes del primero",
    expected: "batches",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) => {
          const cursor = await original(request, signal);
          let first = true;
          return {
            columns: cursor.columns,
            next: async () => {
              if (first) {
                first = false;
                return [];
              }
              return cursor.next();
            },
            stats: () => cursor.stats(),
            close: () => cursor.close(),
          };
        }),
      ),
  },
  {
    what: "deja de entregar una fila antes del límite",
    expected: "row_limit",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, (original, request, signal) =>
          original(
            { ...request, limits: { ...request.limits, maxRows: request.limits.maxRows - 1 } },
            signal,
          ),
        ),
      ),
  },
  {
    what: "no declara el nombre de sus tipos, y su fuente recibe los valores como texto",
    expected: "parameter_types",
    harness: () =>
      sqlHarnessWith((base) => {
        const { parameterTypes: _types, ...dialect } = MEMORY_SQL_MANIFEST.dialect;
        return changed(base, { manifest: { ...MEMORY_SQL_MANIFEST, dialect } });
      }),
  },
  {
    what: "declara el nombre de sus tipos menos el de los decimales",
    expected: "parameter_types",
    harness: () =>
      sqlHarnessWith((base) => {
        const { decimal: _decimal, ...parameterTypes } = MEMORY_SQL_MANIFEST.dialect.parameterTypes;
        return changed(base, {
          manifest: {
            ...MEMORY_SQL_MANIFEST,
            dialect: { ...MEMORY_SQL_MANIFEST.dialect, parameterTypes },
          },
        });
      }),
  },
  {
    what: "escapa los valores solo repitiendo la comilla, en una fuente que lee barras invertidas",
    expected: "malicious_values",
    harness: () =>
      harnessWith((sources) =>
        changed(createMemoryInlineConnector(sources), {
          literal: (param: QueryParam) =>
            param.type === "text" && typeof param.value === "string"
              ? `'${param.value.replaceAll("'", "''")}'`
              : (createMemoryInlineConnector(sources).literal?.(param) ?? "null"),
        }),
      ),
  },
  {
    what: "declara que repite la comilla en los textos, y su fuente lee barras invertidas",
    expected: "string_escape",
    harness: () =>
      harnessWith((sources) =>
        changed(createMemoryInlineConnector(sources), {
          manifest: {
            ...MEMORY_INLINE_MANIFEST,
            dialect: { ...MEMORY_INLINE_MANIFEST.dialect, stringEscape: "doubled" },
          },
        }),
      ),
  },
  {
    what: "declara que escapa los textos con barra invertida, y su fuente repite la comilla",
    expected: "string_escape",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          manifest: {
            ...MEMORY_SQL_MANIFEST,
            dialect: { ...MEMORY_SQL_MANIFEST.dialect, stringEscape: "backslash" },
          },
        }),
      ),
  },
  {
    what: "declara un escape de nombres que no es el de su fuente",
    expected: "identifier_names",
    harness: () =>
      harnessWith((sources) =>
        changed(createMemoryInlineConnector(sources), {
          manifest: {
            ...MEMORY_INLINE_MANIFEST,
            dialect: { ...MEMORY_INLINE_MANIFEST.dialect, identifierEscape: "doubled" },
          },
        }),
      ),
  },
  {
    what: "declara que escapa los nombres con barra invertida, y su fuente repite la comilla",
    expected: "identifier_names",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          manifest: {
            ...MEMORY_SQL_MANIFEST,
            dialect: { ...MEMORY_SQL_MANIFEST.dialect, identifierEscape: "backslash" },
          },
        }),
      ),
  },
  {
    what: "su `literal` escribe tal cual un entero que no son dígitos",
    expected: "malicious_values",
    harness: () =>
      harnessWith((sources) =>
        changed(createMemoryInlineConnector(sources), {
          literal: (param: QueryParam) =>
            param.type === "integer" ? String(param.value) : memoryInlineLiteral(param),
        }),
      ),
  },
  {
    what: "declara que hace falta punto y coma, y su fuente corre dos sentencias sin él",
    expected: "single_statement",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, (original, request, signal) => {
          // Like a source where a space is enough: it runs the first statement and goes on.
          const first = /^(SELECT \* FROM \S+)\s+SELECT \* FROM \S+$/.exec(request.sql)?.[1];
          return original(first === undefined ? request : { ...request, sql: first }, signal);
        }),
      ),
  },
  {
    what: "lanza una tabla que no existe como un error cualquiera",
    expected: "error_classes",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) => {
          try {
            return await original(request, signal);
          } catch (error) {
            // Only that fails: a badly written query still comes out with its class.
            const missing =
              error instanceof SourceError && error.sourceMessage?.startsWith("relation ");
            if (missing) throw new Error("the source failed");
            throw error;
          }
        }),
      ),
  },
  {
    what: "su mensaje fijo repite la consulta que recibió",
    expected: "error_messages",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) => {
          try {
            return await original(request, signal);
          } catch (error) {
            throw reworded(error, (fixed) => `${fixed}: ${request.sql}`);
          }
        }),
      ),
  },
  {
    what: "su mensaje fijo repite la consulta en mayúsculas",
    expected: "error_messages",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) => {
          try {
            return await original(request, signal);
          } catch (error) {
            throw reworded(error, (fixed) => `${fixed}: ${request.sql.toUpperCase()}`);
          }
        }),
      ),
  },
  {
    what: "su mensaje fijo nombra la columna que no existe",
    expected: "error_messages",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) => {
          try {
            return await original(request, signal);
          } catch (error) {
            throw reworded(error, (fixed, fromSource) =>
              fromSource.startsWith("column ") ? `Unknown ${fromSource}` : fixed,
            );
          }
        }),
      ),
  },
  {
    what: "su mensaje fijo repite la consulta solo al estimar",
    expected: "error_messages",
    harness: () =>
      sqlHarnessWith((base) =>
        withSession(base, (session) => ({
          ...session,
          close: () => session.close(),
          estimate: async (request, call) => {
            if (!session.estimate) throw new Error("no estimate");
            try {
              return await session.estimate.call(session, request, call);
            } catch (error) {
              throw reworded(error, (fixed) => `${fixed}: ${request.sql}`);
            }
          },
        })),
      ),
  },
  {
    what: "su mensaje fijo repite la consulta solo al lanzar un trabajo",
    expected: "error_messages",
    harness: () =>
      sqlHarnessWith((base) =>
        withSession(base, (session) => ({
          ...session,
          close: () => session.close(),
          start: async (request, call) => {
            if (!session.start) throw new Error("no start");
            try {
              return await session.start.call(session, request, call);
            } catch (error) {
              throw reworded(error, (fixed) => `${fixed}: ${request.sql}`);
            }
          },
        })),
      ),
  },
  {
    what: "sin catálogo, su mensaje fijo repite lo que se le pidió leer",
    expected: "error_messages",
    harness: () =>
      byOptionHarness({
        change: (base) =>
          withSession(base, (session) => ({
            ...session,
            close: () => session.close(),
            read: async (request, call) => {
              if (!session.read) throw new Error("no read");
              try {
                return await session.read.call(session, request, call);
              } catch (error) {
                throw reworded(error, (fixed) => `${fixed}: ${String(request.options.table)}`);
              }
            },
          })),
      }),
  },
  {
    what: "sin catálogo, informa lo que no existe como fuente caída",
    expected: "error_classes",
    harness: () =>
      byOptionHarness({
        change: (base) =>
          withSession(base, (session) => ({
            ...session,
            close: () => session.close(),
            read: async (request, call) => {
              if (!session.read) throw new Error("no read");
              try {
                return await session.read.call(session, request, call);
              } catch (error) {
                throw reclass(error, "configuration", "unavailable");
              }
            },
          })),
      }),
  },
  {
    what: "no corta al cancelar",
    expected: "abort",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, (original, request) => original(request, new AbortController().signal)),
      ),
  },
  {
    what: "no mira una señal que ya llega cancelada",
    expected: "abort",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, (original, request, signal) =>
          original(request, signal.aborted ? new AbortController().signal : signal),
        ),
      ),
  },
  {
    what: "su estimación no dice nada",
    expected: "estimate",
    harness: () =>
      sqlHarnessWith((base) =>
        withSession(base, (session) => ({
          ...session,
          close: () => session.close(),
          estimate: async () => ({}),
        })),
      ),
  },
  {
    what: "su comprobante solo sirve en la sesión que lanzó el trabajo",
    expected: "async_jobs",
    harness: () =>
      sqlHarnessWith((base) => {
        let sessions = 0;
        return withSession(base, (session) => {
          sessions += 1;
          const mine = sessions;
          const own = (ticket: unknown) => {
            if (
              ticket === null ||
              typeof ticket !== "object" ||
              Reflect.get(ticket, "session") !== mine
            ) {
              throw new SourceError("unavailable", "The source no longer has that job");
            }
            return Reflect.get(ticket, "job");
          };
          const { start, check, collect, stop } = session;
          if (!start || !check || !collect || !stop) throw new Error("no jobs");
          return {
            ...session,
            close: () => session.close(),
            start: async (request, call) => ({
              job: (await start.call(session, request, call)) as never,
              session: mine,
            }),
            check: async (ticket, call) => check.call(session, own(ticket) as never, call),
            collect: async (ticket, request, call) =>
              collect.call(session, own(ticket) as never, request, call),
            stop: async (ticket, call) => stop.call(session, own(ticket) as never, call),
          };
        });
      }),
  },
  {
    what: "su sesión de solo lectura deja escribir",
    expected: "read_only_session",
    harness: () =>
      sqlHarnessWith((base) =>
        withExecute(base, async (original, request, signal) =>
          /^\s*delete/i.test(request.sql) ? cursorFromBatches([], []) : original(request, signal),
        ),
      ),
  },
  {
    what: "escribe la contraseña en el registro",
    expected: "secrets",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, {
          open: async (config, context) => {
            context.log.debug("connecting", {
              target: `${String(config.user)}:${String(config.password)}@${String(config.host)}`,
            });
            return base.open(config, context);
          },
        }),
      ),
  },
  {
    what: "entrega la contraseña dentro de una fila",
    expected: "secrets",
    harness: () =>
      sqlHarnessWith((base) =>
        withSession(base, (session, config) => ({
          ...session,
          close: () => session.close(),
          execute: async (request, call) => {
            if (!session.execute) throw new Error("no execute");
            return mapRows(await session.execute.call(session, request, call), (value) =>
              value === "fila 7" ? String(config.password) : value,
            );
          },
        })),
      ),
  },
  {
    what: "escribe la contraseña en el registro, dentro de una dirección",
    expected: "secrets",
    harness: () =>
      harnessWith(
        (sources) => {
          const base: AnyConnector = createMemorySqlConnector(sources);
          return changed(base, {
            open: async (config, context) => {
              const password = encodeURIComponent(String(config.password));
              context.log.debug("connecting", { target: `db://lectora:${password}@servidor` });
              return base.open(config, context);
            },
          });
        },
        { storedExamples: { 1: MEMORY_SQL_STORED_V1 }, password: "clave de prueba/7f3a" },
      ),
  },
  {
    what: "usa la red sin declararlo",
    expected: "requirements",
    harness: () =>
      sqlHarnessWith((base) =>
        changed(base, { manifest: { ...MEMORY_SQL_MANIFEST, requirements: [] } }),
      ),
  },
];

describe("cada versión rota a propósito falla en el punto esperado, y solo ahí", () => {
  it("hay una versión rota por cada comprobación que se puede romper", () => {
    const covered = new Set(BROKEN.map((broken) => broken.expected));
    const notCovered = CONFORMANCE_CHECKS.map((c) => c.id).filter((id) => !covered.has(id));
    // `manifest`: an invalid connector does not even get registered (separate test, below), and what
    // the test source uploads has its broken versions in "lo que sube la fuente de prueba calza con
    // lo declarado", with only that check. `read_options`: the contract validates the options before
    // calling the connector, so no connector can break it. `connector.test.ts` tests it, which fails
    // without that validation, and here "las opciones de una lectura". `limits`: the same with the
    // limits. `connector.test.ts` tests it and here "los límites de cada llamado", which also runs
    // the check on an unchecked session. `formulas`: it asks for a source that really calculates.
    // Its broken versions, one per operation, go in `connector-postgres`,
    // `postgres.formulas.test.ts`.
    expect(notCovered).toEqual(["manifest", "limits", "read_options", "parameters", "formulas"]);
  });

  for (const broken of BROKEN) {
    it(`${broken.what}: falla en ${broken.expected}`, { timeout: SLOW }, async () => {
      const report = await runConformance(broken.harness());
      expect(failedChecks(report), formatReport(report)).toEqual([broken.expected]);
      expect(report.ok).toBe(false);
    });
  }

  it("un parámetro que llega con otro valor falla en parameters", { timeout: SLOW }, async () => {
    // A source that trims the fractions of a second: the value does not arrive exact.
    const harness = sqlHarnessWith((base) =>
      withExecute(base, (original, request, signal) =>
        original(
          {
            ...request,
            params: request.params.map((param) =>
              param.type === "time" && typeof param.value === "string"
                ? { ...param, value: param.value.replace(/\.\d+$/, "") }
                : param,
            ),
          },
          signal,
        ),
      ),
    );
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual(["parameters"]);
  });

  it("un ejemplo guardado sin las opciones de recurso que una conversión cambia no pasa", async () => {
    // A version 2 of `memory-rows`: in 1, `firstRows` was saved as `rows`.
    const run = (resource?: Record<string, unknown>) =>
      runConformance(
        harnessWith(
          (sources) => {
            const base: AnyConnector = createMemoryRowsConnector(sources);
            return changed(base, {
              manifest: { ...MEMORY_ROWS_MANIFEST, settingsVersion: 2 },
              upgrades: { 1: { resource: ({ rows, ...rest }) => ({ ...rest, firstRows: rows }) } },
            });
          },
          {
            storedExamples: {
              1: {
                config: {
                  host: SAMPLE_HOST,
                  port: SAMPLE_PORT,
                  user: "lectora",
                  password: SAMPLE_PASSWORD,
                },
                ...(resource ? { resource } : {}),
              },
            },
          },
        ),
        { only: ["settings_versions"] },
      );
    const missing = await run();
    expect(failedChecks(missing)).toEqual(["settings_versions"]);
    expect(missing.checks[1]?.detail).toContain("has no resource options");
    expect(failedChecks(await run({ rows: "muchas" }))).toEqual(["settings_versions"]);
    expect(failedChecks(await run({ rows: 10 }))).toEqual([]);
  });

  it("un conector que no pasa la revisión falla en manifest y no corre lo demás", async () => {
    const harness = sqlHarnessWith((base) =>
      changed(base, { manifest: { ...MEMORY_SQL_MANIFEST, settingsVersion: 0 } }),
    );
    const report = await runConformance(harness);
    expect(failedChecks(report)).toEqual(["manifest"]);
    expect(report.connector).toBeNull();
    expect(report.checks.filter((c) => c.status === "skipped")).toHaveLength(
      CONFORMANCE_CHECKS.length - 1,
    );
  });

  it("una fuente de prueba que no arranca se informa sin correr nada", async () => {
    const harness = {
      ...memorySqlHarness(),
      start: async () => {
        throw new Error("the container did not start");
      },
    };
    const report = await runConformance(harness);
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.detail).toContain("did not start");
  });

  it("una comprobación que se cuelga falla por tiempo y no detiene a las demás", {
    timeout: SLOW,
  }, async () => {
    const harness = {
      ...sqlHarnessWith((base) =>
        changed(base, { test: () => new Promise<TestReport>(() => undefined) }),
      ),
      checkTimeoutMs: 300,
    };
    const report = await runConformance(harness, {
      only: ["connection_test", "session_methods"],
    });
    expect(statusOf(report, "connection_test")).toBe("failed");
    expect(report.checks.find((c) => c.id === "connection_test")?.detail).toContain("300 ms");
    expect(statusOf(report, "session_methods")).toBe("passed");
  });
});

describe("las consultas que arma la suite", () => {
  it("citan cada nombre con el escape del dialecto", () => {
    const { dialect } = MEMORY_INLINE_MANIFEST;
    expect(quoteIdentifier(dialect, "a`b\\c")).toBe("`a\\`b\\\\c`");
  });
});

describe("the addresses of the connection (manifest)", () => {
  const extra = (field: Partial<TextField>, value: string): ConformanceHarness => {
    const base = memorySqlHarness();
    const { manifest } = base.connector;
    const url = {
      key: "url",
      kind: "text",
      label: { en: "Address", es: "Dirección" },
      required: false,
      ...field,
    } as const;
    return {
      ...base,
      connector: changed(base.connector, {
        manifest: { ...manifest, config: { fields: [...manifest.config.fields, url] } },
      }),
      start: async (fixture) => {
        const source = await base.start(fixture);
        return { ...source, config: { ...source.config, url: value } };
      },
    };
  };

  it("pass when each one declares its form and the test data has it", async () => {
    const result = await manifestCheck(
      extra({ format: "web_address" }, "https://api.example.test"),
    );
    expect(result).toEqual({ status: "passed", detail: "" });
  });

  it("fail when the test data does not have the declared form", async () => {
    const result = await manifestCheck(extra({ format: "server" }, "https://api.example.test"));
    expect(result.status).toBe("failed");
    expect(result.detail).toContain('without the form its field declares: "url"');
    expect(result.detail).not.toContain("api.example.test");
  });

  it("fail when a field that receives a web address does not say so", async () => {
    const result = await manifestCheck(extra({}, "https://api.example.test"));
    expect(result.status).toBe("failed");
    expect(result.detail).toContain('"url" receives a web address and does not declare its format');
  });
});
