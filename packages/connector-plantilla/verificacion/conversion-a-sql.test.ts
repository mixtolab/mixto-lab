/**
 * The guide's recipe to move the template to the `sql` family (section 5 of
 * `docs/connectors/guide.md`), done here step by step and measured with the suite. Before it was a
 * manual measurement; now, if the suite changes and the recipe stops being enough, this test fails.
 * This folder (`verificacion/`) is not copied into a new connector.
 *
 * Two variants: with the template's credential and network, and as a local source, without network
 * or credential. The fake source does not write its own query reader: it uses `planMemoryQuery`,
 * from `@mixto/connectors/testing`, which understands just the suite's queries.
 */
import {
  type AnyConnector,
  type CallOptions,
  type ConnectorManifest,
  createRowEncoder,
  cursorFromBatches,
  type ExecuteRequest,
  failedStep,
  qualifiedName,
  type Row,
  SourceError,
  type SqlDialect,
  type TestStepResult,
  testReport,
} from "@mixto/connectors";
import {
  type ConformanceFixture,
  type ConformanceHarness,
  type ConformanceSource,
  type FixtureTableKey,
  failedChecks,
  formatReport,
  runConformance,
} from "@mixto/connectors/conformance";
import { createTestContext, type MemoryTable, planMemoryQuery } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import { PLANTILLA_CONNECTION_FIELDS, PLANTILLA_MANIFEST } from "../src/manifest";
import { missingChecks } from "../src/testing/required-checks";

// ── Change 1: the manifest. `sql` family, without `resource`, with its dialect ────────────

/** The dialect of a source that receives values as text, like that of the in-memory source. */
const DIALECT: SqlDialect = {
  name: "mi-sql",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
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
  rowLimit: "limit",
};

const { resource: _resource, ...withoutResource } = PLANTILLA_MANIFEST;

const SQL_MANIFEST: ConnectorManifest = {
  ...withoutResource,
  id: "plantilla-sql",
  family: "sql",
  dialect: DIALECT,
};

/** The same one, as a local source: a file on the server, without network or credential. */
const LOCAL_MANIFEST: ConnectorManifest = {
  ...SQL_MANIFEST,
  id: "plantilla-sql-local",
  config: {
    fields: [{ key: "file", kind: "text", label: { en: "File", es: "Archivo" }, required: true }],
  },
  requirements: ["local_files"],
};

// ── Changes 2 and 4: the seam (`scan` becomes `execute`) and the fake source ──────────────

interface Account {
  readonly user: string;
  readonly password: string;
  readonly canRead: boolean;
  readonly canWrite: boolean;
  readonly writableTables?: readonly (readonly string[])[];
}

interface Source {
  readonly accounts: readonly Account[];
  readonly tables: readonly (MemoryTable & { readonly rowDelayMs?: number })[];
  running: number;
}

interface Link {
  checkRead(): void;
  detectWrite(): "detected" | "not_detected";
  execute(
    request: ExecuteRequest,
    call: CallOptions,
  ): { table: MemoryTable; rows: AsyncIterable<Row> };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function linkOf(source: Source, account: Account | undefined): Link {
  return {
    checkRead() {
      if (account && !account.canRead) {
        throw new SourceError("permission", "The credential is not allowed to read");
      }
    },
    detectWrite() {
      const writes = account?.canWrite === true || (account?.writableTables?.length ?? 0) > 0;
      return writes ? "detected" : "not_detected";
    },
    execute(request, call) {
      // A badly written query, or a table or column that does not exist, comes out as `syntax`.
      const { table, rows: raws } = planMemoryQuery(
        (path) => source.tables.find((t) => t.path.join("\u0000") === path.join("\u0000")),
        request,
      );
      const encode = createRowEncoder(table.columns);
      const delay = source.tables.find((t) => t === table)?.rowDelayMs;
      async function* rows(): AsyncGenerator<Row> {
        source.running += 1;
        try {
          for (const raw of raws) {
            if (delay) await pause(delay, call.signal);
            call.signal.throwIfAborted();
            yield encode(raw);
          }
        } finally {
          source.running -= 1;
        }
      }
      return { table, rows: rows() };
    },
  };
}

// ── Change 3: the connector. In the session, `read` becomes `execute` ─────────────────────

const HOST = "datos.ejemplo.test";
const ADDRESS = "10.20.30.40";
const PORT = 7000;
const FILE = "datos-inventados.db";

function sqlConnector(manifest: ConnectorManifest, sources: readonly Source[]): AnyConnector {
  const local = !manifest.requirements.includes("outbound_network");
  /** Reaches the source. A local one has no server to find: it does not ask for the network. */
  const reach = async (
    config: Readonly<Record<string, unknown>>,
    network: { endpoint(target: { host: string; port: number }): Promise<{ host: string }> },
    step: (name: TestStepResult["step"]) => void,
  ): Promise<{ source: Source; account: Account | undefined }> => {
    if (local) {
      const [source] = sources;
      if (config.file !== FILE || !source) {
        throw new SourceError("configuration", "That file does not exist");
      }
      step("connect");
      return { source, account: undefined };
    }
    const endpoint = await network.endpoint({
      host: String(config.host),
      port: Number(config.port),
    });
    step("resolve");
    const [source] = sources;
    if (endpoint.host !== ADDRESS || !source) {
      throw new SourceError("unavailable", "Could not connect to the source");
    }
    step("connect");
    const account = source.accounts.find(
      (a) => a.user === config.user && a.password === config.password,
    );
    if (!account) throw new SourceError("authentication", "The source rejected the credential");
    step("authenticate");
    return { source, account };
  };
  const ORDER: readonly TestStepResult["step"][] = local
    ? ["connect", "read", "write_check"]
    : ["resolve", "connect", "authenticate", "read", "write_check"];

  return {
    manifest,
    upgrades: {},
    async test(config, context) {
      const steps: TestStepResult[] = [];
      const passed = (step: TestStepResult["step"]) => steps.push({ step, status: "passed" });
      try {
        const { source, account } = await reach(config, context.network, passed);
        const link = linkOf(source, account);
        link.checkRead();
        passed("read");
        const writeAccess = link.detectWrite();
        passed("write_check");
        return testReport(steps, { writeAccess });
      } catch (error) {
        // The step that failed is the first that did not get to pass.
        const failed = ORDER.find((step) => !steps.some((done) => done.step === step));
        steps.push(failedStep(failed ?? "read", error));
        return testReport(steps);
      }
    },
    async open(config, context) {
      const { source, account } = await reach(config, context.network, () => {});
      const link = linkOf(source, account);
      return {
        async introspect(request) {
          link.checkRead();
          return {
            resources: source.tables.slice(0, request.maxResources).map((table) => ({
              path: table.path,
              kind: "table" as const,
              columns: table.columns,
            })),
            truncated: source.tables.length > request.maxResources,
          };
        },
        // There is no `firstRows` any more: the request brings the limits.
        async execute(request, call) {
          link.checkRead();
          const { table, rows } = link.execute(request, call);
          const { maxBatchRows, maxRows } = request.limits;
          async function* batches(): AsyncGenerator<readonly Row[]> {
            let batch: Row[] = [];
            let count = 0;
            for await (const row of rows) {
              batch.push(row);
              count += 1;
              if (batch.length >= Math.max(1, maxBatchRows)) {
                yield batch;
                batch = [];
              }
              if (count >= maxRows) break;
            }
            if (batch.length > 0) yield batch;
          }
          return cursorFromBatches(table.columns, batches());
        },
        async close() {},
      };
    },
  };
}

// ── Change 5: the harness. Without `read`, and with a slow query ──────────────────────────

const PASSWORD = "clave-de-prueba-7f3a";
const NAMESPACE = "conformidad";

function sqlHarness(manifest: ConnectorManifest): ConformanceHarness {
  const sources: Source[] = [];
  const local = !manifest.requirements.includes("outbound_network");
  return {
    connector: sqlConnector(manifest, sources),
    abortWithinMs: 1000,
    checkTimeoutMs: 20_000,
    async start(fixture: ConformanceFixture): Promise<ConformanceSource> {
      const slow = [NAMESPACE, "lento"];
      const source: Source = {
        running: 0,
        accounts: [
          { user: "lectora", password: PASSWORD, canRead: true, canWrite: false },
          { user: "editora", password: PASSWORD, canRead: true, canWrite: true },
          { user: "sin-permiso", password: PASSWORD, canRead: false, canWrite: false },
          {
            user: "editora-parcial",
            password: PASSWORD,
            canRead: true,
            canWrite: false,
            writableTables: [slow],
          },
        ],
        tables: [
          ...fixture.tables.map((table) => ({
            path: [NAMESPACE, table.name],
            columns: table.columns,
            rows: table.rows,
          })),
          {
            path: slow,
            columns: [{ name: "id", type: "integer" as const }],
            rows: Array.from({ length: 100 }, (_, index) => [index + 1]),
            rowDelayMs: 50,
          },
        ],
      };
      sources.splice(0, sources.length, source);
      const pathOf = (key: FixtureTableKey) => {
        const table = fixture.tables.find((t) => t.key === key);
        return table ? [NAMESPACE, table.name] : undefined;
      };
      const common = {
        path: pathOf,
        slow: { sql: `SELECT * FROM ${qualifiedName(DIALECT, slow)}` },
        activeWork: async () => source.running,
        async stop() {
          sources.splice(0, sources.length);
        },
      };
      if (local) {
        // Without a credential there is no wrong one, nor an account without permission; without
        // network there is no server one cannot reach. The suite skips it, saying so.
        return { ...common, network: createTestContext().network, config: { file: FILE } };
      }
      const config = { host: HOST, port: PORT, user: "lectora", password: PASSWORD };
      return {
        ...common,
        network: createTestContext({
          hosts: { [HOST]: ADDRESS, "nadie.ejemplo.test": "10.20.30.99" },
        }).network,
        config,
        wrongCredential: { ...config, password: "otra-clave-equivocada-91" },
        unreachable: { ...config, host: "nadie.ejemplo.test" },
        noReadPermission: { ...config, user: "sin-permiso" },
        writer: { ...config, user: "editora" },
        partialWriter: { ...config, user: "editora-parcial" },
      };
    },
  };
}

// ── What it measures ─────────────────────────────────────────────────────────────────────

const idsOf = (report: Awaited<ReturnType<typeof runConformance>>, status: string) =>
  report.checks.filter((check) => check.status === status).map((check) => check.id);

describe("la plantilla convertida a la familia sql", () => {
  it("los campos de la conexión son los de la plantilla", () => {
    expect(SQL_MANIFEST.config.fields).toBe(PLANTILLA_CONNECTION_FIELDS);
  });

  it("con credencial y red pasa 23 comprobaciones y salta 5, las que no declara", async () => {
    const harness = sqlHarness(SQL_MANIFEST);
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(idsOf(report, "skipped")).toEqual([
      "read_options",
      "formulas",
      "estimate",
      "async_jobs",
      "read_only_session",
    ]);
    expect(idsOf(report, "passed")).toHaveLength(23);
    // The minimum `conformance.test.ts` demands comes from the manifest: it did not need touching.
    expect(missingChecks(harness.connector.manifest, report)).toEqual([]);
  }, 120_000);

  it("como fuente local, sin red ni credencial, pasa 19 y salta 9, cada una con su razón", async () => {
    const harness = sqlHarness(LOCAL_MANIFEST);
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(idsOf(report, "skipped")).toEqual([
      "wrong_credential",
      "unreachable",
      "no_read_permission",
      "read_options",
      "formulas",
      "estimate",
      "async_jobs",
      "read_only_session",
      "secrets",
    ]);
    expect(idsOf(report, "passed")).toHaveLength(19);
    expect(missingChecks(harness.connector.manifest, report)).toEqual([]);
    // It did not ask for the network once: that is why it passes `requirements` without declaring
    // `outbound_network`.
    expect(idsOf(report, "passed")).toContain("requirements");
  }, 120_000);

  it("sin el nombre de sus tipos en el dialecto, la suite lo dice", async () => {
    const { parameterTypes: _types, ...untyped } = DIALECT;
    const harness = sqlHarness({ ...SQL_MANIFEST, dialect: untyped });
    const report = await runConformance(harness, { only: ["parameters", "parameter_types"] });
    expect(failedChecks(report), formatReport(report)).toEqual(["parameter_types"]);
  }, 120_000);
});
