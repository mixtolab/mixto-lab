// The snapshot of a Postgres for "no leftovers" (K3, ADR 0139): its databases, its roles and the
// sessions that are doing something. The gate launches it as a separate process, with a hard
// deadline it enforces: if the database does not answer, the gate kills it.
//
//   node residuos-base.mjs <tree> <variable with the URL>
//
// It writes a single line of JSON with a prefix. The queries come out already without values and the
// URL is not written.
import { cleanLine, cleanQuery } from "./limpieza.mjs";
import { loadPg } from "./pg-del-arbol.mjs";
import { SNAPSHOT_PREFIX } from "./residuos.mjs";

const DATABASES_SQL = "select datname as name from pg_database where not datistemplate order by 1";
const ROLES_SQL = "select rolname as name from pg_roles order by 1";
// An idle session outside a transaction is doing nothing: it is someone's reservation.
const SESSIONS_SQL = `
  select pid::text || ' ' || extract(epoch from backend_start)::text as id,
         datname as base, state as status, query as "queryText"
    from pg_stat_activity
   where pid <> pg_backend_pid() and backend_type = 'client backend'
     and state is distinct from 'idle'`;

async function snapshot(tree, variable) {
  const url = process.env[variable] ?? "";
  if (url.trim() === "") throw new Error(`there is no ${variable}`);
  const pg = loadPg(tree);
  if (pg === null) throw new Error("`pg` was not found in the tree");
  const client = new pg.Client({ connectionString: url, application_name: "compuerta-residuos" });
  client.on("error", () => {});
  await client.connect();
  try {
    const databases = await client.query(DATABASES_SQL);
    const roles = await client.query(ROLES_SQL);
    const sessions = await client.query(SESSIONS_SQL);
    return {
      databases: databases.rows.map((f) => f.name),
      roles: roles.rows.map((f) => f.name),
      sessions: sessions.rows.map((f) => ({
        id: f.id,
        text: `${cleanLine(f.base)} (${f.status}): ${cleanQuery(f.queryText)}`,
      })),
    };
  } finally {
    await client.end().catch(() => {});
  }
}

let answer;
try {
  answer = await snapshot(process.argv[2] ?? process.cwd(), process.argv[3] ?? "");
} catch (error) {
  answer = { error: cleanLine(error instanceof Error ? error.message : String(error)) };
}
process.stdout.write(`\n${SNAPSHOT_PREFIX}${JSON.stringify(answer)}\n`);
process.exit(0);
