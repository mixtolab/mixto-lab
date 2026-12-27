/**
 * Los conectores de MySQL (y compatibles) y de MariaDB: el mismo código con dos manifiestos.
 * Declaran su manifiesto, prueban la conexión por pasos y abren sesiones de solo lectura. Todo lo
 * demás (el formulario, qué se guarda cifrado, los límites) sale del manifiesto o del motor.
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
 * ¿Puede leer algo? Una base sin tablas no falla; una con tablas de las que la credencial no puede
 * leer ninguna, sí: es un problema de permisos, y mejor verlo en la prueba que en la primera
 * consulta. Poder leer algunas columnas de una tabla cuenta como poder leerla.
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
    // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
    if (signal.aborted) throw error;
    // Quien conecta y presenta la credencial es un solo paso de la librería: si el servidor
    // contestó y fue él quien rechazó la entrada, se llegó hasta ahí.
    const failure = toSourceError(error);
    const answered = answeredByServer(failure);
    if (answered) steps.push({ step: "connect", status: "passed" });
    // La credencial valió y lo que falta es permiso sobre la base: falla la lectura.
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
        // Con la versión, para que se vea qué servidor contestó.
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
        // Un servidor sin roles no conoce la función.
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
      // No poder averiguarlo no es un fallo: la interfaz muestra que no se sabe.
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
    // Primera versión de lo guardado: todavía no hay nada que convertir.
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

/** Lo que crea el paquete en la app: un conector por cada tipo de conexión. */
export function createMysqlConnectors() {
  return [createMysqlConnector(), createMariadbConnector()];
}
