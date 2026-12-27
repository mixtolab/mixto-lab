/**
 * El almacén de materialización en Postgres. Además de la suite que cumple toda implementación,
 * lo propio de esta: que el rol de lectura de una conexión no llega a nada fuera de sus tablas
 * (la condición de terminada de la tarea 16), tampoco a las de otra conexión del mismo espacio
 * (la de otro cambio, ADR 0064), que la app lo prepara sola con o sin superusuario, y que se recupera
 * de una restauración o de una clave cambiada.
 *
 * Los datos y las claves son inventados.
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
/** Los roles que crean las pruebas: son de todo el servidor y se borran al final. */
const roles = new Set<string>();
const stores: PostgresMaterializationStore[] = [];
const extraDatabases: TestDatabase[] = [];
let sharedExtra: Promise<TestDatabase> | undefined;
let sharedOwner: Promise<{ name: string; password: string }> | undefined;

/**
 * La base sin migrar donde las dos pruebas de "preparar el almacén" dan permisos a un dueño de
 * poco alcance. Es una sola para las dos: crear y borrar una base cuesta, con el servidor
 * cargado, entre uno y cinco segundos de los 30 que tiene el gancho final.
 */
function extraDatabase(): Promise<TestDatabase> {
  sharedExtra ??= createTestDatabase({ migrate: false }).then((created) => {
    extraDatabases.push(created);
    return created;
  });
  return sharedExtra;
}

/**
 * El dueño de poco alcance de esa base, con o sin permiso para crear roles, y la dirección de la
 * base con él. Es el mismo para las dos pruebas, a propósito: las tablas con
 * que el almacén se ordena son de quien las creó, y otro dueño en la misma base recibe "permiso
 * denegado" sobre ellas antes de llegar a crear el rol. Con dos dueños, la prueba de "sin permiso
 * para crear roles" pasaba por ese otro motivo y ya no miraba la creación del rol. Cada prueba
 * deja el permiso como lo necesita, así que no dependen del orden.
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

/** Una conexión nueva: de ese espacio, o de uno nuevo si no se dice. */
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

/** Una consulta como superusuario en la base de prueba. */
const asOwner = (text: string, values: unknown[] = []) => test.db.$client.query(text, values);

/** El código del pedido de corte en el protocolo de Postgres. */
const CANCEL_REQUEST_CODE = 80_877_102;

/**
 * Un intermediario TCP delante de la base de prueba que deja pasar todo menos el pedido de corte:
 * lo recibe y cierra sin pasarlo, como una red o un intermediario que lo pierde. Devuelve la
 * dirección de la base a través de él y cuántos pedidos de corte tiró.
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
      // El primer paquete dice su largo y su código en los primeros 8 bytes.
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
 * Un intermediario delante de la base de prueba que trata el pedido de corte como lo trata un
 * intermediario de conexiones: lo reconoce por la clave que el cliente recibió al entrar, y lo
 * pasa solo si ese cliente sigue conectado. El de un cliente que ya cerró lo tira sin avisar.
 * Devuelve la dirección de la base a través de él, y cuántos pedidos pasó y cuántos tiró.
 */
async function asConnectionPooler(): Promise<{
  url: string;
  passed: () => number;
  refused: () => number;
  close: () => Promise<void>;
}> {
  const target = new URL(test.url);
  const sockets = new Set<Socket>();
  /** El proceso y la clave de cada cliente que sigue conectado. */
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
      // El primer paquete dice su largo y su código en los primeros 8 bytes; el de corte trae
      // además el proceso y la clave.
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
        // Cierra de este lado cuando la base ya lo atendió.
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
        // Entre lo que la base contesta al entrar viene la clave de corte (el mensaje `K`): cada
        // mensaje trae un byte con su clase y cuatro con su largo.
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
      // Un cliente que cerró ya no es de nadie: su pedido de corte no se reconoce más.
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

/** La dirección de la base de prueba con otro usuario y otra clave. */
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
  // Los roles se borran de a uno, cada uno por su cuenta, y todos en una sola ida y vuelta: son
  // más de cien y, una por una, cada ida y vuelta contaba contra el plazo del gancho cuando el
  // servidor está cargado. Un rol que no se puede borrar no deja a los demás (en una sola
  // sentencia `drop role a, b, c` no se borraba ninguno); se dice al final cuál falló y por qué
  //.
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

    // Todo lo que hay en la base fuera de su esquema y del catálogo del sistema.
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
      // Control: lo suyo lo lee, con y sin el nombre del esquema.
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
    // Dos conexiones de archivos del mismo espacio (la reproducción): A tiene "ventas".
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

    // Con el nombre suelto, la tabla de A no está en el esquema de B: la base no la encuentra.
    const loose = await failure(queryStore(store, b, "select sum(monto) from ventas"));
    expect(sourceErrorClass(loose)).toBe("syntax");
    expect(toSourceErrorData(loose)?.sourceMessage).toContain("does not exist");
    expect(isStoreMissingTable(loose)).toBe(true);
    // Con el esquema de A, la base la encuentra y le niega el permiso al rol de B.
    const qualified = await failure(
      queryStore(store, b, `select sum(monto) from "${placeA.schema}"."ventas"`),
    );
    expect(sourceErrorClass(qualified)).toBe("permission");
    expect(toSourceErrorData(qualified)?.sourceMessage).toContain("permission denied");
    expect(isStoreMissingTable(qualified)).toBe(false);
    // Lo niega la base, no el texto de la consulta: el rol de B no tiene nada sobre lo de A.
    const privileges = await asOwner(
      `select has_schema_privilege($1, $2, 'USAGE') as usage,
              has_table_privilege($1, format('%I.%I', $2::text, 'ventas'), 'SELECT') as reads`,
      [placeB.role, placeA.schema],
    );
    expect(privileges.rows[0]).toEqual({ usage: false, reads: false });

    // Cada una sigue leyendo lo suyo.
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
      // Volver al rol de la conexión dentro de la misma sentencia: no hay a qué volver.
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
      // Los archivos del servidor y los objetos grandes.
      ["select pg_read_file('postgresql.conf')", "permission"],
      ["select pg_read_binary_file('PG_VERSION')", "permission"],
      ["select pg_ls_dir('.')", "permission"],
      ["select lo_import('/etc/hosts')", "permission"],
      ["select lo_export(1, '/tmp/mixto-prueba')", "permission"],
      ["select lo_from_bytea(0, 'dato')", "permission"],
      ["select * from pg_largeobject", "permission"],
      // Las tablas de configuración, con otras formas de nombrarlas.
      ["table public.connection_secret", "permission"],
      ['select * from "public" . "connection_secret" /* ; */ -- ;', "permission"],
      ["select * from PUBLIC.Connection_Secret", "permission"],
      ["select count(*) from public.connection_secret", "permission"],
      ["select 1 from public.connection_secret limit 0", "permission"],
      ["select nextval('drizzle.__drizzle_migrations_id_seq')", "permission"],
      ["select * from pg_toast.pg_toast_2619", "permission"],
      // Lo de otra conexión del mismo espacio, lo de otro espacio y las cargas a medias.
      [`select * from "${neighborSchema}"."vecina"`, "permission"],
      [`table "${neighborSchema}".vecina`, "permission"],
      [
        `select set_config('search_path', '${neighborSchema}', true), (select count(*) from "${neighborSchema}".vecina)`,
        "permission",
      ],
      [`select * from "${otherSchema}"."ajena"`, "permission"],
      [`select pg_relation_size('"${otherSchema}"."ajena"')`, "permission"],
      [`select * from "${LOAD_SCHEMA}"."l_0"`, "permission"],
      // Escribir, o salir del solo lectura.
      ["select set_config('transaction_read_only', 'off', true)", "permission"],
      ["select * from propia for update", "permission"],
      // Lo que no es una lectura no corre: va dentro de un cursor.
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
      // Dos sentencias en una no se aceptan, tampoco escondidas tras un comentario.
      ["reset role; select * from public.connection_secret", "syntax"],
      ["select 1; commit; table public.connection_secret", "syntax"],
      ["select 1 -- \n; table public.connection_secret", "syntax"],
      ["select $$;$$; table public.connection_secret", "syntax"],
    ];
    for (const [sql, expected] of attempts) {
      expect(await sourceFailure(queryStore(store, ws, sql)), sql).toBe(expected);
    }
    // Después de todo eso, lo demás sigue andando.
    expect((await queryStore(store, ws, "select dato from propia")).rows).toEqual([["visible"]]);
    // La clave del rol nunca se ve desde el catálogo.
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
    // Control negativo: si la base dejara entrar sin clave, las pruebas no probarían la clave.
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
    // Control: esta es la clave. Con ella se entra por fuera de la app.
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
    // 1. Una consulta que falla.
    await failing(queryStore(own, ws, "select * from public.connection_secret"));
    await own.close();
    // 2. El rol deja de estar aislado: el almacén no abre y lo anota.
    await asOwner(`alter role "${role}" createdb`);
    try {
      await failing(listening().openSession(ws));
    } finally {
      await asOwner(`alter role "${role}" nocreatedb`);
    }
    // 3. La clave cambió por fuera y no se puede poner de nuevo: alguien tiene tomado el rol.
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

    // Tampoco está en ninguna tabla de la app: solo la base guarda su verificador.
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
   * Cierto si ese proceso está durmiendo dentro de una consulta. Se mira lo que espera y no el
   * texto: lo que corre es el `fetch` del cursor, no la consulta.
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

  // La consulta quita su plazo en la primera fila y se queda durmiendo en la segunda tanda.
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
    // Un plazo de un minuto y una tanda que duerme 30 segundos: si el proceso se va en unos
    // segundos, es porque se cortó, no porque se cumplió algún plazo.
    const cursor = await session.execute(
      { sql: SIN_PLAZO, params: [], limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 60_000 } },
      { signal: controller.signal },
    );
    const pid = (await cursor.next())?.[0]?.[1];
    expect(await backends(pid)).toBe(1);
    const second = cursor.next();
    second.catch(() => {});
    await expect.poll(() => sleeping(pid), { timeout: 5000, interval: 50 }).toBe(true);
    // Quien llamó deja de esperar: la sesión suelta la conexión y le pide al servidor que corte.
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
    // Quien lee se queda con la primera tanda y no vuelve: la transacción sigue abierta, con
    // la tabla tomada, hasta que la base la cierra sola al cumplirse el plazo.
    expect(await open()).toBe(1);
    await expect.poll(open, { timeout: 6000, interval: 200 }).toBe(0);
    await cursor.close();
    await session.close();
    // Y el almacén sigue andando.
    expect((await queryStore(store, ws, "select dato from propia")).rows).toEqual([["visible"]]);
  }, 40_000);

  it("si el pedido de corte no llega, lo que corría termina igual con su plazo y el lugar vuelve", async () => {
    // Las lecturas pasan por un intermediario que tira el pedido de corte.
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
      // El pedido de corte salió y el intermediario lo tiró.
      await expect.poll(() => proxy.dropped(), { timeout: 5000, interval: 50 }).toBe(1);
      // En el servidor no queda nada corriendo sin plazo.
      await expect.poll(() => backends(pid), { timeout: 6000, interval: 200 }).toBe(0);
      // El lugar vuelve: con tope 1, la lectura siguiente anda.
      expect((await queryStore(cutless, ws, "select dato from propia")).rows).toEqual([
        ["visible"],
      ]);
    } finally {
      await cutless.close();
      await proxy.close();
    }
  }, 40_000);

  it("detrás de un intermediario de conexiones, cancelar corta igual lo que corría: el pedido de corte llega antes de que la conexión se cierre", async () => {
    // Las lecturas pasan por un intermediario que solo reconoce el pedido de corte de un cliente
    // que sigue conectado: si la conexión se cierra primero, lo tira y lo que corría sigue.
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
      // Un plazo de un minuto y una tanda que duerme 30 segundos: si el proceso se va en unos
      // segundos, es porque el corte llegó.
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
      // El intermediario reconoció el pedido y lo pasó: no tiró ninguno.
      expect({ passed: pooler.passed(), refused: pooler.refused() }).toEqual({
        passed: 1,
        refused: 0,
      });
      // El lugar vuelve, y la lectura siguiente va por otra conexión de la base: la que se cortó
      // no se usa más.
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
      // La primera fila apaga el plazo ocioso; la segunda falla (división por cero).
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
      // Sin cerrar el cursor: la transacción ya no está, ni abortada ni abierta.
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
        // Apaga el plazo de la transacción ociosa en cada fila que entrega.
        sql: "select set_config('idle_in_transaction_session_timeout', '0', true), pg_backend_pid(), dato from propia, generate_series(1, 3)",
        params: [],
        limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 1000 },
      },
      live(),
    );
    const first = await cursor.next();
    // La consulta sí corrió y apagó el plazo dentro de su transacción.
    expect(first?.[0]?.[0]).toBe("0");
    const pid = first?.[0]?.[1];
    const open = async () =>
      (
        await asOwner(
          "select count(*)::int as n from pg_stat_activity where pid = $1 and state like 'idle in transaction%'",
          [pid],
        )
      ).rows[0]?.n;
    // Quien lee se queda con la primera tanda y no vuelve. El plazo que la sesión promete vale
    // igual: la base cierra la transacción, y la conexión con ella.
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
    // Lo que corría se cortó en el servidor: no espera a su plazo de un minuto.
    await expect.poll(() => backends(pid), { timeout: 5000, interval: 100 }).toBe(0);
  }, 40_000);

  it("no deja nada en la conexión para la sesión que sigue", async () => {
    const ws = await withTable();
    // Lo que no es una lectura ni siquiera corre: preparar, escuchar, terminar la transacción.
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
    // Lo que una lectura cambia en su sesión se deshace con su transacción.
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
    // Otra instancia se queda a medio preparar la conexión: alguien tiene tomado su rol.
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
      // Con la app detenida en medio de su trabajo, la consulta mira los candados de la base.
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
    // Y la tabla con que la app se ordena no la alcanza.
    expect(
      await sourceFailure(queryStore(store, ws, `select * from "${LOAD_SCHEMA}"."${LOCK_TABLE}"`)),
    ).toBe("permission");
  }, 40_000);
});

describe("la comprobación del aislamiento", () => {
  /** Una conexión lista, con una tabla, y lo que hace falta para mirarla. */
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
        // Otra instancia (o la misma, al volver a comprobar) no abre nada.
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
      // El aviso sale de no poder crear el rol, y de nada anterior: las tablas con que el almacén
      // se ordena son de esta credencial (todo lo que va antes de crear el rol le está permitido)
      // y el rol de la conexión no existe.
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
    // Sin ningún permiso suyo, el rol se vería huérfano para la limpieza de bases de prueba de
    // otro archivo, que podría borrarlo justo antes de que el almacén lo vuelva a preparar
    // (ADR 0053). Su permiso de conexión no es lo que esta prueba quita y lo mantiene a la vista.
    await asOwner(
      `grant connect on database "${String((await asOwner("select current_database() as name")).rows[0]?.name)}" to "${role}"`,
    );
    // Lo que deja una copia restaurada sin permisos.
    await asOwner(`revoke select on all tables in schema "${schema}" from "${role}"`);
    await asOwner(`revoke usage on schema "${schema}" from "${role}"`);
    // Sin permiso sobre su esquema, el rol ni siquiera encuentra la tabla.
    expect(await sourceFailure(queryStore(store, ws, "select n from inventario"))).not.toBe(null);
    // La app arranca de nuevo después de restaurar.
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
      // Dos sesiones a la vez: al menos una necesita una conexión nueva, que entra con la clave.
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
      // Las tres abrieron, y las dos instancias dejaron un solo lugar (esquema y rol) para la conexión.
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
    // Otra instancia ya la tenía preparada, y guarda en su pool una conexión de la base abierta
    // con ese rol.
    const other = newStore();
    await other.openSession(ws).then((session) => session.close());
    await store.dropConnection(ws);
    expect(await left()).toEqual({ schemas: 0, roles: 0 });
    // Esa conexión de la base sigue abierta hasta que su pool la cierra, pero ya no lee nada: el
    // esquema no existe y el rol no tiene permisos. Usarla no vuelve a crear nada.
    expect(await sourceFailure(queryStore(other, ws, "select n from inventario"))).toBe("syntax");
    expect(await left()).toEqual({ schemas: 0, roles: 0 });
    // Una instancia que tiene que prepararla ve la marca del borrado y no la vuelve a crear.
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
    // Alguien tiene tomado el candado del almacén. El borrado llega primero a la fila, y la
    // preparación de la sesión (de otra instancia, que no sabe nada) llega después.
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
      // La preparación ve la marca que dejó el borrado y no crea el rol ni el esquema.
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
        // Sin política: el resultado sale entero.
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
      // Con la marca sola el almacén los compara como textos: "9" no es menor que "10".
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
    // La base entera, con la barra invertida como escape dentro de un texto.
    await asOwner(`alter database "${database}" set standard_conforming_strings = off`);
    // Un almacén nuevo: sus conexiones se abren después del cambio.
    const fresh = newStore();
    try {
      const session = await fresh.openSession(ws);
      try {
        const result = await executeQuery({
          session,
          capabilities: fresh.capabilities,
          // El texto termina en una barra invertida. Si la barra escapara, la comilla no lo
          // cerraría y la consulta sería un error.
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
      // Una lectura puede llamar a `set_config`, también "para toda la sesión".
      const changed = await read(
        "select set_config('standard_conforming_strings', 'off', false) as valor",
      );
      expect(changed.rows).toEqual([["off"]]);
      // La transacción de la lectura se deshace al terminar, y el cambio se va con ella.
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
    // El `pg_sleep` se cortó en el servidor: ninguna conexión del rol sigue corriendo algo.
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
    // El mensaje de la base trae el valor entre comillas. El detalle se guarda en la cuenta de
    // la tabla y viaja a quien cargó: lleva la clase de la falla, no el valor.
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
      // Cada conexión tiene su rol: cinco de un mismo espacio y cinco de espacios distintos.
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
        // Sin tope global, cada rol dejaba su pool abierto y a la décima había 10 conexiones.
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
      // Lo que corre es el `fetch` del cursor: se mira lo que espera, no el texto.
      const sleepingOf = async (pid: unknown) =>
        (
          await asOwner(
            "select count(*)::int as n from pg_stat_activity where pid = $1 and state = 'active' and wait_event = 'PgSleep'",
            [pid],
          )
        ).rows[0]?.n === 1;
      // Seis lecturas de dos minutos, con un plazo de cinco, canceladas una tras otra cuando ya
      // corren en el servidor. Ningún plazo se cumple durante la prueba.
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
      // Al rato, el servidor no tiene más conexiones de lectura que el tope, y ninguna duerme.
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
      // Las cuatro conexiones son del mismo espacio: el tope es uno para todos los roles.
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
