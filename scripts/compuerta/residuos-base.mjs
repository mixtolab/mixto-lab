// La foto de un Postgres para «sin residuos» (K3, ADR 0139): sus bases, sus roles y las sesiones
// que están haciendo algo. La lanza la compuerta como un proceso aparte, con un plazo duro que ella
// hace valer: si la base no contesta, la compuerta lo mata.
//
//   node residuos-base.mjs <árbol> <variable con la URL>
//
// Escribe una sola línea de JSON con prefijo. Las consultas salen ya sin valores y la URL no se
// escribe.
import { limpiarConsulta, limpiarLinea } from "./limpieza.mjs";
import { cargarPg } from "./pg-del-arbol.mjs";
import { PREFIJO_DE_LA_FOTO } from "./residuos.mjs";

const BASES = "select datname as nombre from pg_database where not datistemplate order by 1";
const ROLES = "select rolname as nombre from pg_roles order by 1";
// Una sesión ociosa fuera de una transacción no está haciendo nada: es la reserva de alguien.
const SESIONES = `
  select pid::text || ' ' || extract(epoch from backend_start)::text as id,
         datname as base, state as estado, query as consulta
    from pg_stat_activity
   where pid <> pg_backend_pid() and backend_type = 'client backend'
     and state is distinct from 'idle'`;

async function fotografiar(arbol, variable) {
  const url = process.env[variable] ?? "";
  if (url.trim() === "") throw new Error(`no hay ${variable}`);
  const pg = cargarPg(arbol);
  if (pg === null) throw new Error("no se encontró `pg` en el árbol");
  const cliente = new pg.Client({ connectionString: url, application_name: "compuerta-residuos" });
  cliente.on("error", () => {});
  await cliente.connect();
  try {
    const bases = await cliente.query(BASES);
    const roles = await cliente.query(ROLES);
    const sesiones = await cliente.query(SESIONES);
    return {
      bases: bases.rows.map((f) => f.nombre),
      roles: roles.rows.map((f) => f.nombre),
      sesiones: sesiones.rows.map((f) => ({
        id: f.id,
        texto: `${limpiarLinea(f.base)} (${f.estado}): ${limpiarConsulta(f.consulta)}`,
      })),
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}

let respuesta;
try {
  respuesta = await fotografiar(process.argv[2] ?? process.cwd(), process.argv[3] ?? "");
} catch (error) {
  respuesta = { error: limpiarLinea(error instanceof Error ? error.message : String(error)) };
}
process.stdout.write(`\n${PREFIJO_DE_LA_FOTO}${JSON.stringify(respuesta)}\n`);
process.exit(0);
