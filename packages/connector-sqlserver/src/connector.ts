/**
 * The SQL Server (and compatibles) connector: it declares its manifest, tests the connection step
 * by step and opens query sessions. Everything else (the form, what is stored encrypted, the
 * limits) comes from the manifest or the engine.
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
import type { Connection } from "@mixto/source-kit/tds";
import { findWriting, linkedServersError, reachesOtherServers } from "./access";
import { READABLE_RESOURCE } from "./catalog";
import {
  connectDriver,
  dispose,
  ownQuery,
  retryPassing,
  type SqlServerSettings,
  serverInfo,
  settingsOf,
  untilAborted,
} from "./connection";
import { answeredByServer, toSourceError } from "./errors";
import { SQLSERVER_MANIFEST } from "./manifest";
import { accountError } from "./refusal";
import { openSqlServerSession } from "./session";

/**
 * Can it read something? If there is a table or view it can read, at least in one column. This server
 * does not show an account the objects on which it has no permission, so a database without tables
 * cannot be told from an account that can read none: both fail.
 */
// It stops at the first one it finds: counting them all grows with the size of the database.
const READ_CHECK_SQL = `
SELECT COUNT(*) FROM (
  SELECT TOP (1) 1 AS found FROM sys.objects o
  JOIN sys.schemas s ON s.schema_id = o.schema_id
  WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 AND ${READABLE_RESOURCE}
) t`;

async function testSqlServer(
  settings: SqlServerSettings,
  context: ConnectorContext,
): Promise<TestReport> {
  const steps: TestStepResult[] = [];
  const { signal } = context;

  try {
    signal.throwIfAborted();
    await context.network.endpoint({ host: settings.host, port: settings.port });
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    steps.push(failedStep("resolve", error));
    return testReport(steps);
  }

  let connection: Connection;
  try {
    connection = await connectDriver(settings, context, signal);
  } catch (error) {
    // A cancelled test is not a step that failed: it comes out with the reason of whoever cancelled
    // it.
    if (signal.aborted) throw error;
    // Connecting and presenting the credential is a single step of the driver: if the server
    // answered and it was the one that rejected the login, it got that far.
    const failure = toSourceError(error);
    const answered = answeredByServer(failure);
    if (answered) steps.push({ step: "connect", status: "passed" });
    steps.push(failedStep(answered ? "authenticate" : "connect", failure));
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  const ask = (sql: string) => untilAborted(ownQuery(connection, sql), signal);
  try {
    let version: string;
    let engineEdition: number;
    try {
      ({ version, engineEdition } = await untilAborted(serverInfo(connection), signal));
      if (
        !settings.allowLinkedServers &&
        (await retryPassing(signal, () => reachesOtherServers(ask, engineEdition)))
      ) {
        throw linkedServersError();
      }
      const [row] = await retryPassing(signal, () => ask(READ_CHECK_SQL));
      if (!(Number(row?.[0]) > 0)) {
        // It can read and have what hidden from it: then that is said, and not that it cannot.
        const found = await retryPassing(signal, () =>
          findWriting(ask, engineEdition, settings.database),
        );
        if (found && "unseen" in found) {
          throw accountError(settings.database, settings.user, found);
        }
        throw new SourceError("permission", "The credential cannot read any table", {
          sourceMessage:
            "no table or view can be read with this credential (or the database has none)",
        });
      }
      steps.push({ step: "read", status: "passed" });
    } catch (error) {
      if (signal.aborted) throw error;
      steps.push(failedStep("read", toSourceError(error)));
      return testReport(steps);
    }

    try {
      const found = await retryPassing(signal, () =>
        findWriting(ask, engineEdition, settings.database),
      );
      if (found && "unseen" in found) {
        // It is not known whether it writes, so no query is made with it. The step is skipped saying
        // why.
        const { error: why } = failedStep(
          "write_check",
          accountError(settings.database, settings.user, found),
        );
        steps.push({ step: "write_check", status: "skipped", ...(why ? { error: why } : {}) });
        return testReport(steps, { sourceVersion: version });
      }
      steps.push({ step: "write_check", status: "passed" });
      return testReport(steps, {
        writeAccess: found ? "detected" : "not_detected",
        sourceVersion: version,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      // Not being able to find out is not a failure of the test: the interface shows that it is not
      // known.
      steps.push({ step: "write_check", status: "skipped" });
      return testReport(steps, { sourceVersion: version });
    }
  } finally {
    dispose(connection);
  }
}

export function createSqlServerConnector() {
  return defineConnector({
    manifest: SQLSERVER_MANIFEST,
    // First version of what is stored: there is nothing to convert yet.
    upgrades: {},

    test: (config, context) => testSqlServer(settingsOf(config), context),

    open: (config, context) => openSqlServerSession(settingsOf(config), context),
  });
}
