/**
 * The warehouse connector: the reference of the family with cost per read. It declares its
 * manifest, tests the connection step by step and opens sessions. Everything else (the form, what
 * is stored encrypted, the limits) comes from the manifest or the engine.
 */
import {
  type ConnectorContext,
  defineConnector,
  failedStep,
  SourceError,
  type TestReport,
  type TestStepResult,
  testReport,
  type WriteAccess,
} from "@mixto/connectors";
import { parseCredentials, type ServiceAccountKey } from "@mixto/source-kit/service-account";
import {
  type Api,
  asRecord,
  type BigQuerySettings,
  createApi,
  createScrubber,
  createTokens,
  settingsOf,
  type Tokens,
  targetOf,
} from "./api";
import { answeredBySource } from "./errors";
import { BIGQUERY_MANIFEST } from "./manifest";
import { createBigQuerySession } from "./session";

/** Everything that is set up on opening: the API ready to request and the access token. */
interface Connection {
  readonly api: Api;
  readonly tokens: Tokens;
}

function projectOf(settings: BigQuerySettings, key: ServiceAccountKey): string {
  const project = settings.projectId ?? key.projectId;
  if (project === undefined) {
    throw new SourceError("configuration", "The connection has no project");
  }
  return project;
}

function connect(settings: BigQuerySettings, context: ConnectorContext): Connection {
  const key = parseCredentials(settings.credentials);
  const projectId = projectOf(settings, key);
  const scrubber = createScrubber([settings.credentials, key.privateKeyText]);
  const tokens = createTokens({
    network: context.network,
    key,
    tokenUrl: settings.tokenUrl,
    scrubber,
  });
  const api = createApi({
    network: context.network,
    apiUrl: settings.apiUrl,
    projectId,
    location: settings.location,
    tokens,
    scrubber,
  });
  return { api, tokens };
}

/** The permissions that, if held on a table, say that the credential can write. */
const WRITE_PERMISSIONS = ["bigquery.tables.updateData", "bigquery.tables.delete"];

/**
 * How many tables are looked at, at most, to say that the credential cannot write. With more tables
 * than these the check is left halfway, and that is said: `unknown`, not `not_detected`.
 */
export const WRITE_CHECK_MAX_TABLES = 500;
/**
 * How long, at most, the permission check lasts. Listing and asking table by table are many
 * requests in a row, and how many is decided by the project (also one with thousands of nearly
 * empty datasets). When this time is up the check is left halfway, and that is said: `unknown`.
 * Without this cap, what cut was the deadline of the whole connection test, and a connection that
 * connects and reads came out as a failed test.
 */
export const WRITE_CHECK_MAX_MS = 10_000;
/** How many tables are asked about at once. */
const WRITE_CHECK_PARALLEL = 8;
/** How many datasets or tables are requested per page when listing. */
const WRITE_CHECK_PAGE = 200;

const enc = encodeURIComponent;

type TableName = readonly [dataset: string, table: string];

/** A list of the API, page by page, until it runs out. */
async function* listed(
  api: Api,
  path: string,
  listKey: string,
  signal: AbortSignal,
): AsyncGenerator<Readonly<Record<string, unknown>>> {
  let pageToken: string | undefined;
  do {
    const body = await api.call({
      method: "GET",
      path,
      query: { maxResults: String(WRITE_CHECK_PAGE), pageToken },
      kind: "catalog",
      signal,
    });
    const items = body[listKey];
    for (const item of Array.isArray(items) ? (items as unknown[]) : []) {
      const record = asRecord(item);
      if (record !== undefined) yield record;
    }
    const token = body.nextPageToken;
    pageToken = typeof token === "string" && token !== "" ? token : undefined;
  } while (pageToken !== undefined);
}

/**
 * The project's tables, of all its datasets, up to `max`. `complete` says whether they are all: if
 * there were more than the cap, tables were left unlooked at.
 */
async function tablesOf(
  api: Api,
  signal: AbortSignal,
  max: number,
): Promise<{ tables: TableName[]; complete: boolean }> {
  const tables: TableName[] = [];
  const project = enc(api.projectId);
  for await (const dataset of listed(api, `projects/${project}/datasets`, "datasets", signal)) {
    const datasetId = asRecord(dataset.datasetReference)?.datasetId;
    if (typeof datasetId !== "string") continue;
    const path = `projects/${project}/datasets/${enc(datasetId)}/tables`;
    for await (const table of listed(api, path, "tables", signal)) {
      const tableId = asRecord(table.tableReference)?.tableId;
      if (typeof tableId !== "string") continue;
      if (tables.length >= max) return { tables, complete: false };
      tables.push([datasetId, tableId]);
    }
  }
  return { tables, complete: true };
}

/** What was learned of a table: it can write, it cannot, or the source did not let it be asked. */
type TableAnswer = "writes" | "reads" | "unanswered";

async function askTable(api: Api, table: TableName, signal: AbortSignal): Promise<TableAnswer> {
  const [datasetId, tableId] = table;
  try {
    const answer = await api.call({
      method: "POST",
      path: `projects/${enc(api.projectId)}/datasets/${enc(datasetId)}/tables/${enc(tableId)}:testIamPermissions`,
      body: { permissions: WRITE_PERMISSIONS },
      kind: "catalog",
      signal,
    });
    const granted = Array.isArray(answer.permissions) ? answer.permissions : [];
    return granted.length > 0 ? "writes" : "reads";
  } catch (error) {
    // A cancelled test is not a table without an answer: it comes out with the reason of whoever
    // cancelled.
    if (signal.aborted || !(error instanceof SourceError)) throw error;
    return "unanswered";
  }
}

/**
 * Can it write? The product only reads and the credential is the only real guarantee of that: the
 * test finds it out so that the screen warns about it. The source is asked what permissions the
 * account has on each table of the project.
 *
 * - With a single table on which it can write, `detected`, and no more is asked.
 * - `not_detected` only if all were asked about and on none can it: it is a complete check (ADR
 *   0066). Looking at a single table is not: an account that writes to another would come out as
 *   one that cannot write.
 * - `unknown` if the check was left halfway: there are more tables than the cap, the source did not
 *   let one be asked about, there is no table to ask about, or its time (`maxMs`) ran out before
 *   finishing.
 *
 * If whoever asked for the test cuts it (`signal`), it is not left halfway: it comes out with their
 * reason.
 */
async function writeAccessOf(api: Api, signal: AbortSignal, maxMs: number): Promise<WriteAccess> {
  const budget = AbortSignal.timeout(maxMs);
  // The requests are cut by whatever happens first: whoever asked for the test, or the check's
  // time.
  const within = AbortSignal.any([signal, budget]);
  try {
    const { tables, complete } = await tablesOf(api, within, WRITE_CHECK_MAX_TABLES);
    let unanswered = false;
    for (let start = 0; start < tables.length; start += WRITE_CHECK_PARALLEL) {
      const batch = tables.slice(start, start + WRITE_CHECK_PARALLEL);
      const answers = await Promise.all(batch.map((table) => askTable(api, table, within)));
      if (answers.includes("writes")) return "detected";
      if (answers.includes("unanswered")) unanswered = true;
    }
    if (tables.length === 0 || unanswered || !complete) return "unknown";
    return "not_detected";
  } catch (error) {
    // The check's time ran out, not that of whoever asked for the test: it was left halfway.
    if (budget.aborted && !signal.aborted) return "unknown";
    throw error;
  }
}

async function testBigQuery(
  settings: BigQuerySettings,
  context: ConnectorContext,
  writeCheckMaxMs: number,
): Promise<TestReport> {
  const steps: TestStepResult[] = [];
  let connection: Connection;
  try {
    connection = connect(settings, context);
  } catch (error) {
    // A credential that cannot be read is badly presented: it does not even get to resolving.
    steps.push(failedStep("authenticate", error));
    return testReport(steps);
  }
  const { api, tokens } = connection;

  try {
    for (const url of new Set([settings.apiUrl.href, settings.tokenUrl.href])) {
      context.signal.throwIfAborted();
      await context.network.endpoint(targetOf(new URL(url)));
    }
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    if (context.signal.aborted) throw error;
    steps.push(failedStep("resolve", error));
    return testReport(steps);
  }

  try {
    await tokens.get(context.signal);
  } catch (error) {
    // Cancelled is not a step that failed: it comes out with the reason of whoever cancelled.
    if (context.signal.aborted) throw error;
    // If the source answered and it was the one that rejected the credential, it got that far.
    const answered = answeredBySource(error);
    if (answered) steps.push({ step: "connect", status: "passed" });
    steps.push(failedStep(answered ? "authenticate" : "connect", error));
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  try {
    // Being able to read is being able to list the datasets and to launch a query (a dry run, at no
    // cost).
    await api.call({
      method: "GET",
      path: `projects/${encodeURIComponent(api.projectId)}/datasets`,
      query: { maxResults: "1" },
      kind: "catalog",
      signal: context.signal,
    });
    await api.call({
      method: "POST",
      path: `projects/${encodeURIComponent(api.projectId)}/jobs`,
      body: { configuration: { dryRun: true, query: { query: "SELECT 1", useLegacySql: false } } },
      kind: "query",
      signal: context.signal,
    });
    steps.push({ step: "read", status: "passed" });
  } catch (error) {
    if (context.signal.aborted) throw error;
    steps.push(failedStep("read", error));
    return testReport(steps);
  }

  try {
    const writeAccess = await writeAccessOf(api, context.signal, writeCheckMaxMs);
    steps.push({ step: "write_check", status: "passed" });
    return testReport(steps, { writeAccess });
  } catch (error) {
    if (context.signal.aborted) throw error;
    // Not being able to find out is not a failure: the interface shows that it is not known.
    steps.push({ step: "write_check", status: "skipped" });
    return testReport(steps);
  }
}

export interface BigQueryConnectorOptions {
  /** How long, at most, the permission check of the test lasts. Without it, `WRITE_CHECK_MAX_MS`. */
  readonly writeCheckMaxMs?: number;
}

export function createBigQueryConnector(options: BigQueryConnectorOptions = {}) {
  const writeCheckMaxMs = options.writeCheckMaxMs ?? WRITE_CHECK_MAX_MS;
  return defineConnector({
    manifest: BIGQUERY_MANIFEST,
    // First version of what is stored: there is nothing to convert yet.
    upgrades: {},

    test(config, context) {
      let settings: BigQuerySettings;
      try {
        settings = settingsOf(config);
      } catch (error) {
        // A badly written address is reported as a failed step, not as a connector failure.
        return Promise.resolve(testReport([failedStep("resolve", error)]));
      }
      return testBigQuery(settings, context, writeCheckMaxMs);
    },

    async open(config, context) {
      const { api, tokens } = connect(settingsOf(config), context);
      // The token is requested on opening: a bad credential or a server with no one there fail
      // here, not on the first query.
      await tokens.get(context.signal);
      return createBigQuerySession(api, context.log);
    },
  });
}
