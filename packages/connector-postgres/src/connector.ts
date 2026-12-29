/**
 * El conector de Postgres: la referencia de la familia SQL sobre servidor. Declara su manifiesto,
 * prueba la conexión por pasos y abre sesiones de solo lectura. Todo lo demás (el formulario, qué
 * se guarda cifrado, los límites) sale del manifiesto o del motor.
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
 * ¿Puede leer algo? Una base sin tablas no falla; una con tablas de las que la credencial no
 * puede leer ninguna, sí: es un problema de permisos, y mejor verlo en la prueba que en la
 * primera consulta. Poder leer algunas columnas de una tabla cuenta como poder leerla.
 */
const READ_CHECK_SQL = `
select count(*)::int as total,
       count(*) filter (where has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT'))::int as readable
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','p','v','m','f') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'`;

/**
 * ¿Puede escribir? El producto solo lee y la credencial es la única garantía real de eso: la
 * prueba lo averigua para que la pantalla lo advierta. Cuenta ser superusuaria, poder escribir
 * todo, poder escribir en alguna tabla o poder crear objetos en algún esquema.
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
    // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
    if (context.signal.aborted) throw error;
    // Quien conecta y presenta la credencial es un solo paso de la librería: si el servidor
    // contestó y fue él quien rechazó la entrada (la credencial, la base, el permiso de entrar,
    // un tope de conexiones), se llegó hasta ahí.
    const failure = toSourceError(error);
    const answered = answeredByServer(failure);
    if (answered) steps.push({ step: "connect", status: "passed" });
    steps.push(failedStep(answered ? "authenticate" : "connect", failure));
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  try {
    try {
      // Antes de leer: una cuenta que llega a los archivos o a los programas del servidor no se
      // usa para consultar, y quien prueba la conexión tiene que saberlo ya (ADR 0234).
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
      // No poder averiguarlo no es un fallo: la interfaz muestra que no se sabe.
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
    // Primera versión de lo guardado: todavía no hay nada que convertir.
    upgrades: {},

    test: (config, context) => testPostgres(settingsOf(config), context),

    open: (config, context) => openPostgresSession(settingsOf(config), context),
  });
}
