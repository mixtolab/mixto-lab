// Lo que espera la base cuando un paquete no termina (ADR 0129). Lo lanza la compuerta
// como un proceso aparte, con un plazo duro que ella misma hace valer: si la base no contesta, este
// proceso se queda esperando y la compuerta lo mata; no hay nada aquí que cuente con terminar.
//
//   node rastro-base.mjs <árbol del paquete>
//
// Se conecta con `TEST_DATABASE_URL`, que la compuerta ya exige y que le llega por el entorno: no
// lee ningún archivo `.env`. Carga `pg` desde el árbol del paquete (la compuerta sale de una copia
// de main que no trae dependencias), y por eso corre fuera del proceso que da el veredicto: el
// código del árbol del PR nunca corre dentro de él. Escribe una sola línea de JSON con prefijo.
//
// Las consultas salen ya sin valores (`limpieza.mjs`): lo crudo no sale de este proceso. No se
// escribe la URL de conexión, ni ninguna variable de entorno.
import { limpiarConsulta, limpiarLinea, PREFIJO_DE_LA_BASE } from "./limpieza.mjs";
import { cargarPg } from "./pg-del-arbol.mjs";

const TOPE_DE_FILAS = 100;

function responder(dato) {
  process.stdout.write(`\n${PREFIJO_DE_LA_BASE}${JSON.stringify(dato)}\n`);
}

const SESIONES = `
  select pid, datname, application_name, state, wait_event_type, wait_event,
         extract(epoch from (now() - state_change))::bigint as segundos_en_estado,
         extract(epoch from (now() - xact_start))::bigint as segundos_en_transaccion,
         pg_blocking_pids(pid) as bloqueada_por, query
    from pg_stat_activity
   where pid <> pg_backend_pid()
     and backend_type = 'client backend'
     and (state is distinct from 'idle' or cardinality(pg_blocking_pids(pid)) > 0)
   order by xact_start nulls last, pid
   limit ${TOPE_DE_FILAS}`;

const SIN_CONCEDER = `
  select l.pid, l.locktype, l.mode, l.database, l.classid, l.objid, l.objsubid,
         extract(epoch from (now() - a.state_change))::bigint as segundos_en_estado
    from pg_locks l left join pg_stat_activity a on a.pid = l.pid
   where not l.granted
   order by l.pid
   limit ${TOPE_DE_FILAS}`;

const RESERVAS = `
  select l.pid, a.datname, a.application_name, a.state, count(*)::int as candados
    from pg_locks l left join pg_stat_activity a on a.pid = l.pid
   where l.locktype = 'advisory' and l.granted and l.pid <> pg_backend_pid()
   group by l.pid, a.datname, a.application_name, a.state
   order by candados desc, l.pid
   limit ${TOPE_DE_FILAS}`;

async function recoger(arbol) {
  const url = process.env.TEST_DATABASE_URL ?? "";
  if (url.trim() === "") return { estado: "sin-url", motivo: "no hay TEST_DATABASE_URL" };
  const pg = cargarPg(arbol);
  if (pg === null) {
    return { estado: "sin-cliente", motivo: "no se encontró `pg` en el árbol del paquete" };
  }
  const cliente = new pg.Client({
    connectionString: url,
    application_name: "compuerta-rastro",
  });
  // Una conexión que la base cierra no tumba este proceso: se cuenta como error de la recolección.
  cliente.on("error", () => {});
  await cliente.connect();
  try {
    const [sesiones, sinConceder, reservas] = await Promise.all(
      [SESIONES, SIN_CONCEDER, RESERVAS].map((sql) => cliente.query(sql)),
    );
    return {
      estado: "ok",
      sesiones: sesiones.rows.map((fila) => ({
        pid: fila.pid,
        base: limpiarLinea(fila.datname),
        aplicacion: limpiarLinea(fila.application_name),
        estado: fila.state,
        esperaTipo: fila.wait_event_type,
        espera: fila.wait_event,
        segundosEnEstado: fila.segundos_en_estado === null ? null : Number(fila.segundos_en_estado),
        segundosEnTransaccion:
          fila.segundos_en_transaccion === null ? null : Number(fila.segundos_en_transaccion),
        bloqueadaPor: fila.bloqueada_por,
        consulta: limpiarConsulta(fila.query),
      })),
      sinConceder: sinConceder.rows.map((fila) => ({
        pid: fila.pid,
        tipo: fila.locktype,
        modo: fila.mode,
        base: fila.database,
        clase: fila.classid,
        objeto: fila.objid,
        subobjeto: fila.objsubid,
        segundosEnEstado: fila.segundos_en_estado === null ? null : Number(fila.segundos_en_estado),
      })),
      reservas: reservas.rows.map((fila) => ({
        pid: fila.pid,
        base: limpiarLinea(fila.datname),
        aplicacion: limpiarLinea(fila.application_name),
        estado: fila.state,
        candados: fila.candados,
      })),
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}

try {
  responder(await recoger(process.argv[2] ?? process.cwd()));
  process.exit(0);
} catch (error) {
  responder({
    estado: "error",
    motivo: limpiarLinea(error instanceof Error ? error.message : String(error)),
  });
  process.exit(0);
}
