/**
 * La receta de la guía para pasar la plantilla a la familia `sql` (sección 5 de
 * `docs/connectors/guide.md`), hecha aquí paso a paso y medida con la suite. Antes era una
 * medición a mano; ahora, si la suite cambia y la receta deja de alcanzar, esta prueba falla.
 * Esta carpeta (`verificacion/`) no se copia a un conector nuevo.
 *
 * Dos variantes: con la credencial y la red de la plantilla, y como una fuente local, sin red ni
 * credencial. La fuente de mentira no escribe su propio lector de consultas: usa
 * `planMemoryQuery`, de `@mixto/connectors/testing`, que entiende justo las consultas de la suite.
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

// ── Cambio 1: el manifiesto. Familia `sql`, sin `resource`, con su dialecto ───────────────

/** El dialecto de una fuente que recibe los valores como texto, como el de la fuente en memoria. */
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

/** La misma, como fuente local: un archivo del servidor, sin red ni credencial. */
const LOCAL_MANIFEST: ConnectorManifest = {
  ...SQL_MANIFEST,
  id: "plantilla-sql-local",
  config: {
    fields: [{ key: "file", kind: "text", label: { en: "File", es: "Archivo" }, required: true }],
  },
  requirements: ["local_files"],
};

// ── Cambios 2 y 4: la costura (`scan` pasa a `execute`) y la fuente de mentira ───────────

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
      // Una consulta mal escrita, o una tabla o columna que no existe, sale como `syntax`.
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

// ── Cambio 3: el conector. En la sesión, `read` pasa a `execute` ─────────────────────────

const HOST = "datos.ejemplo.test";
const ADDRESS = "10.20.30.40";
const PORT = 7000;
const FILE = "datos-inventados.db";

function sqlConnector(manifest: ConnectorManifest, sources: readonly Source[]): AnyConnector {
  const local = !manifest.requirements.includes("outbound_network");
  /** Llega a la fuente. Una local no tiene servidor que encontrar: no pide la red. */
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
        // El paso que falló es el primero que no llegó a pasar.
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
        // Ya no hay `firstRows`: los límites los trae la petición.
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

// ── Cambio 5: el arnés. Sin `read`, y con una consulta lenta ─────────────────────────────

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
        // Sin credencial no hay una equivocada, ni una cuenta sin permiso; sin red no hay un
        // servidor al que no se llegue. La suite lo salta, diciéndolo.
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

// ── Lo que mide ──────────────────────────────────────────────────────────────────────────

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
    // El mínimo que exige `conformance.test.ts` sale del manifiesto: no hubo que tocarlo.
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
    // No pidió la red ni una vez: por eso pasa `requirements` sin declarar `outbound_network`.
    expect(idsOf(report, "passed")).toContain("requirements");
  }, 120_000);

  it("sin el nombre de sus tipos en el dialecto, la suite lo dice", async () => {
    const { parameterTypes: _types, ...untyped } = DIALECT;
    const harness = sqlHarness({ ...SQL_MANIFEST, dialect: untyped });
    const report = await runConformance(harness, { only: ["parameters", "parameter_types"] });
    expect(failedChecks(report), formatReport(report)).toEqual(["parameter_types"]);
  }, 120_000);
});
