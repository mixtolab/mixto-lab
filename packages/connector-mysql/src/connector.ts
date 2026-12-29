/**
 * The MySQL (and compatibles) and MariaDB connectors: the same code with two manifests. They
 * declare their manifest, test the connection step by step and open read-only sessions. Everything
 * else (the form, what is stored encrypted, the limits) comes from the manifest or the engine.
 */
import {
  type ConnectorContext,
  defineConnector,
  failedStep,
  SourceError,
  type TestReport,
  type TestStepResult,
  testReport,
} from "@mixto/connectors";
import type { Connection } from "mysql2";
import {
  connectDriver,
  dispose,
  type MysqlSettings,
  ownQuery,
  resolveEndpoint,
  type ServerKind,
  serverInfo,
  settingsOf,
  untilAborted,
  wrongServer,
} from "./connection";
import { answeredByServer, serverErrorOf, toSourceError } from "./errors";
import { activeRoles, writeAccessOf } from "./grants";
import { MARIADB_MANIFEST, MYSQL_MANIFEST } from "./manifest";
import { openMysqlSession } from "./session";

/**
 * Can it read something? A database without tables does not fail; one with tables of which the
 * credential can read none does: it is a permissions problem, and better to see it in the test than
 * in the first query. Being able to read some columns of a table counts as being able to read it.
 */
const READ_CHECK_SQL = `
select (select count(*) from information_schema.tables where table_schema = database()),
       (select count(*) from information_schema.columns
        where table_schema = database() and find_in_set('select', privileges) > 0)`;

async function testMysql(
  kind: ServerKind,
  settings: MysqlSettings,
  context: ConnectorContext,
): Promise<TestReport> {
  const steps: TestStepResult[] = [];
  const { signal } = context;

  let endpoint: Awaited<ReturnType<typeof resolveEndpoint>>;
  try {
    endpoint = await resolveEndpoint(settings, context);
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    steps.push(failedStep("resolve", error));
    return testReport(steps);
  }

  let connection: Connection;
  try {
    connection = await connectDriver(settings, endpoint, signal);
  } catch (error) {
    // A cancelled test is not a step that failed: it comes out with the reason of whoever cancelled
    // it.
    if (signal.aborted) throw error;
    // Connecting and presenting the credential is a single step of the library: if the server
    // answered and it was the one that rejected the login, it got that far.
    const failure = toSourceError(error);
    const answered = answeredByServer(failure);
    if (answered) steps.push({ step: "connect", status: "passed" });
    // The credential was good and what is missing is permission on the database: the read fails.
    if (answered && failure.errorClass === "permission") {
      steps.push({ step: "authenticate", status: "passed" }, failedStep("read", failure));
    } else {
      steps.push(failedStep(answered ? "authenticate" : "connect", failure));
    }
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  const ask = (sql: string) => untilAborted(ownQuery(connection, sql), signal);
  try {
    let version: string;
    try {
      const info = await untilAborted(serverInfo(connection), signal);
      version = info.version;
      const mismatch = wrongServer(kind, info);
      if (mismatch !== undefined) {
        // With the version, so that it shows which server answered.
        steps.push(failedStep("read", mismatch));
        return testReport(steps, { sourceVersion: version });
      }
      const [row] = await ask(READ_CHECK_SQL);
      if (Number(row?.[0]) > 0 && Number(row?.[1]) === 0) {
        throw new SourceError("permission", "The credential cannot read any table", {
          sourceMessage: "no table or view can be read with this credential",
        });
      }
      steps.push({ step: "read", status: "passed" });
    } catch (error) {
      if (signal.aborted) throw error;
      steps.push(failedStep("read", toSourceError(error)));
      return testReport(steps);
    }

    try {
      const [role] = await ask("SELECT CURRENT_ROLE()").catch((error: unknown) => {
        // A server without roles does not know the function.
        if (serverErrorOf(error) === undefined) throw error;
        return [];
      });
      const grants = (await ask("SHOW GRANTS")).map((row) => String(row[0]));
      const current = role?.[0];
      const writeAccess = writeAccessOf(
        grants,
        activeRoles(current === null || current === undefined ? null : String(current)),
      );
      steps.push({ step: "write_check", status: "passed" });
      return testReport(steps, { writeAccess, sourceVersion: version });
    } catch (error) {
      if (signal.aborted) throw error;
      // Not being able to find out is not a failure: the interface shows that it is not known.
      steps.push({ step: "write_check", status: "skipped" });
      return testReport(steps, { sourceVersion: version });
    }
  } finally {
    dispose(connection);
  }
}

export function createMysqlConnector() {
  return defineConnector({
    manifest: MYSQL_MANIFEST,
    // First version of what is stored: there is nothing to convert yet.
    upgrades: {},

    test: (config, context) => testMysql("mysql", settingsOf(config), context),

    open: (config, context) => openMysqlSession("mysql", settingsOf(config), context),
  });
}

export function createMariadbConnector() {
  return defineConnector({
    manifest: MARIADB_MANIFEST,
    upgrades: {},

    test: (config, context) => testMysql("mariadb", settingsOf(config), context),

    open: (config, context) => openMysqlSession("mariadb", settingsOf(config), context),
  });
}

/** What the package creates in the app: one connector for each connection type. */
export function createMysqlConnectors() {
  return [createMysqlConnector(), createMariadbConnector()];
}
