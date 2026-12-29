// What the database is waiting for when a package does not finish (ADR 0129). The gate launches it
// as a separate process, with a hard deadline it enforces itself: if the database does not answer,
// this process keeps waiting and the gate kills it; nothing here counts on finishing.
//
//   node rastro-base.mjs <package's tree>
//
// It connects with `TEST_DATABASE_URL`, which the gate already requires and which reaches it through
// the environment: it reads no `.env` file. It loads `pg` from the package's tree (the gate comes
// out of a copy of main that carries no dependencies), and that is why it runs outside the process
// that gives the verdict: the code of the PR's tree never runs inside it. It writes a single line of
// JSON with a prefix.
//
// The queries come out already without values (`limpieza.mjs`): the raw data does not leave this
// process. Neither the connection URL nor any environment variable is written.
import { cleanLine, cleanQuery, DATABASE_PREFIX } from "./limpieza.mjs";
import { loadPg } from "./pg-del-arbol.mjs";

const ROW_LIMIT = 100;

function reply(datum) {
  process.stdout.write(`\n${DATABASE_PREFIX}${JSON.stringify(datum)}\n`);
}

const SESSIONS_SQL = `
  select pid, datname, application_name, state, wait_event_type, wait_event,
         extract(epoch from (now() - state_change))::bigint as seconds_in_state,
         extract(epoch from (now() - xact_start))::bigint as seconds_in_transaction,
         pg_blocking_pids(pid) as blocked_by, query
    from pg_stat_activity
   where pid <> pg_backend_pid()
     and backend_type = 'client backend'
     and (state is distinct from 'idle' or cardinality(pg_blocking_pids(pid)) > 0)
   order by xact_start nulls last, pid
   limit ${ROW_LIMIT}`;

const UNGRANTED_SQL = `
  select l.pid, l.locktype, l.mode, l.database, l.classid, l.objid, l.objsubid,
         extract(epoch from (now() - a.state_change))::bigint as seconds_in_state
    from pg_locks l left join pg_stat_activity a on a.pid = l.pid
   where not l.granted
   order by l.pid
   limit ${ROW_LIMIT}`;

const RESERVATIONS_SQL = `
  select l.pid, a.datname, a.application_name, a.state, count(*)::int as locks
    from pg_locks l left join pg_stat_activity a on a.pid = l.pid
   where l.locktype = 'advisory' and l.granted and l.pid <> pg_backend_pid()
   group by l.pid, a.datname, a.application_name, a.state
   order by locks desc, l.pid
   limit ${ROW_LIMIT}`;

async function collect(tree) {
  const url = process.env.TEST_DATABASE_URL ?? "";
  if (url.trim() === "") return { status: "no-url", reason: "there is no TEST_DATABASE_URL" };
  const pg = loadPg(tree);
  if (pg === null) {
    return { status: "no-client", reason: "`pg` was not found in the package's tree" };
  }
  const client = new pg.Client({
    connectionString: url,
    application_name: "compuerta-rastro",
  });
  // A connection the database closes does not bring this process down: it counts as a collection error.
  client.on("error", () => {});
  await client.connect();
  try {
    const [sessions, ungranted, reservations] = await Promise.all(
      [SESSIONS_SQL, UNGRANTED_SQL, RESERVATIONS_SQL].map((sql) => client.query(sql)),
    );
    return {
      status: "ok",
      sessions: sessions.rows.map((row) => ({
        pid: row.pid,
        base: cleanLine(row.datname),
        application: cleanLine(row.application_name),
        status: row.state,
        waitType: row.wait_event_type,
        waiting: row.wait_event,
        secondsInState: row.seconds_in_state === null ? null : Number(row.seconds_in_state),
        secondsInTransaction:
          row.seconds_in_transaction === null ? null : Number(row.seconds_in_transaction),
        blockedBy: row.blocked_by,
        queryText: cleanQuery(row.query),
      })),
      ungranted: ungranted.rows.map((row) => ({
        pid: row.pid,
        kind: row.locktype,
        mode: row.mode,
        base: row.database,
        lockClass: row.classid,
        object: row.objid,
        subobject: row.objsubid,
        secondsInState: row.seconds_in_state === null ? null : Number(row.seconds_in_state),
      })),
      reservations: reservations.rows.map((row) => ({
        pid: row.pid,
        base: cleanLine(row.datname),
        application: cleanLine(row.application_name),
        status: row.state,
        locks: row.locks,
      })),
    };
  } finally {
    await client.end().catch(() => {});
  }
}

try {
  reply(await collect(process.argv[2] ?? process.cwd()));
  process.exit(0);
} catch (error) {
  reply({
    status: "error",
    reason: cleanLine(error instanceof Error ? error.message : String(error)),
  });
  process.exit(0);
}
