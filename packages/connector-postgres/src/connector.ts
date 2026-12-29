/**
 * The Postgres connector: the reference of the SQL-over-server family. It declares its manifest,
 * tests the connection step by step and opens read-only sessions. Everything else (the form, what
 * is stored encrypted, the limits) comes from the manifest or the engine.
 */
import {
  defineConnector,
  failedStep,
  SourceError,
  type TestReport,
  type TestStepResult,
  testReport,
} from "@mixto/connectors";
import {
  connectClient,
  dispose,
  type PostgresSettings,
  resolveEndpoint,
  settingsOf,
  untilAborted,
} from "./connection";
import { answeredByServer, toSourceError } from "./errors";
import { POSTGRES_MANIFEST } from "./manifest";
import { reachesServer, SERVER_ACCESS_SQL, serverAccessError } from "./server-access";
import { openPostgresSession } from "./session";

/**
 * Can it read something? A database without tables does not fail; one with tables of which the
 * credential can read none does: it is a permissions problem, and better to see it in the test than
 * in the first query. Being able to read some columns of a table counts as being able to read it.
 */
const READ_CHECK_SQL = `
select count(*)::int as total,
       count(*) filter (where has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT'))::int as readable
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','p','v','m','f') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'`;

/**
 * Can it write? The product only reads and the credential is the only real guarantee of that: the
 * test finds it out so that the screen warns about it. It counts being a superuser, being able to
 * write everything, being able to write to some table or being able to create objects in some
 * schema.
 */
const WRITE_CHECK_SQL = `
select (
  r.rolsuper
  or coalesce(pg_has_role(current_user, (select oid from pg_roles where rolname = 'pg_write_all_data'), 'member'), false)
  or exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
      and (has_table_privilege(c.oid, 'INSERT') or has_table_privilege(c.oid, 'UPDATE')
        or has_table_privilege(c.oid, 'DELETE') or has_table_privilege(c.oid, 'TRUNCATE')
        -- A grant given column by column does not show in the table privileges.
        or has_any_column_privilege(c.oid, 'INSERT') or has_any_column_privilege(c.oid, 'UPDATE')))
  or exists (
    select 1 from pg_namespace n
    where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and has_schema_privilege(n.oid, 'CREATE'))
)::text, current_setting('server_version')
from pg_roles r where r.rolname = current_user`;

async function testPostgres(
  settings: PostgresSettings,
  context: Parameters<typeof resolveEndpoint>[1],
): Promise<TestReport> {
  const steps: TestStepResult[] = [];

  let endpoint: Awaited<ReturnType<typeof resolveEndpoint>>;
  try {
    endpoint = await resolveEndpoint(settings, context);
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    steps.push(failedStep("resolve", error));
    return testReport(steps);
  }

  let client: Awaited<ReturnType<typeof connectClient>>;
  try {
    client = await connectClient(settings, endpoint, context.signal);
  } catch (error) {
    // A cancelled test is not a step that failed: it comes out with the reason of whoever cancelled
    // it.
    if (context.signal.aborted) throw error;
    // Connecting and presenting the credential is a single step of the library: if the server
    // answered and it was the one that rejected the login (the credential, the database, the
    // permission to enter, a cap of connections), it got that far.
    const failure = toSourceError(error);
    const answered = answeredByServer(failure);
    if (answered) steps.push({ step: "connect", status: "passed" });
    steps.push(failedStep(answered ? "authenticate" : "connect", failure));
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  try {
    try {
      // Before reading: an account that reaches the server's files or programs is not used to
      // query, and whoever tests the connection has to know it already (ADR 0234).
      const access = await untilAborted(client.query(SERVER_ACCESS_SQL), context.signal);
      if (reachesServer(access.rows[0])) throw serverAccessError(settings.database);
      const { rows } = await untilAborted(
        client.query<[number, number]>({ text: READ_CHECK_SQL, rowMode: "array" }),
        context.signal,
      );
      const [total = 0, readable = 0] = rows[0] ?? [];
      if (total > 0 && readable === 0) {
        throw new SourceError("permission", "The credential cannot read any table", {
          sourceMessage: "no table or view can be read with this credential",
        });
      }
      steps.push({ step: "read", status: "passed" });
    } catch (error) {
      if (context.signal.aborted) throw error;
      steps.push(failedStep("read", toSourceError(error)));
      return testReport(steps);
    }

    try {
      const { rows } = await untilAborted(
        client.query<[string, string]>({ text: WRITE_CHECK_SQL, rowMode: "array" }),
        context.signal,
      );
      const [canWrite, version] = rows[0] ?? [];
      steps.push({ step: "write_check", status: "passed" });
      return testReport(steps, {
        writeAccess: canWrite === "true" ? "detected" : "not_detected",
        ...(version === undefined ? {} : { sourceVersion: `PostgreSQL ${version}` }),
      });
    } catch (error) {
      if (context.signal.aborted) throw error;
      // Not being able to find out is not a failure: the interface shows that it is not known.
      steps.push({ step: "write_check", status: "skipped" });
      return testReport(steps);
    }
  } finally {
    dispose(client);
  }
}

export function createPostgresConnector() {
  return defineConnector({
    manifest: POSTGRES_MANIFEST,
    // First version of what is stored: there is nothing to convert yet.
    upgrades: {},

    test: (config, context) => testPostgres(settingsOf(config), context),

    open: (config, context) => openPostgresSession(settingsOf(config), context),
  });
}
