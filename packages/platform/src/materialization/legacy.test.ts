/**
 * The conversion of the previous store format (ADR 0064): tables belonged to the workspace, in a
 * schema and with a role per workspace, and each moves to the schema of the connection that loaded
 * it according to the account (`materialization`). Here, against a real Postgres: that it loses no
 * rows, that it can be cut and resumed, that two instances at once do not collide, that what has no
 * owner stays where it is, that the previous role and schema are removed only when nothing with an
 * owner or undecided is left, and that if the previous code reappears in an already retired
 * workspace the queue says so without touching any copy.
 *
 * The previous format is built by hand, with the same statements with which the app built it. The
 * data is made up.
 */
import { randomBytes } from "node:crypto";
import { createLogger, uuidv7 } from "@mixto/core";
import { connection, materialization, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { and, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildLegacyLayout,
  type LegacyTableFixture,
  loadWithLegacyFormat,
  prepareWithLegacyFormat,
} from "../testing/legacy-layout";
import {
  appFailure,
  queryIn,
  queryStore,
  sourceFailure,
} from "../testing/materialization-conformance";
import {
  createPostgresMaterializationStore,
  LOAD_SCHEMA,
  type PostgresMaterializationStore,
  RETIRED_TABLE,
} from "./postgres";
import { materialize, removeMaterialization } from "./service";
import type { StoreOwner } from "./types";

let test: TestDatabase;
const roleSecret = new Uint8Array(randomBytes(32));
const roles = new Set<string>();
const stores: PostgresMaterializationStore[] = [];

function newStore(options: { lockTimeoutMs?: number } = {}): PostgresMaterializationStore {
  const store = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax: 4,
    ...(options.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: options.lockTimeoutMs }),
    logger: createLogger({ sink: () => {} }),
  });
  stores.push(store);
  return store;
}

const asOwner = (text: string, values: unknown[] = []) => test.db.$client.query(text, values);

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await Promise.all(stores.map((each) => each.close()));
  await test.drop();
  const admin = new Client({ connectionString: testDatabaseAdminUrl() });
  await admin.connect();
  try {
    for (const role of roles) await admin.query(`drop role if exists "${role}"`);
  } finally {
    await admin.end();
  }
});

/** A workspace with its file connections, saved in the account. */
async function workspaceWith(count: number): Promise<{ ws: string; owners: StoreOwner[] }> {
  const ws = uuidv7();
  await test.db.insert(workspace).values({
    id: ws,
    slug: `w-${ws}`,
    name: "Espacio de prueba",
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  const owners: StoreOwner[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = uuidv7();
    await test.db.insert(connection).values({
      id,
      workspaceId: ws,
      name: `Planilla ${index + 1}`,
      connectorId: "archivo-de-prueba",
      settingsVersion: 1,
      config: {},
    });
    owners.push({ workspaceId: ws, connectionId: id });
  }
  return { ws, owners };
}

/** The previous format of a workspace, with its role noted to delete it at the end. */
async function legacyLayout(
  store: PostgresMaterializationStore,
  ws: string,
  tables: readonly LegacyTableFixture[],
): Promise<void> {
  roles.add(await buildLegacyLayout(test.db, store, ws, tables));
}

/** An instance with the previous code loads a table: it stays in the workspace's schema. */
async function oldInstanceLoads(
  store: PostgresMaterializationStore,
  owner: StoreOwner,
  table: string,
  rows: number,
): Promise<void> {
  roles.add(await loadWithLegacyFormat(test.db, store, owner, table, rows));
}

/** The account row of a table of the workspace. */
async function rowIdOf(ws: string, table: string): Promise<string> {
  const [row] = await test.db
    .select({ id: materialization.id })
    .from(materialization)
    .where(and(eq(materialization.workspaceId, ws), eq(materialization.tableName, table)));
  if (row === undefined) throw new Error("The materialization row was expected");
  return row.id;
}

/** The schema where a store table with that name is today, in that schema or another. */
async function schemasOf(table: string, schemas: readonly string[]): Promise<string[]> {
  const found = await asOwner(
    `select n.nspname::text as schema from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relname = $1 and n.nspname = any($2::text[]) order by 1`,
    [table, schemas],
  );
  return found.rows.map((row) => String(row.schema));
}

/** How many rows a table has and a digest of all of them, to see that none changed. */
async function contentOf(schema: string, table: string): Promise<{ n: number; sum: string }> {
  const found = await asOwner(
    `select count(*)::int as n, md5(coalesce(string_agg(n::text || ':' || etiqueta, ',' order by n), '')) as sum from "${schema}"."${table}"`,
  );
  return { n: Number(found.rows[0]?.n), sum: String(found.rows[0]?.sum) };
}

const hasRole = async (role: string) =>
  ((await asOwner("select 1 from pg_roles where rolname = $1", [role])).rowCount ?? 0) > 0;
const hasSchema = async (schema: string) =>
  ((await asOwner("select 1 from pg_namespace where nspname = $1", [schema])).rowCount ?? 0) > 0;

/**
 * A load by the previous instance that fails: it takes the name and leaves the row with its number.
 */
async function oldLoadFails(ws: string, table: string): Promise<void> {
  await asOwner(
    `update materialization set status = 'failed', load_id = gen_random_uuid(),
       load_started_at = clock_timestamp(), error = '{"code":"internal"}'::jsonb
     where workspace_id = $1 and table_name = $2`,
    [ws, table],
  );
}

/**
 * What whoever operates does, with the previous instances already stopped: deletes the retirement
 * mark.
 */
async function clearRetirement(ws: string): Promise<void> {
  await asOwner(`delete from "${LOAD_SCHEMA}"."${RETIRED_TABLE}" where workspace_id = $1`, [ws]);
}

/** Removes by hand the workspace role the previous code created again, with its permissions. */
async function dropRoleByHand(place: { schema: string; role: string }): Promise<void> {
  const database = String((await asOwner("select current_database() as name")).rows[0]?.name);
  await asOwner(`revoke all on all tables in schema "${place.schema}" from "${place.role}"`);
  await asOwner(`revoke all on schema "${place.schema}" from "${place.role}"`);
  await asOwner(`revoke all on database "${database}" from "${place.role}"`);
  await asOwner(`drop role "${place.role}"`);
}

describe("la conversión del formato anterior", () => {
  it("pasa cada tabla a la conexión que la cargó sin perder filas, y deja donde está lo que no tiene dueña", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a, b],
    } = await workspaceWith(2);
    if (a === undefined || b === undefined) throw new Error("Two connections were expected");
    await legacyLayout(store, ws, [
      { name: "ventas", owner: a, rows: 20_000 },
      { name: "clientes", owner: a, rows: 300 },
      { name: "gastos", owner: b, rows: 1200 },
      { name: "vacia", owner: b, rows: 0 },
      { name: "huerfana", owner: null, rows: 7 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    const placeA = await store.placeOf(a);
    const placeB = await store.placeOf(b);
    roles.add(placeA.role).add(placeB.role);
    const before = new Map<string, { n: number; sum: string }>();
    for (const name of ["ventas", "clientes", "gastos", "vacia", "huerfana"]) {
      before.set(name, await contentOf(legacy.schema, name));
    }
    expect(await store.legacy.workspaces()).toContain(ws);

    expect(await store.legacy.convert(ws)).toEqual({ moved: 4, replaced: 0, unsettled: 0 });

    const all = [legacy.schema, placeA.schema, placeB.schema];
    expect(await schemasOf("ventas", all)).toEqual([placeA.schema]);
    expect(await schemasOf("clientes", all)).toEqual([placeA.schema]);
    expect(await schemasOf("gastos", all)).toEqual([placeB.schema]);
    expect(await schemasOf("vacia", all)).toEqual([placeB.schema]);
    expect(await schemasOf("huerfana", all)).toEqual([legacy.schema]);
    expect(await contentOf(placeA.schema, "ventas")).toEqual(before.get("ventas"));
    expect(await contentOf(placeA.schema, "clientes")).toEqual(before.get("clientes"));
    expect(await contentOf(placeB.schema, "gastos")).toEqual(before.get("gastos"));
    expect(await contentOf(placeB.schema, "vacia")).toEqual(before.get("vacia"));
    expect(await contentOf(legacy.schema, "huerfana")).toEqual(before.get("huerfana"));

    // The workspace role no longer reads what left; each connection reads its own and nothing of
    // the other.
    const privileges = await asOwner(
      `select has_table_privilege($1, format('%I.%I', $2::text, 'ventas'), 'SELECT') as ventas,
              has_table_privilege($1, format('%I.%I', $3::text, 'gastos'), 'SELECT') as gastos,
              has_schema_privilege($1, $2, 'USAGE') as usage_a`,
      [legacy.role, placeA.schema, placeB.schema],
    );
    expect(privileges.rows[0]).toEqual({ ventas: false, gastos: false, usage_a: false });
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([
      [20_000],
    ]);
    expect((await queryStore(store, b, "select count(*)::int from gastos")).rows).toEqual([[1200]]);
    expect(await sourceFailure(queryStore(store, b, "select count(*) from ventas"))).toBe("syntax");
    expect(await sourceFailure(queryStore(store, a, "select count(*) from huerfana"))).toBe(
      "syntax",
    );

    // It can be repeated: there is nothing left to move.
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
    expect(await newStore().legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
  }, 60_000);

  it("cualquier operación sobre una conexión pasa antes sus tablas, y solo las suyas", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a, b, c],
    } = await workspaceWith(3);
    if (a === undefined || b === undefined || c === undefined) {
      throw new Error("Three connections were expected");
    }
    await legacyLayout(store, ws, [
      { name: "ventas", owner: a, rows: 40 },
      { name: "gastos", owner: b, rows: 30 },
      { name: "precios", owner: c, rows: 20 },
      { name: "stock", owner: c, rows: 10 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    const [placeA, placeB, placeC] = await Promise.all(
      [a, b, c].map((each) => store.placeOf(each)),
    );
    if (placeA === undefined || placeB === undefined || placeC === undefined) {
      throw new Error("Three places were expected");
    }
    roles.add(placeA.role).add(placeB.role).add(placeC.role);
    const all = [legacy.schema, placeA.schema, placeB.schema, placeC.schema];

    // A query for A: A's table moves, and the others stay in the workspace's schema.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[40]]);
    expect(await schemasOf("ventas", all)).toEqual([placeA.schema]);
    expect(await schemasOf("gastos", all)).toEqual([legacy.schema]);

    // Removing a table of B that is still in the workspace's schema: it moves and is removed. It
    // does not stay there.
    await store.dropTable(b, "gastos");
    expect(await schemasOf("gastos", all)).toEqual([]);

    // Deleting C, with its tables still in the workspace's schema: they go with its place.
    await store.dropConnection(c);
    expect(await schemasOf("precios", all)).toEqual([]);
    expect(await schemasOf("stock", all)).toEqual([]);
    expect(await hasSchema(placeC.schema)).toBe(false);
    expect(await hasRole(placeC.role)).toBe(false);
    // In the account C's rows remain, which the app deletes later (ADR 0056), but in the
    // workspace's schema there is no table left: the previous place can be retired.
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
    expect(await hasSchema(legacy.schema)).toBe(false);
    expect(await hasRole(legacy.role)).toBe(false);
    expect(await store.legacy.workspaces()).not.toContain(ws);
  }, 60_000);

  it("se puede cortar a mitad y retomar: lo que pasó, pasó entero, y lo demás sigue donde estaba", async () => {
    const store = newStore({ lockTimeoutMs: 300 });
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    await legacyLayout(store, ws, [
      { name: "clientes", owner: a, rows: 500 },
      { name: "ventas", owner: a, rows: 5000 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    const place = await store.placeOf(a);
    roles.add(place.role);
    const all = [legacy.schema, place.schema];
    const clientes = await contentOf(legacy.schema, "clientes");
    const ventas = await contentOf(legacy.schema, "ventas");

    // Someone reads "ventas" with the previous role and does not release the table: the conversion
    // moves "clientes" (it goes first) and is cut at "ventas", which it cannot move.
    const reader = await test.db.$client.connect();
    try {
      await reader.query("begin");
      await reader.query(`lock table "${legacy.schema}"."ventas" in access share mode`);
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject({
        code: "config_invalid",
        reason: "store_unavailable",
        problem: "cannot_convert",
      });
      expect(await schemasOf("clientes", all)).toEqual([place.schema]);
      expect(await schemasOf("ventas", all)).toEqual([legacy.schema]);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(ventas);
      // While it does not finish, the connection runs nothing: not even with the table halfway.
      expect(await appFailure(store.openSession(a))).toMatchObject({
        problem: "cannot_convert",
      });
    } finally {
      await reader.query("rollback").catch(() => {});
      reader.release();
    }

    // Again, now with nobody in the middle: it finishes.
    expect(await store.legacy.convert(ws)).toEqual({ moved: 1, replaced: 0, unsettled: 0 });
    expect(await schemasOf("ventas", all)).toEqual([place.schema]);
    expect(await contentOf(place.schema, "clientes")).toEqual(clientes);
    expect(await contentOf(place.schema, "ventas")).toEqual(ventas);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[5000]]);
  }, 60_000);

  it("dos instancias a la vez, convirtiendo, consultando y retirando, dejan cada tabla una vez y entera", async () => {
    const first = newStore();
    const second = newStore();
    const { ws, owners } = await workspaceWith(3);
    const names = ["t1", "t2", "t3", "t4", "t5", "t6"];
    const tables = names.map((name, index) => ({
      name,
      owner: owners[index % owners.length] ?? null,
      rows: 1000 + index,
    }));
    await legacyLayout(first, ws, tables);
    const legacy = await first.legacyPlaceOf(ws);
    const places = await Promise.all(owners.map((owner) => first.placeOf(owner)));
    for (const place of places) roles.add(place.role);
    const all = [legacy.schema, ...places.map((place) => place.schema)];
    const before = new Map<string, { n: number; sum: string }>();
    for (const name of names) before.set(name, await contentOf(legacy.schema, name));

    const [owner0, owner1, owner2] = owners;
    if (owner0 === undefined || owner1 === undefined || owner2 === undefined) {
      throw new Error("Three connections were expected");
    }
    const results = await Promise.all([
      first.legacy.convert(ws),
      second.legacy.convert(ws),
      queryStore(first, owner0, "select count(*)::int from t1"),
      queryStore(second, owner1, "select count(*)::int from t2"),
      second.dropTable(owner2, "t6"),
      // The retirement that arrives before finishing touches nothing: there are still tables with
      // an owner.
      first.legacy.retire(ws),
    ]);
    expect(results[2].rows).toEqual([[1000]]);
    expect(results[3].rows).toEqual([[1001]]);
    const early = results[5];
    if (early.retired) expect(early.orphans).toBe(0);

    for (const [index, name] of names.entries()) {
      const place = places[index % places.length];
      if (place === undefined) throw new Error("A place was expected");
      if (name === "t6") {
        expect(await schemasOf(name, all)).toEqual([]);
        continue;
      }
      expect(await schemasOf(name, all)).toEqual([place.schema]);
      expect(await contentOf(place.schema, name)).toEqual(before.get(name));
    }

    // Both retire at once: one does it, the other finds nothing, and neither fails.
    const retired = await Promise.all([first.legacy.retire(ws), second.legacy.retire(ws)]);
    for (const each of retired) expect(each).toMatchObject({ retired: true, orphans: 0 });
    // Among all of them, only one removed the role and the schema: what is reported on retiring
    // comes out once.
    const removals = [early, ...retired].filter((each) => each.retired && each.removed);
    expect(removals).toHaveLength(1);
    expect(await hasSchema(legacy.schema)).toBe(false);
    expect(await hasRole(legacy.role)).toBe(false);
  }, 60_000);

  it("una recarga del código anterior después de convertir reemplaza a la de la conexión, sin que nadie decida", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    await legacyLayout(store, ws, [{ name: "ventas", owner: a, rows: 10 }]);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, place.schema];
    // The new instance queries: the table moves to the connection's place.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
    expect(await schemasOf("ventas", both)).toEqual([place.schema]);

    // An instance with the previous code reloads "ventas": its table stays in the workspace's
    // schema and the account says "ready, 20 rows".
    await oldInstanceLoads(store, a, "ventas", 20);
    const reloaded = await contentOf(legacy.schema, "ventas");
    expect(reloaded.n).toBe(20);

    // The conversion keeps the load the account describes: it does not leave two copies or ask
    // anyone, and what the connection reads is what its row says.
    const converted = await store.legacy.convert(ws);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[20]]);
    expect(await schemasOf("ventas", both)).toEqual([place.schema]);
    expect(await contentOf(place.schema, "ventas")).toEqual(reloaded);
    expect(converted).toEqual({ moved: 1, replaced: 1, unsettled: 0 });
    // Nothing with an owner stays there: the previous place is retired.
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
    expect(await hasSchema(legacy.schema)).toBe(false);
    expect(await store.legacy.workspaces()).not.toContain(ws);
  }, 60_000);

  it("lo que una instancia anterior carga después se lee en la consulta siguiente, sin esperar a nadie", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    await legacyLayout(store, ws, [{ name: "ventas", owner: a, rows: 10 }]);
    const legacy = await store.legacyPlaceOf(ws);
    // The new instance already converted and prepared this connection, and has an open session.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
    const open = await store.openSession(a);
    try {
      // An instance with the previous code reloads "ventas" and loads "nueva": the account already
      // says 20 and 3 rows.
      await oldInstanceLoads(store, a, "ventas", 20);
      await oldInstanceLoads(store, a, "nueva", 3);
      // The next read, also through the session that was already open, reads what the account says:
      // neither the earlier load nor a missing table.
      expect((await queryIn(open, "select count(*)::int from ventas")).rows).toEqual([[20]]);
      expect((await queryIn(open, "select count(*)::int from nueva")).rows).toEqual([[3]]);
      const catalog = await open.introspect(
        { maxResources: 10 },
        { signal: new AbortController().signal },
      );
      expect(catalog.resources.map((each) => each.path.join(".")).sort()).toEqual([
        "nueva",
        "ventas",
      ]);
    } finally {
      await open.close();
    }
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[20]]);
    expect(await schemasOf("ventas", [legacy.schema, place.schema])).toEqual([place.schema]);
    expect(await schemasOf("nueva", [legacy.schema, place.schema])).toEqual([place.schema]);
  }, 60_000);

  it("si no puede reemplazar la tabla porque alguien la lee, no sirve la de antes: falla, no pierde nada y se retoma", async () => {
    const store = newStore({ lockTimeoutMs: 300 });
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    await legacyLayout(store, ws, [{ name: "ventas", owner: a, rows: 10 }]);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, place.schema];
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
    const before = await contentOf(place.schema, "ventas");

    // A long read of A holds its table, with the result half read.
    const reader = await store.openSession(a);
    const live = { signal: new AbortController().signal };
    const cursor = await reader.execute(
      {
        sql: "select n from ventas order by n",
        params: [],
        limits: { maxRows: 100, maxBatchRows: 2, timeoutMs: 20_000 },
      },
      live,
    );
    try {
      // An instance with the previous code reloads "ventas" meanwhile.
      await oldInstanceLoads(store, a, "ventas", 20);
      const reloaded = await contentOf(legacy.schema, "ventas");
      // Another read cannot put the new load in its place yet. It does not read the earlier one as
      // if it were the current one: it fails, and both copies stay whole.
      expect(
        await appFailure(queryStore(store, a, "select count(*)::int from ventas")),
      ).toMatchObject({ reason: "store_unavailable", problem: "cannot_convert" });
      expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
      expect(await contentOf(legacy.schema, "ventas")).toEqual(reloaded);
      expect(await contentOf(place.schema, "ventas")).toEqual(before);
      // The long read keeps reading its own.
      expect((await cursor.next())?.length).toBe(2);
    } finally {
      await cursor.close();
      await reader.close();
    }
    // With nobody in the middle, the next read reads what the account says.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[20]]);
    expect(await schemasOf("ventas", both)).toEqual([place.schema]);
  }, 60_000);

  it("la conversión de antes de leer no espera más que el plazo de la lectura, ni después de cancelada", async () => {
    const store = newStore({ lockTimeoutMs: 20_000 });
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    roles.add((await store.placeOf(a)).role);
    await legacyLayout(store, ws, [{ name: "ventas", owner: a, rows: 10 }]);
    const legacy = await store.legacyPlaceOf(ws);
    const session = await store.openSession(a);
    // Something holds the table a previous instance reloaded: moving it is going to wait.
    await oldInstanceLoads(store, a, "ventas", 20);
    const holder = await test.db.$client.connect();
    try {
      await holder.query("begin");
      await holder.query(`lock table "${legacy.schema}"."ventas" in access share mode`);
      const read = (timeoutMs: number, signal: AbortSignal) =>
        session.execute(
          {
            sql: "select count(*)::int from ventas",
            params: [],
            limits: { maxRows: 10, maxBatchRows: 10, timeoutMs },
          },
          { signal },
        );
      // With the read deadline expired, it stops waiting and says it as a deadline.
      expect(await sourceFailure(read(300, new AbortController().signal))).toBe("timeout");
      // Canceled, it comes out with the reason of whoever canceled; and already canceled, it does
      // not even start.
      const cancel = new AbortController();
      const cancelled = read(20_000, cancel.signal);
      cancel.abort(new Error("cancelada"));
      await expect(cancelled).rejects.toThrow("cancelada");
      await expect(read(20_000, cancel.signal)).rejects.toThrow("cancelada");
    } finally {
      await holder.query("rollback").catch(() => {});
      holder.release();
      await session.close();
    }
    // What was left running finished by itself: the table moved whole and is read.
    await expect
      .poll(async () => (await queryStore(store, a, "select count(*)::int from ventas")).rows, {
        timeout: 30_000,
        interval: 200,
      })
      .toEqual([[20]]);
  }, 90_000);

  it("una tabla ajena que llega tarde al esquema del espacio no reemplaza a la que la conexión cargó", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, place.schema];
    // A loads "ventas" with the new format: its row is left ready and describes that table.
    await materialize(test.db, store, {
      ...a,
      table: "ventas",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1], [2], [3]]],
      actorId: null,
    });
    // An old load by a previous instance, of a connection already removed, finishes late and leaves
    // its table in the workspace's schema with that name, without touching the row (case B).
    await legacyLayout(store, ws, [{ name: "ventas", owner: null, rows: 7 }]);
    const stray = await contentOf(legacy.schema, "ventas");

    // A keeps reading its own, whole: the foreign one does not move to its place or replace it.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[3]]);
    await store.legacy.convert(ws);
    await newStore().legacy.convert(ws);
    expect((await queryStore(newStore(), a, "select count(*)::int from ventas")).rows).toEqual([
      [3],
    ]);
    expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
    expect(await contentOf(legacy.schema, "ventas")).toEqual(stray);
    // It belongs to nobody: it does not hold back the retirement of the workspace role, and is left
    // without a role to read it.
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });
    expect(await store.legacy.workspaces()).not.toContain(ws);
  }, 60_000);

  it("tampoco reemplaza a una tabla que vino del formato anterior y ya pasó a su conexión", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    const legacy = await store.legacyPlaceOf(ws);
    // A previous instance loaded "ventas" (its row ready, with its load number) and the conversion
    // moved it: the connection's table carries that number noted.
    await oldInstanceLoads(store, a, "ventas", 4);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[4]]);
    const noted = await asOwner(
      `select obj_description(c.oid, 'pg_class') as load, m.load_id::text as row
       from pg_class c join pg_namespace n on n.oid = c.relnamespace, materialization m
       where n.nspname = $1 and c.relname = 'ventas' and m.workspace_id = $2 and m.table_name = 'ventas'`,
      [place.schema, ws],
    );
    expect(noted.rows[0]?.load).toBe(noted.rows[0]?.row);
    expect(noted.rows[0]?.load).toMatch(/^[0-9a-f-]{36}$/);

    // A foreign table arrives late in the workspace's schema with that name, without touching the
    // row.
    await asOwner(`create table "${legacy.schema}"."ventas" (n integer, etiqueta text)`);
    await asOwner(`insert into "${legacy.schema}"."ventas" values (1, 'ajena')`);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[4]]);
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
    expect(
      (await queryStore(newStore(), a, "select etiqueta from ventas order by n limit 1")).rows,
    ).toEqual([["recarga 1"]]);
    // And a real reload by the previous instance does replace: the row now names it.
    await oldInstanceLoads(store, a, "ventas", 6);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[6]]);
    expect(await schemasOf("ventas", [legacy.schema, place.schema])).toEqual([place.schema]);
  }, 60_000);

  describe("dos copias sin poder saber cuál vale", () => {
    /**
     * A reload by the previous instance that nobody read, and then another load of its that fails.
     */
    async function reloadedThenFailed() {
      const store = newStore();
      const {
        ws,
        owners: [a],
      } = await workspaceWith(1);
      if (a === undefined) throw new Error("A connection was expected");
      const place = await store.placeOf(a);
      roles.add(place.role);
      const legacy = await store.legacyPlaceOf(ws);
      await oldInstanceLoads(store, a, "ventas", 10);
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      // The previous instance reloads (20 rows) and, without any new instance reading in between,
      // takes the name again for another load, which fails: the row is left with the number of the
      // one that failed, and no longer says that the last one that finished was that of 20.
      await oldInstanceLoads(store, a, "ventas", 20);
      await oldLoadFails(ws, "ventas");
      return { store, ws, a, place, legacy };
    }

    it("no se pierde ni se cruza nada, y la cola avisa y no retira mientras dure", async () => {
      const { store, ws, a, place, legacy } = await reloadedThenFailed();
      const both = [legacy.schema, place.schema];
      const before = await contentOf(legacy.schema, "ventas");
      await queryStore(store, a, "select count(*)::int from ventas");
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 1 });
      expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
      expect(await contentOf(legacy.schema, "ventas")).toEqual(before);
      expect((await contentOf(place.schema, "ventas")).n).toBe(10);
      // It is not retired with a copy undecided: the workspace's place stays, and the queue keeps
      // looking at it and warning.
      expect(await store.legacy.retire(ws)).toEqual({ retired: false, pending: 1 });
      expect(await hasRole(legacy.role)).toBe(true);
      expect(await store.legacy.workspaces()).toContain(ws);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(before);
      // It is resolved from the app: the next load that finishes leaves only one.
      await materialize(test.db, store, {
        ...a,
        table: "ventas",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1], [2]]],
        actorId: null,
      });
      expect(await schemasOf("ventas", both)).toEqual([place.schema]);
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[2]]);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
    }, 60_000);

    // What the version promises (ADR 0064, decision of 20-Nov-2026): updating demands stopping the
    // instances with the previous code first. If one keeps going and writes again to an already
    // retired workspace, the queue detects and says it, and touches neither of the two copies.
    it("una instancia anterior que reaparece después de retirar: la cola lo dice y no toca ninguna copia", async () => {
      const store = newStore();
      const {
        ws,
        owners: [a],
      } = await workspaceWith(1);
      if (a === undefined) throw new Error("A connection was expected");
      const place = await store.placeOf(a);
      roles.add(place.role);
      const legacy = await store.legacyPlaceOf(ws);
      const both = [legacy.schema, place.schema];
      await oldInstanceLoads(store, a, "ventas", 10);
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      // The queue converts and retires: the workspace's place no longer exists and is not looked at
      // again.
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
      expect(await hasRole(legacy.role)).toBe(false);
      expect(await store.legacy.workspaces()).not.toContain(ws);

      // An instance with the previous code that did not stop reloads (20 rows): it creates the
      // workspace's role and schema again. Then another load of its fails, and the row no longer
      // says which of the two copies is the last one that finished.
      await oldInstanceLoads(store, a, "ventas", 20);
      await oldLoadFails(ws, "ventas");
      const theirs = await contentOf(legacy.schema, "ventas");
      const ours = await contentOf(place.schema, "ventas");
      expect(theirs.n).toBe(20);

      // The queue sees it and says it: the workspace returns to the list, and converting and
      // retiring fail with the reason and what they saw.
      const seen = { reason: "legacy_reappeared", workspaceId: ws, role: true, tables: 1 };
      expect(await store.legacy.workspaces()).toContain(ws);
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject({
        code: "conflict",
        ...seen,
      });
      expect(await appFailure(newStore().legacy.convert(ws))).toMatchObject(seen);
      expect(await appFailure(store.legacy.retire(ws))).toMatchObject(seen);
      // Neither of the two copies was touched, nor the role that came back.
      expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
      expect(await contentOf(place.schema, "ventas")).toEqual(ours);
      expect(await hasRole(legacy.role)).toBe(true);
      // Reading from the new version does not either: the connection reads its own, from this
      // instance and from one that looks at it from scratch.
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      expect((await queryStore(newStore(), a, "select count(*)::int from ventas")).rows).toEqual([
        [10],
      ]);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
      // Loading from the new version puts its own and leaves the workspace's as it is: whoever
      // operates decides about that one.
      await materialize(test.db, store, {
        ...a,
        table: "ventas",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1], [2]]],
        actorId: null,
      });
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[2]]);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject(seen);

      // Whoever operates stops the previous instance, keeps the load made from the app and deletes
      // the mark: the queue goes back to the rules from before the retirement. The row describes
      // the connection's table, so the workspace's one belongs to nobody: it does not move, and is
      // left without a role.
      await clearRetirement(ws);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });
      expect(await hasRole(legacy.role)).toBe(false);
      expect(await store.legacy.workspaces()).not.toContain(ws);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[2]]);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
    }, 60_000);

    it("cada rastro del código anterior se ve solo: el rol que vuelve, o una tabla sin la nota de la retirada", async () => {
      const store = newStore();
      const {
        ws,
        owners: [a],
      } = await workspaceWith(1);
      if (a === undefined) throw new Error("A connection was expected");
      roles.add((await store.placeOf(a)).role);
      await legacyLayout(store, ws, [
        { name: "ventas", owner: a, rows: 12 },
        { name: "huerfana", owner: null, rows: 3 },
      ]);
      const legacy = await store.legacyPlaceOf(ws);
      await store.legacy.convert(ws);
      expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });
      // What was left without an owner carries the retirement note: it is not a trace.
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.workspaces()).not.toContain(ws);
      const orphan = await contentOf(legacy.schema, "huerfana");

      // A previous instance only prepares its place (to read, for example): the role comes back.
      roles.add(await prepareWithLegacyFormat(test.db, store, ws));
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject({
        reason: "legacy_reappeared",
        role: true,
        tables: 0,
      });
      expect(await store.legacy.workspaces()).toContain(ws);
      await dropRoleByHand(legacy);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });

      // It puts a table with the name of the one left without an owner. Even if the role is removed
      // by hand again, the table without the note is enough.
      await oldInstanceLoads(store, a, "huerfana", 5);
      await dropRoleByHand(legacy);
      const seen = { reason: "legacy_reappeared", role: false, tables: 1 };
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject(seen);
      expect(await appFailure(store.legacy.retire(ws))).toMatchObject(seen);
      expect(await store.legacy.workspaces()).toContain(ws);
      expect((await contentOf(legacy.schema, "huerfana")).n).toBe(5);
      expect(orphan.n).toBe(3);
    }, 60_000);

    it("una tabla sin número anotado (una base restaurada sin comentarios) tampoco se reemplaza", async () => {
      const store = newStore();
      const {
        ws,
        owners: [a],
      } = await workspaceWith(1);
      if (a === undefined) throw new Error("A connection was expected");
      const place = await store.placeOf(a);
      roles.add(place.role);
      const legacy = await store.legacyPlaceOf(ws);
      await oldInstanceLoads(store, a, "ventas", 10);
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      await asOwner(`comment on table "${place.schema}"."ventas" is null`);
      await oldInstanceLoads(store, a, "ventas", 20);
      // Without the number there is nothing with which to prove that the row describes the
      // workspace's one: nothing is deleted.
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 1 });
      expect((await contentOf(legacy.schema, "ventas")).n).toBe(20);
      expect((await contentOf(place.schema, "ventas")).n).toBe(10);
    }, 60_000);
  });

  it("quitar o volver a cargar una tabla se lleva la copia que una instancia anterior dejó después", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    const place = await store.placeOf(a);
    roles.add(place.role);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, place.schema];
    // The new instance already looked at this connection: for an hour it does not convert on its
    // own again.
    await (await store.openSession(a)).close();

    // The previous instance loads "ventas", and right away the new one removes it.
    await oldInstanceLoads(store, a, "ventas", 9);
    await removeMaterialization(test.db, store, {
      workspaceId: ws,
      materializationId: await rowIdOf(ws, "ventas"),
      actorId: null,
    });
    // It does not stay anywhere: not even a copy without a row in the workspace's schema.
    expect(await schemasOf("ventas", both)).toEqual([]);

    // The previous instance loads "stock", and right away the new one loads it again.
    await oldInstanceLoads(store, a, "stock", 9);
    await materialize(test.db, store, {
      ...a,
      table: "stock",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1], [2], [3]]],
      actorId: null,
    });
    // A single one remains, the last load, and nothing for the conversion to resolve later.
    expect(await schemasOf("stock", both)).toEqual([place.schema]);
    expect((await queryStore(store, a, "select count(*)::int from stock")).rows).toEqual([[3]]);
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
    expect((await queryStore(store, a, "select count(*)::int from stock")).rows).toEqual([[3]]);
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
  }, 60_000);

  it("una tabla que quedó sin fila no pasa a la conexión que toma su nombre con una carga que no termina", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a, b],
    } = await workspaceWith(2);
    if (a === undefined || b === undefined) throw new Error("Two connections were expected");
    const placeA = await store.placeOf(a);
    roles.add(placeA.role).add((await store.placeOf(b)).role);
    // "reservada" was left in the workspace's schema without a row in the account: another
    // connection loaded it at some point, and nobody reads it.
    await legacyLayout(store, ws, [
      { name: "reservada", owner: null, rows: 7 },
      { name: "gastos", owner: b, rows: 3 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, placeA.schema];
    const leftover = await contentOf(legacy.schema, "reservada");

    // A loads a file with that name and the load fails (it passes its row cap): its row carries the
    // name, but it never loaded anything.
    await expect(
      materialize(test.db, store, {
        ...a,
        table: "reservada",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1], [2], [3], [4], [5]]],
        maxRows: 2,
        actorId: null,
      }),
    ).rejects.toMatchObject({ errorClass: "limit_exceeded" });
    // The table did not move to its place and A does not read a single row of it, neither in this
    // instance nor in another that converts from scratch.
    expect(await sourceFailure(queryStore(store, a, "select count(*) from reservada"))).toBe(
      "syntax",
    );
    expect(await schemasOf("reservada", both)).toEqual([legacy.schema]);
    await store.legacy.convert(ws);
    await newStore().legacy.convert(ws);
    expect(await sourceFailure(queryStore(newStore(), a, "select * from reservada"))).toBe(
      "syntax",
    );
    expect(await schemasOf("reservada", both)).toEqual([legacy.schema]);
    expect(await contentOf(legacy.schema, "reservada")).toEqual(leftover);
    expect(await schemasOf("gastos", [legacy.schema])).toEqual([]);
    // Without an owner, it does not hold back the retirement of the workspace role.
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });

    // When A does load its own, it replaces the one that carried that name, as the previous format
    // did: A reads its load and no copy is left for anyone to resolve.
    await materialize(test.db, store, {
      ...a,
      table: "reservada",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1], [2]]],
      actorId: null,
    });
    expect(await schemasOf("reservada", both)).toEqual([placeA.schema]);
    expect((await queryStore(store, a, "select count(*)::int from reservada")).rows).toEqual([[2]]);
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
    expect(await store.legacy.workspaces()).not.toContain(ws);
  }, 60_000);

  it("en una base que nunca usó el almacén, la cola no encuentra nada y no crea nada", async () => {
    const empty = await createTestDatabase();
    const store = createPostgresMaterializationStore({
      pool: empty.db.$client,
      databaseUrl: empty.url,
      roleSecret,
      logger: createLogger({ sink: () => {} }),
    });
    try {
      const schemas = async () =>
        (
          await empty.db.$client.query(
            "select nspname::text as name from pg_namespace where nspname like 'mixto_data%'",
          )
        ).rows;
      expect(await store.legacy.workspaces()).toEqual([]);
      expect(await store.legacy.convert(uuidv7())).toEqual({
        moved: 0,
        replaced: 0,
        unsettled: 0,
      });
      expect(await schemas()).toEqual([]);
    } finally {
      await store.close();
      await empty.drop();
    }
  }, 60_000);

  it("la retirada quita el rol del espacio y deja el esquema solo si le queda algo sin dueña", async () => {
    const store = newStore();
    const {
      ws,
      owners: [a],
    } = await workspaceWith(1);
    if (a === undefined) throw new Error("A connection was expected");
    await legacyLayout(store, ws, [
      { name: "ventas", owner: a, rows: 12 },
      { name: "huerfana", owner: null, rows: 3 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    roles.add((await store.placeOf(a)).role);
    const orphan = await contentOf(legacy.schema, "huerfana");

    // Without converting, the table with an owner is still there: nothing is retired.
    expect(await store.legacy.retire(ws)).toEqual({ retired: false, pending: 1 });
    expect(await hasRole(legacy.role)).toBe(true);

    expect(await store.legacy.workspaces()).toContain(ws);
    await store.legacy.convert(ws);
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });
    expect(await hasRole(legacy.role)).toBe(false);
    // What has no owner is not deleted: it stays, without a role to read it.
    expect(await hasSchema(legacy.schema)).toBe(true);
    expect(await contentOf(legacy.schema, "huerfana")).toEqual(orphan);
    // It is no longer counted among the missing ones, even if its schema remains. It can be
    // repeated just the same.
    expect(await store.legacy.workspaces()).not.toContain(ws);
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: false });
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
  }, 60_000);
});
