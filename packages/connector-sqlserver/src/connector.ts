/**
 * El conector de SQL Server (y compatibles): declara su manifiesto, prueba la conexión por pasos y
 * abre sesiones de consulta. Todo lo demás (el formulario, qué se guarda cifrado, los límites) sale
 * del manifiesto o del motor.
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
 * ¿Puede leer algo? Si hay una tabla o vista que puede leer, al menos en una columna. Este servidor no
 * le muestra a una cuenta los objetos sobre los que no tiene ningún permiso, así que no se puede
 * distinguir una base sin tablas de una cuenta que no puede leer ninguna: las dos fallan.
 */
// Para en la primera que encuentra: contarlas todas crece con el tamaño de la base.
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
    // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
    if (signal.aborted) throw error;
    // Quien conecta y presenta la credencial es un solo paso del controlador: si el servidor
    // contestó y fue él quien rechazó la entrada, se llegó hasta ahí.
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
        // Puede leer y que se le esconda qué: entonces se dice eso, y no que no puede.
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
        // No se sabe si escribe, así que no se consulta con ella. El paso se salta diciendo por qué.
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
      // No poder averiguarlo no es un fallo de la prueba: la interfaz muestra que no se sabe.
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
    // Primera versión de lo guardado: todavía no hay nada que convertir.
    upgrades: {},

    test: (config, context) => testSqlServer(settingsOf(config), context),

    open: (config, context) => openSqlServerSession(settingsOf(config), context),
  });
}
