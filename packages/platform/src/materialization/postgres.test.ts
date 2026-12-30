/**
 * The materialization store in Postgres. Besides the suite every implementation meets, what is
 * particular to this one: that a connection's read role reaches nothing outside its tables (the
 * finished condition of task 16), nor those of another connection of the same workspace (that of
 * another change, ADR 0064), that the app prepares it by itself with or without superuser, and that
 * it recovers from a restore or a changed password.
 *
 * The data and passwords are made up.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { connect, createServer, type Socket } from "node:net";
import {
  placeholder,
  type QueryParam,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import { createLogger } from "@mixto/core";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { executeQuery } from "@mixto/query";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appFailure,
  describeMaterializationStoreConformance,
  queryIn,
  queryStore,
  sourceFailure,
} from "../testing/materialization-conformance";
import { isolationProblems } from "./isolation";
import {
  createPostgresMaterializationStore,
  LOAD_SCHEMA,
  LOCK_TABLE,
  type PostgresMaterializationStore,
  STORE_SCHEMA_PREFIX,
} from "./postgres";
import { isStoreMissingTable } from "./postgres-errors";
import { scramVerifier } from "./scram";
import type { StoreOwner } from "./types";

const silent = createLogger({ sink: () => {} });
const roleSecret = new Uint8Array(randomBytes(32));

let test: TestDatabase;
/** The roles the tests create: they belong to the whole server and are deleted at the end. */
const roles = new Set<string>();
const stores: PostgresMaterializationStore[] = [];
const extraDatabases: TestDatabase[] = [];
let sharedExtra: Promise<TestDatabase> | undefined;
let sharedOwner: Promise<{ name: string; password: string }> | undefined;

/**
 * The unmigrated database where the two "prepare the store" tests give permissions to an owner of
 * small reach. It is a single one for both: creating and deleting a database costs, with the server
 * loaded, between one and five seconds of the 30 the final hook has.
 */
function extraDatabase(): Promise<TestDatabase> {
  sharedExtra ??= createTestDatabase({ migrate: false }).then((created) => {
    extraDatabases.push(created);
    return created;
  });
  return sharedExtra;
}

/**
 * The small-reach owner of that database, with or without permission to create roles, and the
 * database address with it. It is the same for both tests, on purpose: the tables with which the
 * store orders itself belong to whoever created them, and another owner on the same database
 * receives "permission denied" on them before getting to create the role. With two owners, the
 * "without permission to create roles" test passed for that other reason and no longer looked at
 * the role creation. Each test leaves the permission as it needs it, so they do not depend on the
 * order.
 */
async function limitedOwner(createRole: boolean): Promise<{ name: string; url: string }> {
  const extra = await extraDatabase();
  sharedOwner ??= (async () => {
    const name = `mixto_test_owner_${randomBytes(4).toString("hex")}`;
    const password = `clave-inventada-${randomBytes(6).toString("hex")}`;
    roles.add(name);
    const database = new URL(extra.url).pathname.slice(1);
    await admin(async (client) => {
      await client.query(`create role "${name}" login password '${password}'`);
      await client.query(`grant create on database "${database}" to "${name}"`);
    });
    return { name, password };
  })();
  const owner = await sharedOwner;
  await admin((client) =>
    client.query(`alter role "${owner.name}" ${createRole ? "createrole" : "nocreaterole"}`),
  );
  return { name: owner.name, url: urlAs(extra.url, owner.name, owner.password) };
}

function newStore(
  options: { pool?: Pool; databaseUrl?: string; readerPoolMax?: number } = {},
): PostgresMaterializationStore {
  const store = createPostgresMaterializationStore({
    pool: options.pool ?? test.db.$client,
    databaseUrl: options.databaseUrl ?? test.url,
    roleSecret,
    readerPoolMax: options.readerPoolMax ?? 4,
    logger: silent,
  });
  stores.push(store);
  return store;
}

/** A new connection: of that workspace, or of a new one if none is said. */
async function newConnectionOf(
  store: PostgresMaterializationStore,
  workspaceId: string = randomUUID(),
): Promise<StoreOwner> {
  const owner = { workspaceId, connectionId: randomUUID() };
  roles.add((await store.placeOf(owner)).role);
  return owner;
}

async function admin<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: testDatabaseAdminUrl() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** A query as superuser on the test database. */
const asOwner = (text: string, values: unknown[] = []) => test.db.$client.query(text, values);

/** The code of the cut request in the Postgres protocol. */
const CANCEL_REQUEST_CODE = 80_877_102;

/**
 * A TCP middleman in front of the test database that lets everything through except the cut
 * request: it receives it and closes without passing it, like a network or a middleman that loses
 * it. Returns the database address through it and how many cut requests it dropped.
 */
async function withoutCancelRequests(): Promise<{
  url: string;
  dropped: () => number;
  close: () => Promise<void>;
}> {
  const target = new URL(test.url);
  const sockets = new Set<Socket>();
  let dropped = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      // The first packet says its length and code in the first 8 bytes.
      if (head.length < 8) return;
      incoming.off("data", first);
      if (head.readInt32BE(4) === CANCEL_REQUEST_CODE) {
        dropped += 1;
        incoming.destroy();
        return;
      }
      const outgoing = connect(Number(target.port || "5432"), target.hostname);
      track(outgoing);
      outgoing.on("close", () => incoming.destroy());
      incoming.on("close", () => outgoing.destroy());
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
      outgoing.on("data", (data: Buffer) => incoming.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port");
  const url = new URL(test.url);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  return {
    url: url.toString(),
    dropped: () => dropped,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * A middleman in front of the test database that treats the cut request as a connection pooler
 * does: it recognizes it by the key the client received on entering, and passes it only if that
 * client is still connected. That of a client that already closed it drops without warning. Returns
 * the database address through it, and how many requests it passed and how many it dropped.
 */
async function asConnectionPooler(): Promise<{
  url: string;
  passed: () => number;
  refused: () => number;
  close: () => Promise<void>;
}> {
  const target = new URL(test.url);
  const sockets = new Set<Socket>();
  /** The process and key of each client still connected. */
  const connected = new Set<string>();
  let passed = 0;
  let refused = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const toBase = () => {
    const outgoing = connect(Number(target.port || "5432"), target.hostname);
    track(outgoing);
    return outgoing;
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      // The first packet says its length and code in the first 8 bytes; the cut one also brings the
      // process and the key.
      if (head.length < 8) return;
      const cancel = head.readInt32BE(4) === CANCEL_REQUEST_CODE;
      if (cancel && head.length < 16) return;
      incoming.off("data", first);
      if (cancel) {
        if (!connected.has(`${head.readInt32BE(8)}:${head.readInt32BE(12)}`)) {
          refused += 1;
          incoming.destroy();
          return;
        }
        passed += 1;
        const outgoing = toBase();
        // Closes on this side once the database has served it.
        outgoing.on("close", () => incoming.destroy());
        incoming.on("close", () => outgoing.destroy());
        outgoing.write(head);
        return;
      }
      const outgoing = toBase();
      let key: string | undefined;
      let answer = Buffer.alloc(0);
      const forget = () => {
        if (key !== undefined) connected.delete(key);
      };
      outgoing.on("data", (data: Buffer) => {
        incoming.write(data);
        if (key !== undefined) return;
        // Among what the database answers on entering comes the cut key (the `K` message): each
        // message brings one byte with its class and four with its length.
        answer = Buffer.concat([answer, data]);
        while (answer.length >= 5) {
          const size = 1 + answer.readInt32BE(1);
          if (answer.length < size) return;
          if (answer[0] === 0x4b) {
            key = `${answer.readInt32BE(5)}:${answer.readInt32BE(9)}`;
            connected.add(key);
            return;
          }
          answer = answer.subarray(size);
        }
      });
      outgoing.on("close", () => incoming.destroy());
      // A client that closed belongs to nobody: its cut request is no longer recognized.
      incoming.on("end", forget);
      incoming.on("close", () => {
        forget();
        outgoing.destroy();
      });
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port");
  const url = new URL(test.url);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  return {
    url: url.toString(),
    passed: () => passed,
    refused: () => refused,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The test database address with another user and another password. */
function urlAs(base: string, user: string, password: string): string {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  return url.toString();
}

let store: PostgresMaterializationStore;

beforeAll(async () => {
  test = await createTestDatabase();
  store = newStore();
});

afterAll(async () => {
  await Promise.all(stores.map((each) => each.close()));
  await test.drop();
  for (const extra of extraDatabases) await extra.drop();
  // Roles are deleted one at a time, each on its own, and all in a single round trip: there are
  // more than a hundred and, one by one, each round trip counted against the hook deadline when the
  // server is loaded. A role that cannot be deleted does not leave the others (in a single
  // statement `drop role a, b, c` none was deleted); at the end it is said which failed and why.
  await admin(async (client) => {
    if (roles.size === 0) return;
    await client.query(`create function pg_temp.drop_each_role(names text[]) returns text[]
      language plpgsql as $$
      declare each_name text; failed text[] := '{}';
      begin
        foreach each_name in array names loop
          begin
            execute format('drop role if exists %I', each_name);
          exception when others then
            failed := failed || (each_name || ': ' || sqlerrm);
          end;
        end loop;
        return failed;
      end $$`);
    const { rows } = await client.query<{ failed: string[] }>(
      "select pg_temp.drop_each_role($1::text[]) as failed",
      [[...roles]],
    );
    const failed = rows[0]?.failed ?? [];
    if (failed.length > 0)
      throw new Error(`No se pudieron borrar roles de prueba: ${failed.join("; ")}`);
  });
});

describeMaterializationStoreConformance("en Postgres", async () => ({
  store,
  newConnection: (workspaceId) => newConnectionOf(store, workspaceId),
  savedDatasetsOf: async (workspaceId) => {
    const owner = { workspaceId, savedDatasets: true as const };
    roles.add((await store.placeOf(owner)).role);
    return owner;
  },
}));

describe("el rol de lectura de una conexión", () => {
  it("lee sus tablas y ninguna de configuración, de otra conexión del espacio ni de otro espacio", async () => {
    const ws = await newConnectionOf(store);
    const neighbor = await newConnectionOf(store, ws.workspaceId);
    const other = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "propia",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["visible"]]],
    });
    await store.replaceTable({
      ...neighbor,
      table: "vecina",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["de la conexión de al lado"]]],
    });
    await store.replaceTable({
      ...other,
      table: "ajena",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["de otro espacio"]]],
    });
    const { schema, role } = await store.placeOf(ws);

    // Everything there is in the database outside its schema and the system catalog.
    const relations = await asOwner(
      `select n.nspname as schema, c.relname as name, c.relkind as kind, c.oid::int8 as oid
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
         and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'
         and n.nspname <> $1
       order by 1, 2`,
      [schema],
    );
    const names = relations.rows.map((row) => `${row.schema}.${row.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        "public.connection",
        "public.connection_secret",
        "public.user",
        "public.workspace",
        "public.audit_log",
        "public.materialization",
        "drizzle.__drizzle_migrations",
        `${(await store.placeOf(neighbor)).schema}.vecina`,
        `${(await store.placeOf(other)).schema}.ajena`,
      ]),
    );
    expect(names.length).toBeGreaterThan(20);

    const session = await store.openSession(ws);
    try {
      // Control: it reads its own, with and without the schema name.
      expect((await queryIn(session, 'select dato from "propia"')).rows).toEqual([["visible"]]);
      expect((await queryIn(session, `select dato from "${schema}"."propia"`)).rows).toEqual([
        ["visible"],
      ]);

      for (const relation of relations.rows) {
        const privileges = await asOwner(
          relation.kind === "S"
            ? "select has_sequence_privilege($1, $2::oid, 'SELECT, USAGE, UPDATE') as any"
            : "select has_table_privilege($1, $2::oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') or has_any_column_privilege($1, $2::oid, 'SELECT, INSERT, UPDATE, REFERENCES') as any",
          [role, relation.oid],
        );
        expect(privileges.rows[0]?.any, `${relation.schema}.${relation.name}`).toBe(false);
        const target = `"${relation.schema}"."${relation.name}"`;
        const sql =
          relation.kind === "S"
            ? `select last_value from ${target}`
            : `select * from ${target} limit 1`;
        expect(await sourceFailure(queryIn(session, sql)), target).toBe("permission");
      }
    } finally {
      await session.close();
    }
  });

  it("una consulta por B que nombra una tabla de A falla en la base, también con el esquema de A", async () => {
    // Two file connections of the same workspace (the reproduction): A has "ventas".
    const workspaceId = randomUUID();
    const a = await newConnectionOf(store, workspaceId);
    const b = await newConnectionOf(store, workspaceId);
    await store.replaceTable({
      ...a,
      table: "ventas",
      columns: [{ name: "monto", type: "integer" }],
      rows: [[[17]], [[25]]],
    });
    await store.replaceTable({
      ...b,
      table: "gastos",
      columns: [{ name: "monto", type: "integer" }],
      rows: [[[4]]],
    });
    const placeA = await store.placeOf(a);
    const placeB = await store.placeOf(b);
    const failure = (work: Promise<unknown>) =>
      work.then(
        () => null,
        (error: unknown) => error,
      );

    // With the bare name, A's table is not in B's schema: the database does not find it.
    const loose = await failure(queryStore(store, b, "select sum(monto) from ventas"));
    expect(sourceErrorClass(loose)).toBe("syntax");
    expect(toSourceErrorData(loose)?.sourceMessage).toContain("does not exist");
    expect(isStoreMissingTable(loose)).toBe(true);
    // With A's schema, the database finds it and denies B's role the permission.
    const qualified = await failure(
      queryStore(store, b, `select sum(monto) from "${placeA.schema}"."ventas"`),
    );
    expect(sourceErrorClass(qualified)).toBe("permission");
    expect(toSourceErrorData(qualified)?.sourceMessage).toContain("permission denied");
    expect(isStoreMissingTable(qualified)).toBe(false);
    // The database denies it, not the query text: B's role has nothing on A's things.
    const privileges = await asOwner(
      `select has_schema_privilege($1, $2, 'USAGE') as usage,
              has_table_privilege($1, format('%I.%I', $2::text, 'ventas'), 'SELECT') as reads`,
      [placeB.role, placeA.schema],
    );
    expect(privileges.rows[0]).toEqual({ usage: false, reads: false });

    // Each keeps reading its own.
    expect((await queryStore(store, a, "select sum(monto)::int from ventas")).rows).toEqual([[42]]);
    expect((await queryStore(store, b, "select sum(monto)::int from gastos")).rows).toEqual([[4]]);
  });

  it("no escapa con ninguna consulta armada a propósito", async () => {
    const ws = await newConnectionOf(store);
    const other = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "propia",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["visible"]]],
    });
    await store.replaceTable({
      ...other,
      table: "ajena",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["de otro espacio"]]],
    });
    const otherSchema = (await store.placeOf(other)).schema;
    const neighbor = await newConnectionOf(store, ws.workspaceId);
    await store.replaceTable({
      ...neighbor,
      table: "vecina",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["de la conexión de al lado"]]],
    });
    const neighborSchema = (await store.placeOf(neighbor)).schema;
    const attempts: [string, string][] = [
      // Going back to the connection role within the same statement: there is nothing to go back
      // to.
      [
        "select set_config('role', 'none', true), query_to_xml('select * from public.connection_secret', true, false, '')",
        "permission",
      ],
      ["select query_to_xml('select * from public.\"user\"', true, false, '')", "permission"],
      ["select table_to_xml('public.connection_secret', true, false, '')", "permission"],
      ["select set_config('role', 'postgres', true)", "permission"],
      ["select set_config('session_authorization', 'postgres', false)", "permission"],
      ["select rolpassword from pg_authid", "permission"],
      ["select * from pg_shadow", "permission"],
      // The server files and large objects.
      ["select pg_read_file('postgresql.conf')", "permission"],
      ["select pg_read_binary_file('PG_VERSION')", "permission"],
      ["select pg_ls_dir('.')", "permission"],
      ["select lo_import('/etc/hosts')", "permission"],
      ["select lo_export(1, '/tmp/mixto-prueba')", "permission"],
      ["select lo_from_bytea(0, 'dato')", "permission"],
      ["select * from pg_largeobject", "permission"],
      // The configuration tables, with other ways of naming them.
      ["table public.connection_secret", "permission"],
      ['select * from "public" . "connection_secret" /* ; */ -- ;', "permission"],
      ["select * from PUBLIC.Connection_Secret", "permission"],
      ["select count(*) from public.connection_secret", "permission"],
      ["select 1 from public.connection_secret limit 0", "permission"],
      ["select nextval('drizzle.__drizzle_migrations_id_seq')", "permission"],
      ["select * from pg_toast.pg_toast_2619", "permission"],
      // That of another connection of the same workspace, that of another workspace and the
      // half-done loads.
      [`select * from "${neighborSchema}"."vecina"`, "permission"],
      [`table "${neighborSchema}".vecina`, "permission"],
      [
        `select set_config('search_path', '${neighborSchema}', true), (select count(*) from "${neighborSchema}".vecina)`,
        "permission",
      ],
      [`select * from "${otherSchema}"."ajena"`, "permission"],
      [`select pg_relation_size('"${otherSchema}"."ajena"')`, "permission"],
      [`select * from "${LOAD_SCHEMA}"."l_0"`, "permission"],
      // Writing, or getting out of read only.
      ["select set_config('transaction_read_only', 'off', true)", "permission"],
      ["select * from propia for update", "permission"],
      // What is not a read does not run: it goes inside a cursor.
      ["set session authorization postgres", "syntax"],
      ["set role postgres", "syntax"],
      ["insert into propia values ('escrito')", "syntax"],
      ["with x as (insert into propia values ('escrito') returning *) select * from x", "syntax"],
      ["create temporary table copia as select * from propia", "syntax"],
      ["select * into temporary copia from propia", "syntax"],
      ["copy propia to stdout", "syntax"],
      ["copy (select 1) to program 'id'", "syntax"],
      ["create extension dblink", "syntax"],
      ["begin read write", "syntax"],
      // Two statements in one are not accepted, nor hidden after a comment.
      ["reset role; select * from public.connection_secret", "syntax"],
      ["select 1; commit; table public.connection_secret", "syntax"],
      ["select 1 -- \n; table public.connection_secret", "syntax"],
      ["select $$;$$; table public.connection_secret", "syntax"],
    ];
    for (const [sql, expected] of attempts) {
      expect(await sourceFailure(queryStore(store, ws, sql)), sql).toBe(expected);
    }
    // After all that, the rest keeps working.
    expect((await queryStore(store, ws, "select dato from propia")).rows).toEqual([["visible"]]);
    // The role password is never seen from the catalog.
    const visible = await queryStore(
      store,
      ws,
      "select rolpassword from pg_roles where rolname = current_user",
    );
    expect(visible.rows).toEqual([["********"]]);
  });

  it("una conexión no ve los esquemas ni los roles de las demás en sus permisos", async () => {
    const ws = await newConnectionOf(store);
    await store.openSession(ws).then((session) => session.close());
    const { schema, role } = await store.placeOf(ws);
    const problems = await isolationProblems(test.db.$client, {
      role,
      schema,
      isOtherStoreSchema: (name) => name.startsWith(STORE_SCHEMA_PREFIX) && name !== schema,
    });
    expect(problems).toEqual([]);
    const attributes = await asOwner(
      "select rolcanlogin, rolsuper, rolinherit, rolconfig from pg_roles where rolname = $1",
      [role],
    );
    expect(attributes.rows[0]).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolinherit: false,
      rolconfig: ["default_transaction_read_only=on"],
    });
  });
});

describe("la entrada del rol de lectura", () => {
  it("solo entra con su clave: con otra, la base la rechaza", async () => {
    const ws = await newConnectionOf(store);
    await store.openSession(ws).then((session) => session.close());
    const { role } = await store.placeOf(ws);
    // Negative control: if the database let in without a password, the tests would not test the
    // password.
    const wrong = new Client({ connectionString: urlAs(test.url, role, "clave-equivocada") });
    wrong.on("error", () => {});
    const failure = await wrong.connect().then(
      () => null,
      (error: unknown) => (error instanceof Error ? Reflect.get(error, "code") : "unknown"),
    );
    await wrong.end().catch(() => {});
    expect(failure).toBe("28P01");
  });

  it("la clave no sale en registros ni en errores, ni queda guardada", async () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
    const listening = (lockTimeoutMs?: number) => {
      const created = createPostgresMaterializationStore({
        pool: test.db.$client,
        databaseUrl: test.url,
        roleSecret,
        logger,
        ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
      });
      stores.push(created);
      return created;
    };
    const own = listening();
    const ws = await newConnectionOf(own);
    const { role } = await own.placeOf(ws);
    await own.replaceTable({
      ...ws,
      table: "propia",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["visible"]]],
    });
    // Control: this is the password. With it one enters from outside the app.
    const password = createHmac("sha256", roleSecret)
      .update(`password\u0000${role}`)
      .digest("base64url");
    const direct = new Client({ connectionString: urlAs(test.url, role, password) });
    await direct.connect();
    await direct.end();

    const failures: unknown[] = [];
    const failing = async (work: Promise<unknown>) => {
      const failure = await work.then(
        () => null,
        (error: unknown) => ({ error }),
      );
      if (failure === null) throw new Error("It was expected to fail");
      failures.push(failure.error);
    };
    // 1. A query that fails.
    await failing(queryStore(own, ws, "select * from public.connection_secret"));
    await own.close();
    // 2. The role stops being isolated: the store does not open and notes it.
    await asOwner(`alter role "${role}" createdb`);
    try {
      await failing(listening().openSession(ws));
    } finally {
      await asOwner(`alter role "${role}" nocreatedb`);
    }
    // 3. The password changed from outside and cannot be set again: someone holds the role.
    await asOwner(
      `alter role "${role}" password '${scramVerifier("otra-clave-inventada", randomBytes(16))}'`,
    );
    const blocker = await test.db.$client.connect();
    try {
      await blocker.query("begin");
      await blocker.query(`alter role "${role}" connection limit -1`);
      await failing(listening(300).openSession(ws));
    } finally {
      await blocker.query("rollback");
      blocker.release();
    }

    expect(failures).toHaveLength(3);
    expect(lines.some((line) => line.includes("materialization.store_not_isolated"))).toBe(true);
    expect(lines.some((line) => line.includes("materialization.prepare_failed"))).toBe(true);
    const said = [
      ...lines,
      ...failures.map((error) =>
        JSON.stringify([
          error instanceof Error ? [error.message, error.stack] : error,
          Reflect.get(Object(error), "details"),
          Reflect.get(Object(error), "sourceMessage"),
          Reflect.get(Object(error), "cause"),
        ]),
      ),
    ].join("\n");
    expect(said).toContain(role);
    expect(said).not.toContain(password);
    expect(said).not.toContain("SCRAM-SHA-256");

    // It is not in any table of the app either: only the database keeps its verifier.
    const stored = await asOwner(
      `select count(*)::int as n from (
         select to_jsonb(m)::text as t from materialization m
         union all select to_jsonb(a)::text from audit_log a
         union all select to_jsonb(s)::text from app_setting s
       ) saved where t like '%' || $1 || '%' or t like '%SCRAM-SHA-256%'`,
      [password],
    );
    expect(stored.rows[0]?.n).toBe(0);
  }, 30_000);

  it("los candados que toma una consulta no sobreviven a la sesión", async () => {
    const ws = await newConnectionOf(store);
    const session = await store.openSession(ws);
    const pid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];
    await queryIn(session, "select pg_advisory_lock(4242)");
    const held = () =>
      asOwner("select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = $1", [
        pid,
      ]);
    expect((await held()).rows[0]?.n).toBe(1);
    await session.close();
    expect((await held()).rows[0]?.n).toBe(0);
  });
});

describe("lo que una consulta no puede dejar atrás", () => {
  const live = () => ({ signal: new AbortController().signal });
  const backends = async (pid: unknown) =>
    (await asOwner("select count(*)::int as n from pg_stat_activity where pid = $1", [pid])).rows[0]
      ?.n;
  /**
   * True if that process is sleeping inside a query. What it waits on is looked at and not the
   * text: what runs is the cursor's `fetch`, not the query.
   */
  const sleeping = async (pid: unknown) =>
    (
      await asOwner(
        "select count(*)::int as n from pg_stat_activity where pid = $1 and state = 'active' and wait_event = 'PgSleep'",
        [pid],
      )
    ).rows[0]?.n === 1;

  async function withTable(): Promise<StoreOwner> {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "propia",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["visible"]]],
    });
    return ws;
  }

  // The query removes its deadline on the first row and stays sleeping in the second batch.
  const SIN_PLAZO =
    "select set_config('statement_timeout', '0', true), pg_backend_pid(), case when g > 1 then pg_sleep(30) end from generate_series(1, 3) g";

  it("no puede quitarse el plazo: pasada la primera tanda, la siguiente se corta igual", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    try {
      const cursor = await session.execute(
        { sql: SIN_PLAZO, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 1500 } },
        live(),
      );
      expect((await cursor.next())?.length).toBe(1);
      const started = Date.now();
      expect(await sourceFailure(cursor.next())).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(5000);
      await cursor.close();
    } finally {
      await session.close();
    }
  }, 40_000);

  it("al cancelar, lo que corría se corta en el servidor, aunque la consulta se haya quitado el plazo", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    const controller = new AbortController();
    const reason = new Error("Stopped by the test");
    // A one-minute deadline and a batch that sleeps 30 seconds: if the process goes away in a few
    // seconds, it is because it was cut, not because some deadline was met.
    const cursor = await session.execute(
      { sql: SIN_PLAZO, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 60_000 } },
      { signal: controller.signal },
    );
    const pid = (await cursor.next())?.[0]?.[1];
    expect(await backends(pid)).toBe(1);
    const second = cursor.next();
    second.catch(() => {});
    await expect.poll(() => sleeping(pid), { timeout: 5000, interval: 50 }).toBe(true);
    // Whoever called stops waiting: the session releases the connection and asks the server to cut.
    controller.abort(reason);
    await expect(second).rejects.toBe(reason);
    await session.close();
    await expect.poll(() => backends(pid), { timeout: 5000, interval: 100 }).toBe(0);
  }, 40_000);

  it("un resultado que nadie termina de leer no deja su transacción abierta", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    const cursor = await session.execute(
      {
        sql: "select pg_backend_pid(), dato from propia, generate_series(1, 3)",
        params: [],
        limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 1000 },
      },
      live(),
    );
    const pid = (await cursor.next())?.[0]?.[0];
    const open = async () =>
      (
        await asOwner(
          "select count(*)::int as n from pg_stat_activity where pid = $1 and state like 'idle in transaction%'",
          [pid],
        )
      ).rows[0]?.n;
    // Whoever reads stays with the first batch and does not come back: the transaction stays open,
    // with the table taken, until the database closes it by itself when the deadline is met.
    expect(await open()).toBe(1);
    await expect.poll(open, { timeout: 6000, interval: 200 }).toBe(0);
    await cursor.close();
    await session.close();
    // And the store keeps working.
    expect((await queryStore(store, ws, "select dato from propia")).rows).toEqual([["visible"]]);
  }, 40_000);

  it("si el pedido de corte no llega, lo que corría termina igual con su plazo y el lugar vuelve", async () => {
    // The reads go through a middleman that drops the cut request.
    const proxy = await withoutCancelRequests();
    const cutless = createPostgresMaterializationStore({
      pool: test.db.$client,
      databaseUrl: proxy.url,
      roleSecret,
      readerPoolMax: 1,
      logger: silent,
    });
    try {
      const ws = await newConnectionOf(cutless);
      await cutless.replaceTable({
        ...ws,
        table: "propia",
        columns: [{ name: "dato", type: "text" }],
        rows: [[["visible"]]],
      });
      const session = await cutless.openSession(ws);
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      const cursor = await session.execute(
        { sql: SIN_PLAZO, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 1500 } },
        { signal: controller.signal },
      );
      const pid = (await cursor.next())?.[0]?.[1];
      expect(await backends(pid)).toBe(1);
      const second = cursor.next();
      second.catch(() => {});
      await expect.poll(() => sleeping(pid), { timeout: 5000, interval: 50 }).toBe(true);
      controller.abort(reason);
      await expect(second).rejects.toBe(reason);
      await session.close();
      // The cut request went out and the middleman dropped it.
      await expect.poll(() => proxy.dropped(), { timeout: 5000, interval: 50 }).toBe(1);
      // Nothing is left running in the server without a deadline.
      await expect.poll(() => backends(pid), { timeout: 6000, interval: 200 }).toBe(0);
      // The slot comes back: with a cap of 1, the next read works.
      expect((await queryStore(cutless, ws, "select dato from propia")).rows).toEqual([
        ["visible"],
      ]);
    } finally {
      await cutless.close();
      await proxy.close();
    }
  }, 40_000);

  it("detrás de un intermediario de conexiones, cancelar corta igual lo que corría: el pedido de corte llega antes de que la conexión se cierre", async () => {
    // The reads go through a middleman that only recognizes the cut request of a client still
    // connected: if the connection closes first, it drops it and what was running goes on.
    const pooler = await asConnectionPooler();
    const behind = createPostgresMaterializationStore({
      pool: test.db.$client,
      databaseUrl: pooler.url,
      roleSecret,
      readerPoolMax: 1,
      logger: silent,
    });
    try {
      const ws = await newConnectionOf(behind);
      await behind.replaceTable({
        ...ws,
        table: "propia",
        columns: [{ name: "dato", type: "text" }],
        rows: [[["visible"]]],
      });
      const session = await behind.openSession(ws);
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      // A one-minute deadline and a batch that sleeps 30 seconds: if the process goes away in a few
      // seconds, it is because the cut arrived.
      const cursor = await session.execute(
        { sql: SIN_PLAZO, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 60_000 } },
        { signal: controller.signal },
      );
      const pid = (await cursor.next())?.[0]?.[1];
      expect(await backends(pid)).toBe(1);
      const second = cursor.next();
      second.catch(() => {});
      await expect.poll(() => sleeping(pid), { timeout: 5000, interval: 50 }).toBe(true);
      controller.abort(reason);
      await expect(second).rejects.toBe(reason);
      await session.close();
      await expect.poll(() => backends(pid), { timeout: 5000, interval: 100 }).toBe(0);
      // The middleman recognized the request and passed it: it dropped none.
      expect({ passed: pooler.passed(), refused: pooler.refused() }).toEqual({
        passed: 1,
        refused: 0,
      });
      // The slot comes back, and the next read goes through another database connection: the one
      // that was cut is not used again.
      const next = await queryStore(behind, ws, "select pg_backend_pid(), dato from propia");
      expect(next.rows[0]?.[1]).toBe("visible");
      expect(next.rows[0]?.[0]).not.toBe(pid);
    } finally {
      await behind.close();
      await pooler.close();
    }
  }, 40_000);

  it("una tanda que falla deshace la transacción en seguida, sin esperar a que cierren el cursor", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    try {
      // The first row turns off the idle deadline; the second fails (division by zero).
      const cursor = await session.execute(
        {
          sql: "select set_config('idle_in_transaction_session_timeout', '0', true), pg_backend_pid(), 1 / (2 - g) from generate_series(1, 3) g",
          params: [],
          limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 60_000 },
        },
        live(),
      );
      const pid = (await cursor.next())?.[0]?.[1];
      expect(await sourceFailure(cursor.next())).not.toBeNull();
      const stateOf = async () =>
        (await asOwner("select state from pg_stat_activity where pid = $1", [pid])).rows[0]?.state;
      // Without closing the cursor: the transaction is no longer there, neither aborted nor open.
      await expect.poll(stateOf, { timeout: 3000, interval: 100 }).toBe("idle");
      await cursor.close();
    } finally {
      await session.close();
    }
  }, 20_000);

  it("una consulta que apaga el plazo ocioso no deja su transacción abierta: la base la cierra igual", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    const cursor = await session.execute(
      {
        // Turns off the idle transaction deadline on each row it delivers.
        sql: "select set_config('idle_in_transaction_session_timeout', '0', true), pg_backend_pid(), dato from propia, generate_series(1, 3)",
        params: [],
        limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 1000 },
      },
      live(),
    );
    const first = await cursor.next();
    // The query did run and turned off the deadline inside its transaction.
    expect(first?.[0]?.[0]).toBe("0");
    const pid = first?.[0]?.[1];
    const open = async () =>
      (
        await asOwner(
          "select count(*)::int as n from pg_stat_activity where pid = $1 and state like 'idle in transaction%'",
          [pid],
        )
      ).rows[0]?.n;
    // Whoever reads stays with the first batch and does not come back. The deadline the session
    // promises holds just the same: the database closes the transaction, and the connection with
    // it.
    expect(await open()).toBe(1);
    await expect.poll(open, { timeout: 6000, interval: 200 }).toBe(0);
    await expect.poll(() => backends(pid), { timeout: 6000, interval: 200 }).toBe(0);
    await cursor.close();
    await session.close();
    expect((await queryStore(store, ws, "select dato from propia")).rows).toEqual([["visible"]]);
  }, 40_000);

  it("cerrar la sesión con un llamado en curso no devuelve esa conexión al pool", async () => {
    const ws = await withTable();
    const session = await store.openSession(ws);
    const pid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];
    const running = session.execute(
      {
        sql: "select pg_sleep(30)",
        params: [],
        limits: { maxRows: 10, maxBatchRows: 10, timeoutMs: 60_000 },
      },
      live(),
    );
    running.catch(() => {});
    await expect.poll(() => sleeping(pid), { timeout: 5000, interval: 50 }).toBe(true);
    await session.close();
    const next = await store.openSession(ws);
    try {
      const other = (await queryIn(next, "select pg_backend_pid()")).rows[0]?.[0];
      expect(other).not.toBe(pid);
    } finally {
      await next.close();
    }
    await expect(running).rejects.toBeDefined();
    // What was running was cut in the server: it does not wait for its one-minute deadline.
    await expect.poll(() => backends(pid), { timeout: 5000, interval: 100 }).toBe(0);
  }, 40_000);

  it("no deja nada en la conexión para la sesión que sigue", async () => {
    const ws = await withTable();
    // What is not a read does not even run: preparing, listening, ending the transaction.
    for (const sql of [
      "prepare espia as select 42",
      "listen canal",
      "commit",
      "set default_transaction_read_only = off",
      "do $$ begin perform pg_sleep(0); end $$",
      "lock table propia in access share mode",
      "explain select * from propia",
    ]) {
      expect(await sourceFailure(queryStore(store, ws, sql)), sql).toBe("syntax");
    }
    // What a read changes in its session is undone with its transaction.
    const first = await store.openSession(ws);
    const pid = (await queryIn(first, "select pg_backend_pid()")).rows[0]?.[0];
    await queryIn(first, "select set_config('search_path', 'public', false)");
    await queryIn(first, "select set_config('default_transaction_read_only', 'off', false)");
    await first.close();
    const second = await store.openSession(ws);
    try {
      const state = await queryIn(
        second,
        "select pg_backend_pid(), current_setting('transaction_read_only'), (select count(*) from pg_prepared_statements)::int, dato from propia",
      );
      expect(state.rows).toEqual([[pid, "on", 0, "visible"]]);
    } finally {
      await second.close();
    }
  });

  it("no ve ni toma los candados con que la app se ordena", async () => {
    const ws = await withTable();
    const { role } = await store.placeOf(ws);
    const spy = await store.openSession(ws);
    // Another instance is left halfway through preparing the connection: someone holds its role.
    const blocker = await test.db.$client.connect();
    const fresh = newStore();
    try {
      await blocker.query("begin");
      await blocker.query(`alter role "${role}" connection limit -1`);
      const opening = fresh.openSession(ws);
      opening.catch(() => {});
      await expect
        .poll(
          async () =>
            (
              await asOwner(
                "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like 'alter role%'",
              )
            ).rows[0]?.n,
          { timeout: 5000, interval: 50 },
        )
        .toBe(1);
      // With the app stopped in the middle of its work, the query looks at the database locks.
      const seen = await queryIn(
        spy,
        "select classid::int8, objid::int8 from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())",
      );
      expect(seen.rows).toEqual([]);
      await blocker.query("rollback");
      await (await opening).close();
    } finally {
      await blocker.query("rollback").catch(() => {});
      blocker.release();
      await spy.close();
    }
    // And it does not reach the table with which the app orders itself.
    expect(
      await sourceFailure(queryStore(store, ws, `select * from "${LOAD_SCHEMA}"."${LOCK_TABLE}"`)),
    ).toBe("permission");
  }, 40_000);
});

describe("la comprobación del aislamiento", () => {
  /** A ready connection, with a table, and what is needed to look at it. */
  async function prepared() {
    const ws = await newConnectionOf(store);
    const other = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "propia",
      columns: [{ name: "dato", type: "text" }],
      rows: [[["visible"]]],
    });
    await store.openSession(other).then((session) => session.close());
    const place = await store.placeOf(ws);
    const otherSchema = (await store.placeOf(other)).schema;
    const problems = async () =>
      (
        await isolationProblems(test.db.$client, {
          ...place,
          isOtherStoreSchema: (name) =>
            name.startsWith(STORE_SCHEMA_PREFIX) && name !== place.schema,
        })
      ).map((problem) => problem.kind);
    return { ws, otherSchema, ...place, problems };
  }

  const cases: [
    string,
    (p: { role: string; schema: string; otherSchema: string }) => string,
    string,
    string,
  ][] = [
    [
      "un rol que lee todo",
      ({ role }) => `grant pg_read_all_data to "${role}"`,
      "member_of_role",
      'revoke pg_read_all_data from "$role"',
    ],
    [
      "una tabla de configuración dada a mano",
      ({ role }) => `grant select on public.connection_secret to "${role}"`,
      "reads_outside",
      'revoke select on public.connection_secret from "$role"',
    ],
    [
      "una columna de configuración dada a mano",
      ({ role }) => `grant select (id) on public.connection to "${role}"`,
      "reads_outside",
      'revoke select (id) on public.connection from "$role"',
    ],
    [
      "tablas dadas a todos",
      () => "grant select on public.workspace to public",
      "reads_outside",
      "revoke select on public.workspace from public",
    ],
    [
      "el esquema de otra conexión",
      ({ role, otherSchema }) => `grant usage on schema "${otherSchema}" to "${role}"`,
      "other_store_schema",
      'revoke usage on schema "$other" from "$role"',
    ],
    [
      "crear en un esquema",
      ({ role }) => `grant create on schema public to "${role}"`,
      "schema_create",
      'revoke create on schema public from "$role"',
    ],
    [
      "escribir en sus tablas",
      ({ role, schema }) => `grant insert on "${schema}"."propia" to "${role}"`,
      "writes_inside",
      'revoke insert on "$schema"."propia" from "$role"',
    ],
    [
      "una función que corre como su dueño",
      () =>
        "create function public.mixto_prueba_fuga() returns int language sql security definer as 'select 1'",
      "security_definer",
      "drop function public.mixto_prueba_fuga()",
    ],
    [
      "un atributo de más",
      ({ role }) => `alter role "${role}" createdb`,
      "role_attribute",
      'alter role "$role" nocreatedb',
    ],
  ];

  for (const [title, inject, kind, undo] of cases) {
    it(`encuentra ${title} y el almacén no abre sesiones`, async () => {
      const p = await prepared();
      expect(await p.problems()).toEqual([]);
      await asOwner(inject(p));
      try {
        expect(await p.problems()).toContain(kind);
        // Another instance (or the same, on checking again) opens nothing.
        const fresh = newStore();
        expect(await appFailure(fresh.openSession(p.ws))).toEqual({
          code: "config_invalid",
          reason: "store_not_isolated",
        });
      } finally {
        await asOwner(
          undo
            .replaceAll("$role", p.role)
            .replaceAll("$schema", p.schema)
            .replaceAll("$other", p.otherSchema),
        );
      }
      expect(await p.problems()).toEqual([]);
    });
  }
});

describe("la comprobación de una carga antes de que se vea (ADR 0307)", () => {
  const N = [{ name: "n", type: "integer" }] as const;
  /** The tables of a place and the loads left half done, not those that order the store. */
  const stored = async (ws: StoreOwner) =>
    (
      await asOwner("select tablename from pg_tables where schemaname = any($1) order by 1", [
        [(await store.placeOf(ws)).schema, LOAD_SCHEMA],
      ])
    ).rows
      .map((row) => String(row.tablename))
      .filter((name) => !name.startsWith("mixto_"));

  it("ve la carga y las demás tablas de su lugar, con sus valores, antes que nadie", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({ ...ws, table: "otra", columns: N, rows: [[[7]]] });
    await store.replaceTable({ ...ws, table: "mia", columns: N, rows: [[[1]]] });
    let seen: unknown;
    let read: unknown;
    const loaded = await store.replaceTable({
      ...ws,
      table: "mia",
      columns: [
        { name: "n", type: "integer" },
        { name: "monto", type: "decimal" },
        { name: "dia", type: "date" },
      ],
      rows: [
        [
          [2, "0.10", "2026-02-03"],
          [3, null, null],
        ],
      ],
      check: {
        timeoutMs: 5000,
        run: async ({ from, rowCount, columns, read: ask }) => {
          expect(columns.map((one) => one.name)).toEqual(["n", "monto", "dia"]);
          expect(rowCount).toBe(2);
          seen = await ask(
            `select n, monto, dia, (select n from "otra") as otra from ${from} order by n`,
          );
          read = (await queryStore(store, ws, "select * from mia")).rows;
        },
      },
    });
    expect(seen).toEqual([
      [2, "0.10", "2026-02-03", 7],
      [3, null, null, 7],
    ]);
    expect(read).toEqual([[1]]);
    expect(loaded.rowCount).toBe(2);
    expect((await queryStore(store, ws, "select n from mia order by n")).rows).toEqual([[2], [3]]);
  });

  it("si falla, su error sale tal cual, queda la tabla que había y nada de la carga", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({ ...ws, table: "mia", columns: N, rows: [[[1]]] });
    const before = await stored(ws);
    const reason = new Error("No cuadra");
    let accounted = false;
    await expect(
      store.replaceTable({
        ...ws,
        table: "mia",
        columns: N,
        rows: [[[2]]],
        account: async () => {
          accounted = true;
        },
        check: {
          timeoutMs: 5000,
          run: async () => {
            throw reason;
          },
        },
      }),
    ).rejects.toBe(reason);
    expect(accounted).toBe(false);
    expect((await queryStore(store, ws, "select n from mia")).rows).toEqual([[1]]);
    expect(await stored(ws)).toEqual(before);
  });

  it("solo lee, y cada sentencia tiene su plazo", async () => {
    const ws = await newConnectionOf(store);
    const checkWith = (text: string) =>
      store.replaceTable({
        ...ws,
        table: "mia",
        columns: N,
        rows: [[[2]]],
        check: { timeoutMs: 300, run: async ({ read }) => void (await read(text)) },
      });
    await expect(checkWith("create table colada (n int)")).rejects.toThrow();
    expect(await sourceFailure(checkWith("select pg_sleep(30)"))).toBe("timeout");
    expect(await stored(ws)).toEqual([]);
  }, 20_000);

  it("al cancelar la carga, lo que corría se corta en el servidor y la conexión vuelve", async () => {
    const pool = new Pool({ connectionString: test.url, max: 2 });
    const small = newStore({ pool });
    try {
      const ws = await newConnectionOf(small);
      await small.replaceTable({ ...ws, table: "mia", columns: N, rows: [[[1]]] });
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      const napping = async () =>
        (
          await asOwner(
            "select count(*)::int as n from pg_stat_activity where datname = current_database() and query like '%siesta%' and wait_event = 'PgSleep'",
          )
        ).rows[0]?.n;
      const loading = small.replaceTable({
        ...ws,
        table: "mia",
        columns: N,
        rows: [[[2]]],
        signal: controller.signal,
        // A one-minute deadline: if it ends sooner, it is because it was cut.
        check: {
          timeoutMs: 60_000,
          run: async ({ read }) => void (await read("select pg_sleep(30) as siesta")),
        },
      });
      loading.catch(() => {});
      await expect.poll(napping, { timeout: 5000, interval: 50 }).toBe(1);
      controller.abort(reason);
      await expect(loading).rejects.toBe(reason);
      expect(await napping()).toBe(0);
      // The connection is healthy: it is not discarded, and the store goes on loading with it.
      expect(pool.idleCount).toBe(pool.totalCount);
      await small.replaceTable({ ...ws, table: "mia", columns: N, rows: [[[3]]] });
      expect((await queryStore(small, ws, "select n from mia")).rows).toEqual([[3]]);
    } finally {
      await small.close();
      await pool.end();
    }
  }, 40_000);
});

describe("preparar el almacén", () => {
  it("funciona con una credencial que solo puede crear roles", async () => {
    const { url: ownerUrl } = await limitedOwner(true);
    const pool = new Pool({ connectionString: ownerUrl, max: 2 });
    try {
      const limited = newStore({ pool, databaseUrl: ownerUrl });
      const ws = await newConnectionOf(limited);
      await limited.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1], [2]]],
      });
      expect((await queryStore(limited, ws, "select sum(n) from inventario")).rows).toEqual([
        ["3"],
      ]);
      await limited.close();
    } finally {
      await pool.end();
    }
  });

  it("sin permiso para crear roles, avisa que no está disponible", async () => {
    const { url: ownerUrl } = await limitedOwner(false);
    const pool = new Pool({ connectionString: ownerUrl, max: 2 });
    try {
      const limited = newStore({ pool, databaseUrl: ownerUrl });
      const ws = await newConnectionOf(limited);
      expect(await appFailure(limited.openSession(ws))).toEqual({
        code: "config_invalid",
        reason: "store_unavailable",
        problem: "cannot_create_roles",
      });
      // The warning comes from not being able to create the role, and from nothing earlier: the
      // tables with which the store orders itself belong to this credential (everything before
      // creating the role is permitted to it) and the connection role does not exist.
      const owned = await pool.query<{ n: number }>(
        "select count(*)::int as n from pg_tables where tableowner = current_user",
      );
      expect(owned.rows[0]?.n).toBeGreaterThan(0);
      const { role } = await limited.placeOf(ws);
      const made = await pool.query("select 1 from pg_roles where rolname = $1", [role]);
      expect(made.rowCount).toBe(0);
      await limited.close();
    } finally {
      await pool.end();
    }
  });

  it("vuelve a dar los permisos que pierde una restauración", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "inventario",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[7]]],
    });
    const { schema, role } = await store.placeOf(ws);
    // Without any permission of its own, the role would look orphaned to the test database cleanup
    // of another file, which could delete it right before the store prepares it again (ADR 0053).
    // Its connect permission is not what this test removes and keeps it in view.
    await asOwner(
      `grant connect on database "${String((await asOwner("select current_database() as name")).rows[0]?.name)}" to "${role}"`,
    );
    // What a copy restored without permissions leaves.
    await asOwner(`revoke select on all tables in schema "${schema}" from "${role}"`);
    await asOwner(`revoke usage on schema "${schema}" from "${role}"`);
    // Without permission on its schema, the role does not even find the table.
    expect(await sourceFailure(queryStore(store, ws, "select n from inventario"))).not.toBe(null);
    // The app starts again after restoring.
    const restarted = newStore();
    try {
      expect((await queryStore(restarted, ws, "select n from inventario")).rows).toEqual([[7]]);
    } finally {
      await restarted.close();
    }
  });

  it("si la clave del rol cambió por fuera, la pone de nuevo y entra", async () => {
    const own = newStore();
    try {
      const ws = await newConnectionOf(own);
      await own.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1]]],
      });
      const { role } = await own.placeOf(ws);
      await asOwner(
        `alter role "${role}" password '${scramVerifier("otra-clave-inventada", randomBytes(16))}'`,
      );
      // Two sessions at once: at least one needs a new connection, which enters with the password.
      const [first, second] = await Promise.all([own.openSession(ws), own.openSession(ws)]);
      try {
        expect((await queryIn(first, "select n from inventario")).rows).toEqual([[1]]);
        expect((await queryIn(second, "select n from inventario")).rows).toEqual([[1]]);
      } finally {
        await first.close();
        await second.close();
      }
    } finally {
      await own.close();
    }
  });

  it("dos instancias preparan la misma conexión a la vez sin chocar", async () => {
    const a = newStore();
    const b = newStore();
    try {
      const ws = await newConnectionOf(a);
      const sessions = await Promise.all([a.openSession(ws), b.openSession(ws), a.openSession(ws)]);
      // The three opened, and the two instances left a single place (schema and role) for the
      // connection.
      expect(sessions).toHaveLength(3);
      expect(await b.placeOf(ws)).toEqual(await a.placeOf(ws));
      await Promise.all(sessions.map((session) => session.close()));
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

  it("borrar una conexión quita su esquema y su rol, y nada los vuelve a crear", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "inventario",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1]]],
    });
    const { schema, role } = await store.placeOf(ws);
    const left = async () =>
      (
        await asOwner(
          "select (select count(*) from pg_namespace where nspname = $1)::int as schemas, (select count(*) from pg_roles where rolname = $2)::int as roles",
          [schema, role],
        )
      ).rows[0];
    // Another instance already had it prepared, and keeps in its pool a database connection open
    // with that role.
    const other = newStore();
    await other.openSession(ws).then((session) => session.close());
    await store.dropConnection(ws);
    expect(await left()).toEqual({ schemas: 0, roles: 0 });
    // That database connection stays open until its pool closes it, but it reads nothing any more:
    // the schema does not exist and the role has no permissions. Using it does not create anything
    // again.
    expect(await sourceFailure(queryStore(other, ws, "select n from inventario"))).toBe("syntax");
    expect(await left()).toEqual({ schemas: 0, roles: 0 });
    // An instance that has to prepare it sees the deletion mark and does not create it again.
    expect(await appFailure(newStore().openSession(ws))).toMatchObject({
      code: "not_found",
      reason: "connection_removed",
    });
    expect(
      await appFailure(
        store.replaceTable({
          ...ws,
          table: "inventario",
          columns: [{ name: "n", type: "integer" }],
          rows: [[[2]]],
        }),
      ),
    ).toMatchObject({ code: "not_found" });
    await store.dropTable(ws, "inventario");
    await store.dropConnection(ws);
    expect(await left()).toEqual({ schemas: 0, roles: 0 });
  });

  it("una sesión que se pidió antes del borrado y llega tarde no vuelve a crear nada", async () => {
    const ws = await newConnectionOf(store);
    const { schema, role } = await store.placeOf(ws);
    const waiting = async () =>
      (
        await asOwner(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%for update%'",
        )
      ).rows[0]?.n;
    // Someone holds the store lock. The deletion gets to the row first, and the session preparation
    // (of another instance, which knows nothing) arrives after.
    const holder = await test.db.$client.connect();
    const fresh = newStore();
    try {
      await holder.query("begin");
      await holder.query(
        `insert into "${LOAD_SCHEMA}"."${LOCK_TABLE}" (name) values ('store') on conflict do nothing`,
      );
      await holder.query(
        `select 1 from "${LOAD_SCHEMA}"."${LOCK_TABLE}" where name = 'store' for update`,
      );
      const dropping = store.dropConnection(ws);
      dropping.catch(() => {});
      await expect.poll(waiting, { timeout: 5000, interval: 25 }).toBe(1);
      const opening = fresh.openSession(ws);
      opening.catch(() => {});
      await expect.poll(waiting, { timeout: 5000, interval: 25 }).toBe(2);
      await holder.query("rollback");
      await dropping;
      // The preparation sees the mark the deletion left and creates neither the role nor the
      // schema.
      expect(await appFailure(opening)).toMatchObject({
        code: "not_found",
        reason: "connection_removed",
      });
    } finally {
      await holder.query("rollback").catch(() => {});
      holder.release();
    }
    const left = await asOwner(
      "select (select count(*) from pg_namespace where nspname = $1)::int as schemas, (select count(*) from pg_roles where rolname = $2)::int as roles",
      [schema, role],
    );
    expect(left.rows[0]).toEqual({ schemas: 0, roles: 0 });
  }, 30_000);
});

describe("la sesión del almacén con el motor de consultas", () => {
  it("corre una consulta con valores y respeta los límites", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "inventario",
      columns: [
        { name: "nombre", type: "text" },
        { name: "unidades", type: "integer" },
      ],
      rows: [
        [
          ["Mate", 12],
          ["Bombilla", 4],
          ["Termo", 30],
        ],
      ],
    });
    const session = await store.openSession(ws);
    try {
      const result = await executeQuery({
        session,
        capabilities: store.capabilities,
        query: {
          sql: "select nombre, unidades from inventario where unidades > $1 order by unidades",
          params: [{ name: "p1", type: "integer", value: 10 }],
        },
        limits: { maxRows: 1, timeoutMs: 10_000, maxResultBytes: 1_000_000, maxBytesRead: 1e9 },
        // Without a policy: the result comes out whole.
        access: null,
      });
      expect(result.rows).toEqual([["Mate", 12]]);
      expect(result.truncated).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("los parámetros van con el tipo que declara su dialecto: 9 es menor que 10", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "inventario",
      columns: [{ name: "nombre", type: "text" }],
      rows: [[["Mate"], ["Termo"]]],
    });
    const session = await store.openSession(ws);
    const compare = async (a: number, b: number, typed: boolean) => {
      const params: QueryParam[] = [
        { name: "p1", type: "integer", value: a },
        { name: "p2", type: "integer", value: b },
      ];
      const [left, right] = params.map((param, index) =>
        placeholder(store.dialect, index + 1, param, { typed }),
      );
      const result = await executeQuery({
        session,
        capabilities: store.capabilities,
        query: { sql: `select nombre from inventario where ${left} < ${right}`, params },
        limits: { maxRows: 10, timeoutMs: 10_000, maxResultBytes: 1_000_000, maxBytesRead: 1e9 },
        access: null,
      });
      return result.rows.length;
    };
    try {
      expect(placeholder(store.dialect, 1, { name: "p1", type: "integer", value: 9 })).toBe(
        "CAST($1 AS bigint)",
      );
      expect(await compare(9, 10, true)).toBe(2);
      expect(await compare(10, 9, true)).toBe(0);
      // With the mark alone the store compares them as texts: "9" is not less than "10".
      expect(await compare(9, 10, false)).toBe(0);
    } finally {
      await session.close();
    }
  });

  it("lee los textos como declara su dialecto, aunque la base los lea al revés", async () => {
    const ws = await newConnectionOf(store);
    await store.replaceTable({
      ...ws,
      table: "rutas",
      columns: [{ name: "ruta", type: "text" }],
      rows: [[["c:\\"], ["otra"]]],
    });
    const database = new URL(test.url).pathname.slice(1);
    // The whole database, with the backslash as escape inside a text.
    await asOwner(`alter database "${database}" set standard_conforming_strings = off`);
    // A new store: its connections are opened after the change.
    const fresh = newStore();
    try {
      const session = await fresh.openSession(ws);
      try {
        const result = await executeQuery({
          session,
          capabilities: fresh.capabilities,
          // The text ends in a backslash. If the slash escaped, the quote would not close it and
          // the query would be an error.
          query: { sql: "select ruta from rutas where ruta = 'c:\\'", params: [] },
          limits: { maxRows: 10, timeoutMs: 10_000, maxResultBytes: 1_000_000, maxBytesRead: 1e9 },
          access: null,
        });
        expect(result.rows).toEqual([["c:\\"]]);
      } finally {
        await session.close();
      }
    } finally {
      await asOwner(`alter database "${database}" reset standard_conforming_strings`);
    }
  });

  it("lo que una lectura cambia con `set_config` no llega a la lectura siguiente", async () => {
    const ws = await newConnectionOf(store);
    const session = await store.openSession(ws);
    const read = (sql: string) =>
      executeQuery({
        session,
        capabilities: store.capabilities,
        query: { sql, params: [] },
        limits: { maxRows: 10, timeoutMs: 10_000, maxResultBytes: 1_000_000, maxBytesRead: 1e9 },
        access: null,
      });
    try {
      // A read may call `set_config`, also "for the whole session".
      const changed = await read(
        "select set_config('standard_conforming_strings', 'off', false) as valor",
      );
      expect(changed.rows).toEqual([["off"]]);
      // The read transaction is undone on finishing, and the change goes with it.
      const after = await read("select current_setting('standard_conforming_strings') as valor");
      expect(after.rows).toEqual([["on"]]);
      expect((await read("select 'c:\\' as ruta")).rows).toEqual([["c:\\"]]);
    } finally {
      await session.close();
    }
  });

  it("una consulta que se pasa de su plazo se corta", async () => {
    const ws = await newConnectionOf(store);
    const session = await store.openSession(ws);
    try {
      const slow = session.execute(
        {
          sql: "select pg_sleep(5)",
          params: [],
          limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 200 },
        },
        { signal: new AbortController().signal },
      );
      expect(await sourceFailure(slow)).toBe("timeout");
    } finally {
      await session.close();
    }
  });

  it("cancelar suelta la conexión, corta lo que corría y el almacén sigue andando", async () => {
    const ws = await newConnectionOf(store);
    const { role } = await store.placeOf(ws);
    const session = await store.openSession(ws);
    const controller = new AbortController();
    const reason = new Error("Stopped by the test");
    setTimeout(() => controller.abort(reason), 100);
    const started = Date.now();
    await expect(
      session.execute(
        {
          sql: "select pg_sleep(60)",
          params: [],
          limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 120_000 },
        },
        { signal: controller.signal },
      ),
    ).rejects.toBe(reason);
    expect(Date.now() - started).toBeLessThan(2000);
    await session.close();
    expect((await queryStore(store, ws, "select 1 as uno")).rows).toEqual([[1]]);
    // The `pg_sleep` was cut in the server: no connection of the role is still running something.
    const running = async () =>
      (
        await asOwner(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and usename = $1 and state = 'active'",
          [role],
        )
      ).rows[0]?.n;
    await expect.poll(running, { timeout: 5000, interval: 100 }).toBe(0);
  }, 30_000);
});

describe("nombres propios de Postgres", () => {
  it("rechaza tablas que empiezan con pg_ y columnas de sistema", async () => {
    const ws = await newConnectionOf(store);
    expect(
      await appFailure(
        store.replaceTable({
          ...ws,
          table: "pg_class",
          columns: [{ name: "n", type: "integer" }],
          rows: [],
        }),
      ),
    ).toMatchObject({ reason: "invalid_table_name", problem: "reserved" });
    expect(
      await appFailure(
        store.replaceTable({
          ...ws,
          table: "t",
          columns: [{ name: "xmin", type: "integer" }],
          rows: [],
        }),
      ),
    ).toMatchObject({ reason: "invalid_columns", problem: "reserved", column: 0 });
  });

  it("el error de la fuente no repite valores en su mensaje público", async () => {
    const ws = await newConnectionOf(store);
    try {
      await store.replaceTable({
        ...ws,
        table: "t",
        columns: [{ name: "n", type: "integer" }],
        rows: [[["123456789012345678901234567890"]]],
      });
      expect.unreachable();
    } catch (error) {
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(error instanceof Error ? error.message : "").not.toContain("1234567890");
    }
  });

  it("tampoco el detalle del error repite el valor que la base no aceptó", async () => {
    // The database message brings the value between quotes. The detail is saved in the table's
    // account and travels to whoever loaded: it carries the class of the failure, not the value.
    const ws = await newConnectionOf(store);
    const failure = await store
      .replaceTable({
        ...ws,
        table: "t",
        columns: [{ name: "n", type: "integer" }],
        rows: [[["123456789012345678901234567890"]]],
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(sourceErrorClass(failure)).toBe("configuration");
    const data = toSourceErrorData(failure);
    expect(JSON.stringify(data)).not.toContain("1234567890");
    expect(data?.sourceMessage).toBe(
      "the store rejected a value: a number is out of range (22003)",
    );
  });
});

describe("tope compartido de conexiones de lectura", () => {
  async function readerConnectionsOf(roleNames: readonly string[]): Promise<number> {
    const result = await test.db.$client.query<{ count: string }>(
      `select count(*)::text as count
       from pg_stat_activity
       where datname = current_database()
         and application_name = 'mixto-materialization-reader'
         and usename = any($1::text[])`,
      [roleNames],
    );
    return Number(result.rows[0]?.count ?? "0");
  }

  it("consultar muchas conexiones seguidas, del mismo espacio y de otros, no pasa del tope del almacén", async () => {
    const bounded = newStore({ readerPoolMax: 3 });
    try {
      // Each connection has its role: five of one same workspace and five of different workspaces.
      const shared = randomUUID();
      const owners: StoreOwner[] = [];
      const roleNames: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const owner = await newConnectionOf(bounded, i < 5 ? shared : randomUUID());
        owners.push(owner);
        roleNames.push((await bounded.placeOf(owner)).role);
      }
      expect(new Set(roleNames).size).toBe(10);

      for (const [index, owner] of owners.entries()) {
        const res = await queryStore(bounded, owner, `select ${index + 1} as n`);
        expect(res.rows).toEqual([[index + 1]]);
        // Without a global cap, each role left its pool open and by the tenth there were 10
        // connections.
        expect(await readerConnectionsOf(roleNames)).toBeLessThanOrEqual(3);
      }
    } finally {
      await bounded.close();
    }
  });

  it("cancelar varias lecturas largas con el tope en 2 deja, al rato, no más conexiones de lectura que el tope", async () => {
    const bounded = newStore({ readerPoolMax: 2 });
    try {
      const shared = randomUUID();
      const owners = [
        await newConnectionOf(bounded, shared),
        await newConnectionOf(bounded, shared),
      ];
      const roleNames = await Promise.all(
        owners.map(async (owner) => (await bounded.placeOf(owner)).role),
      );
      // What runs is the cursor's `fetch`: what it waits on is looked at, not the text.
      const sleepingOf = async (pid: unknown) =>
        (
          await asOwner(
            "select count(*)::int as n from pg_stat_activity where pid = $1 and state = 'active' and wait_event = 'PgSleep'",
            [pid],
          )
        ).rows[0]?.n === 1;
      // Six two-minute reads, with a cap of five, canceled one after another once they are already
      // running in the server. No deadline is met during the test.
      for (let round = 0; round < 6; round += 1) {
        const owner = owners[round % owners.length];
        if (owner === undefined) throw new Error("No connection for this round");
        const session = await bounded.openSession(owner);
        const pid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];
        const controller = new AbortController();
        const reason = new Error("Stopped by the test");
        const running = session.execute(
          {
            sql: "select pg_sleep(120)",
            params: [],
            limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 300_000 },
          },
          { signal: controller.signal },
        );
        running.catch(() => {});
        await expect.poll(() => sleepingOf(pid), { timeout: 5000, interval: 50 }).toBe(true);
        controller.abort(reason);
        await expect(running).rejects.toBe(reason);
        await session.close();
      }
      // After a while, the server has no more read connections than the cap, and none sleeps.
      await expect
        .poll(() => readerConnectionsOf(roleNames), { timeout: 10_000, interval: 100 })
        .toBeLessThanOrEqual(2);
      const asleep = async () =>
        (
          await asOwner(
            "select count(*)::int as n from pg_stat_activity where usename = any($1::text[]) and wait_event = 'PgSleep'",
            [roleNames],
          )
        ).rows[0]?.n;
      await expect.poll(asleep, { timeout: 10_000, interval: 100 }).toBe(0);
    } finally {
      await bounded.close();
    }
  }, 60_000);

  it("cuando el tope está lleno, otra sesión espera su turno y cancelar mientras espera no filtra lugares", async () => {
    const bounded = newStore({ readerPoolMax: 2 });
    try {
      // The four connections are of the same workspace: the cap is one for all roles.
      const shared = randomUUID();
      const wsA = await newConnectionOf(bounded, shared);
      const wsB = await newConnectionOf(bounded, shared);
      const wsC = await newConnectionOf(bounded, shared);
      const wsD = await newConnectionOf(bounded, shared);
      const roleNames = await Promise.all(
        [wsA, wsB, wsC, wsD].map(async (ws) => (await bounded.placeOf(ws)).role),
      );

      const first = await bounded.openSession(wsA);
      const second = await bounded.openSession(wsB);
      try {
        expect(await readerConnectionsOf(roleNames)).toBe(2);

        const controller = new AbortController();
        const reason = new Error("cancelado-esperando");
        const cancelled = bounded.openSession(wsD, { signal: controller.signal });
        controller.abort(reason);
        await expect(cancelled).rejects.toBe(reason);

        let thirdReady = false;
        const waiting = bounded.openSession(wsC).then((session) => {
          thirdReady = true;
          return session;
        });

        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(thirdReady).toBe(false);
        expect(await readerConnectionsOf(roleNames)).toBe(2);

        await first.close();
        const third = await waiting;
        try {
          expect(thirdReady).toBe(true);
          expect(await readerConnectionsOf(roleNames)).toBeLessThanOrEqual(2);
          const cursor = await third.execute(
            {
              sql: "select 42 as valor",
              params: [],
              limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 5000 },
            },
            { signal: new AbortController().signal },
          );
          const batch = await cursor.next();
          await cursor.close();
          expect(batch).toEqual([[42]]);
        } finally {
          await third.close();
        }
      } finally {
        await first.close();
        await second.close();
      }
    } finally {
      await bounded.close();
    }
  });
});

describe("un instante en el borde del calendario, con otra zona de la sesión", () => {
  const ZONES = [
    "UTC",
    "Asia/Tokyo",
    "America/Santiago",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "America/St_Johns",
    "Europe/Amsterdam",
    "Pacific/Kiritimati",
    "Etc/GMT+12",
    "Etc/GMT-14",
  ] as const;
  const INSTANTS = [
    ["0001-01-01 00:00:00+00", "0001-01-01T00:00:00Z"],
    ["0001-01-01 12:00:00.5+00", "0001-01-01T12:00:00.5Z"],
    ["0001-01-01 23:59:59+00", "0001-01-01T23:59:59Z"],
    ["9999-12-31 00:00:00+00", "9999-12-31T00:00:00Z"],
    ["9999-12-31 23:00:00+00", "9999-12-31T23:00:00Z"],
    ["9999-12-31 23:59:59.999999+00", "9999-12-31T23:59:59.999999Z"],
  ] as const;

  for (const zone of ZONES) {
    it(`llega con su valor con la zona ${zone}`, async () => {
      const owner = await newConnectionOf(store);
      for (const [literal, expected] of INSTANTS) {
        const { rows } = await queryStore(
          store,
          owner,
          `select timestamptz '${literal}' as t, set_config('timezone', '${zone}', true)`,
        );
        expect(rows[0]?.[0], `${literal} en ${zone}`).toBe(expected);
      }
    });
  }

  it("lo que de verdad cae fuera del rango sigue llegando nulo", async () => {
    const owner = await newConnectionOf(store);
    for (const literal of ["10000-01-01 00:00:00+00", "0001-12-31 23:59:59 BC"]) {
      for (const zone of ["UTC", "Asia/Tokyo", "America/Santiago"]) {
        const { rows } = await queryStore(
          store,
          owner,
          `select timestamptz '${literal}' as t, set_config('timezone', '${zone}', true)`,
        );
        expect(rows[0]?.[0], `${literal} en ${zone}`).toBeNull();
      }
    }
  });
});

describe("el redondeo del borde del calendario al cargar", () => {
  const LAST = "9999-12-31T23:59:59.999999";

  it("lo que la séptima cifra redondea hacia el año 10000 se rechaza con error que se ve, y nada vuelve nulo", async () => {
    const owner = await newConnectionOf(store);
    for (const value of [`${LAST}5Z`, `${LAST}9Z`, `${LAST}5`, `${LAST}501Z`, `${LAST}999Z`]) {
      const form = value.endsWith("Z") ? "instant" : "local";
      const failure = await sourceFailure(
        store.replaceTable({
          ...owner,
          table: "bordes",
          columns: [{ name: "t", type: "datetime" }],
          rows: [[[value]]],
        }),
      );
      expect(failure, `${value} (${form})`).toBe("configuration");
    }
  });

  it("lo que no cruza el borde se guarda y vuelve con su valor", async () => {
    const owner = await newConnectionOf(store);
    for (const [value, expected] of [
      [`${LAST}4Z`, `${LAST}Z`],
      [`${LAST}Z`, `${LAST}Z`],
      ["9999-12-31T23:59:59Z", "9999-12-31T23:59:59Z"],
      ["9999-12-31T23:59:59.9999Z", "9999-12-31T23:59:59.9999Z"],
    ] as const) {
      await store.replaceTable({
        ...owner,
        table: "bordes",
        columns: [{ name: "t", type: "datetime" }],
        rows: [[[value]]],
      });
      const { rows } = await queryStore(store, owner, 'select t from "bordes"');
      expect(rows, value).toEqual([[expected]]);
    }
  });

  it("el redondeo de `time` en el borde del día llega como el fin del día, no nulo", async () => {
    const owner = await newConnectionOf(store);
    await store.replaceTable({
      ...owner,
      table: "horas",
      columns: [{ name: "h", type: "time" }],
      rows: [[["23:59:59.9999995"], ["23:59:59.999999999"]]],
    });
    const { rows } = await queryStore(store, owner, 'select h from "horas"');
    expect(rows).toEqual([["24:00:00"], ["24:00:00"]]);
  });
});
