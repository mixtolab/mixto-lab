/**
 * La conversión del formato anterior del almacén (ADR 0064): las tablas eran del espacio, en un
 * esquema y con un rol por espacio, y pasan cada una al esquema de la conexión que la cargó según
 * la cuenta (`materialization`). Aquí, contra Postgres de verdad: que no pierde filas, que se
 * puede cortar y retomar, que dos instancias a la vez no chocan, que lo que no tiene dueña se
 * queda donde está, que el rol y el esquema anteriores se retiran solo cuando ya no queda nada
 * con dueña ni sin decidir, y que si el código anterior reaparece en un espacio ya retirado la
 * cola lo dice sin tocar ninguna copia.
 *
 * El formato anterior se arma a mano, con las mismas sentencias con que lo armaba la app. Los
 * datos son inventados.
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

/** Un espacio con sus conexiones de archivos, guardado en la cuenta. */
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

/** El formato anterior de un espacio, con su rol anotado para borrarlo al final. */
async function legacyLayout(
  store: PostgresMaterializationStore,
  ws: string,
  tables: readonly LegacyTableFixture[],
): Promise<void> {
  roles.add(await buildLegacyLayout(test.db, store, ws, tables));
}

/** Una instancia con el código anterior carga una tabla: queda en el esquema del espacio. */
async function oldInstanceLoads(
  store: PostgresMaterializationStore,
  owner: StoreOwner,
  table: string,
  rows: number,
): Promise<void> {
  roles.add(await loadWithLegacyFormat(test.db, store, owner, table, rows));
}

/** La fila de la cuenta de una tabla del espacio. */
async function rowIdOf(ws: string, table: string): Promise<string> {
  const [row] = await test.db
    .select({ id: materialization.id })
    .from(materialization)
    .where(and(eq(materialization.workspaceId, ws), eq(materialization.tableName, table)));
  if (row === undefined) throw new Error("The materialization row was expected");
  return row.id;
}

/** El esquema donde está hoy una tabla del almacén con ese nombre en ese esquema u otro. */
async function schemasOf(table: string, schemas: readonly string[]): Promise<string[]> {
  const found = await asOwner(
    `select n.nspname::text as schema from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relname = $1 and n.nspname = any($2::text[]) order by 1`,
    [table, schemas],
  );
  return found.rows.map((row) => String(row.schema));
}

/** Cuántas filas tiene una tabla y un resumen de todas, para ver que no cambió ninguna. */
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

/** Una carga de la instancia anterior que falla: toma el nombre y deja la fila con su número. */
async function oldLoadFails(ws: string, table: string): Promise<void> {
  await asOwner(
    `update materialization set status = 'failed', load_id = gen_random_uuid(),
       load_started_at = clock_timestamp(), error = '{"code":"internal"}'::jsonb
     where workspace_id = $1 and table_name = $2`,
    [ws, table],
  );
}

/** Lo que hace quien opera, ya detenidas las instancias anteriores: borra la marca de la retirada. */
async function clearRetirement(ws: string): Promise<void> {
  await asOwner(`delete from "${LOAD_SCHEMA}"."${RETIRED_TABLE}" where workspace_id = $1`, [ws]);
}

/** Quita a mano el rol del espacio que el código anterior volvió a crear, con sus permisos. */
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

    // El rol del espacio ya no lee lo que se fue; cada conexión lee lo suyo y nada de la otra.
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

    // Se puede repetir: no queda nada que pasar.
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

    // Una consulta por A: pasa la tabla de A, y las demás siguen en el esquema del espacio.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[40]]);
    expect(await schemasOf("ventas", all)).toEqual([placeA.schema]);
    expect(await schemasOf("gastos", all)).toEqual([legacy.schema]);

    // Quitar una tabla de B que sigue en el esquema del espacio: pasa y se quita. No queda allá.
    await store.dropTable(b, "gastos");
    expect(await schemasOf("gastos", all)).toEqual([]);

    // Borrar C, con sus tablas todavía en el esquema del espacio: se van con su lugar.
    await store.dropConnection(c);
    expect(await schemasOf("precios", all)).toEqual([]);
    expect(await schemasOf("stock", all)).toEqual([]);
    expect(await hasSchema(placeC.schema)).toBe(false);
    expect(await hasRole(placeC.role)).toBe(false);
    // En la cuenta siguen las filas de C, que la app borra después (ADR 0056), pero en el
    // esquema del espacio ya no queda ninguna tabla: el lugar anterior se puede retirar.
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

    // Alguien lee "ventas" con el rol anterior y no suelta la tabla: la conversión pasa
    // "clientes" (va primero) y se corta en "ventas", que no puede mover.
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
      // Mientras no termina, la conexión no corre nada: ni con la tabla a medio camino.
      expect(await appFailure(store.openSession(a))).toMatchObject({
        problem: "cannot_convert",
      });
    } finally {
      await reader.query("rollback").catch(() => {});
      reader.release();
    }

    // Otra vez, ya sin nadie en medio: termina.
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
      // La retirada que llega antes de terminar no toca nada: todavía hay tablas con dueña.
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

    // Las dos retiran a la vez: una lo hace, la otra no encuentra nada, y ninguna falla.
    const retired = await Promise.all([first.legacy.retire(ws), second.legacy.retire(ws)]);
    for (const each of retired) expect(each).toMatchObject({ retired: true, orphans: 0 });
    // Entre todas, una sola quitó el rol y el esquema: lo que se informa al retirar sale una vez.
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
    // La instancia nueva consulta: la tabla pasa al lugar de la conexión.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
    expect(await schemasOf("ventas", both)).toEqual([place.schema]);

    // Una instancia con el código anterior recarga "ventas": su tabla queda en el esquema del
    // espacio y la cuenta dice "lista, 20 filas".
    await oldInstanceLoads(store, a, "ventas", 20);
    const reloaded = await contentOf(legacy.schema, "ventas");
    expect(reloaded.n).toBe(20);

    // La conversión se queda con la carga que describe la cuenta: no deja dos copias ni le
    // pregunta a nadie, y lo que lee la conexión es lo que dice su fila.
    const converted = await store.legacy.convert(ws);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[20]]);
    expect(await schemasOf("ventas", both)).toEqual([place.schema]);
    expect(await contentOf(place.schema, "ventas")).toEqual(reloaded);
    expect(converted).toEqual({ moved: 1, replaced: 1, unsettled: 0 });
    // Nada con dueña queda allá: el lugar anterior se retira.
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
    // La instancia nueva ya convirtió y preparó esta conexión, y tiene una sesión abierta.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
    const open = await store.openSession(a);
    try {
      // Una instancia con el código anterior recarga "ventas" y carga "nueva": la cuenta ya
      // dice 20 y 3 filas.
      await oldInstanceLoads(store, a, "ventas", 20);
      await oldInstanceLoads(store, a, "nueva", 3);
      // La lectura siguiente, también por la sesión que ya estaba abierta, lee lo que dice la
      // cuenta: ni la carga de antes ni una tabla que falta.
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

    // Una lectura larga de A tiene tomada su tabla, con el resultado a medio leer.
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
      // Una instancia con el código anterior recarga "ventas" mientras tanto.
      await oldInstanceLoads(store, a, "ventas", 20);
      const reloaded = await contentOf(legacy.schema, "ventas");
      // Otra lectura no puede poner la carga nueva en su lugar todavía. No lee la de antes como
      // si fuera la de ahora: falla, y las dos copias siguen enteras.
      expect(
        await appFailure(queryStore(store, a, "select count(*)::int from ventas")),
      ).toMatchObject({ reason: "store_unavailable", problem: "cannot_convert" });
      expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
      expect(await contentOf(legacy.schema, "ventas")).toEqual(reloaded);
      expect(await contentOf(place.schema, "ventas")).toEqual(before);
      // La lectura larga sigue leyendo lo suyo.
      expect((await cursor.next())?.length).toBe(2);
    } finally {
      await cursor.close();
      await reader.close();
    }
    // Sin nadie en medio, la lectura siguiente lee lo que dice la cuenta.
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
    // Algo tiene tomada la tabla que una instancia anterior recargó: moverla va a esperar.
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
      // Con el plazo de la lectura vencido, deja de esperar y lo dice como un plazo.
      expect(await sourceFailure(read(300, new AbortController().signal))).toBe("timeout");
      // Cancelada, sale con el motivo de quien canceló; y ya cancelada, ni empieza.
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
    // Lo que quedó corriendo terminó solo: la tabla pasó entera y se lee.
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
    // A carga "ventas" con el formato nuevo: su fila queda lista y describe esa tabla.
    await materialize(test.db, store, {
      ...a,
      table: "ventas",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1], [2], [3]]],
      actorId: null,
    });
    // Una carga vieja de una instancia anterior, de una conexión que ya se quitó, termina tarde y
    // deja su tabla en el esquema del espacio con ese nombre, sin tocar la fila (caso B).
    await legacyLayout(store, ws, [{ name: "ventas", owner: null, rows: 7 }]);
    const stray = await contentOf(legacy.schema, "ventas");

    // A sigue leyendo la suya, entera: la ajena no pasa a su lugar ni la reemplaza.
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[3]]);
    await store.legacy.convert(ws);
    await newStore().legacy.convert(ws);
    expect((await queryStore(newStore(), a, "select count(*)::int from ventas")).rows).toEqual([
      [3],
    ]);
    expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
    expect(await contentOf(legacy.schema, "ventas")).toEqual(stray);
    // No es de nadie: no frena la retirada del rol del espacio, y queda sin rol que la lea.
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
    // Una instancia anterior cargó "ventas" (su fila lista, con su número de carga) y la
    // conversión la pasó: la tabla de la conexión lleva anotado ese número.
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

    // Una tabla ajena llega tarde al esquema del espacio con ese nombre, sin tocar la fila.
    await asOwner(`create table "${legacy.schema}"."ventas" (n integer, etiqueta text)`);
    await asOwner(`insert into "${legacy.schema}"."ventas" values (1, 'ajena')`);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[4]]);
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
    expect(
      (await queryStore(newStore(), a, "select etiqueta from ventas order by n limit 1")).rows,
    ).toEqual([["recarga 1"]]);
    // Y una recarga de verdad de la instancia anterior sí reemplaza: la fila pasa a nombrarla.
    await oldInstanceLoads(store, a, "ventas", 6);
    expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[6]]);
    expect(await schemasOf("ventas", [legacy.schema, place.schema])).toEqual([place.schema]);
  }, 60_000);

  describe("dos copias sin poder saber cuál vale", () => {
    /** Una recarga de la instancia anterior que nadie leyó, y después otra carga suya que falla. */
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
      // La instancia anterior recarga (20 filas) y, sin que ninguna instancia nueva lea en medio,
      // vuelve a tomar el nombre para otra carga, que falla: la fila queda con el número de la
      // que falló, y ya no dice que la última que terminó fue la de 20.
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
      // No se retira con una copia sin decidir: el lugar del espacio sigue, y la cola sigue
      // mirándolo y avisando.
      expect(await store.legacy.retire(ws)).toEqual({ retired: false, pending: 1 });
      expect(await hasRole(legacy.role)).toBe(true);
      expect(await store.legacy.workspaces()).toContain(ws);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(before);
      // Se resuelve desde la app: la carga siguiente que termina deja una sola.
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

    // Lo que promete la versión (ADR 0064, decisión del 20-nov-2026): actualizar exige detener
    // antes las instancias con el código anterior. Si una sigue y vuelve a escribir en un espacio
    // ya retirado, la cola lo detecta y lo dice, y no toca ninguna de las dos copias.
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
      // La cola convierte y retira: el lugar del espacio ya no existe y no se vuelve a mirar.
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 0, removed: true });
      expect(await hasRole(legacy.role)).toBe(false);
      expect(await store.legacy.workspaces()).not.toContain(ws);

      // Una instancia con el código anterior que no se detuvo recarga (20 filas): vuelve a crear
      // el rol y el esquema del espacio. Después otra carga suya falla, y la fila ya no dice cuál
      // de las dos copias es la última que terminó.
      await oldInstanceLoads(store, a, "ventas", 20);
      await oldLoadFails(ws, "ventas");
      const theirs = await contentOf(legacy.schema, "ventas");
      const ours = await contentOf(place.schema, "ventas");
      expect(theirs.n).toBe(20);

      // La cola lo ve y lo dice: el espacio vuelve a la lista, y convertir y retirar fallan con
      // el motivo y lo que vieron.
      const seen = { reason: "legacy_reappeared", workspaceId: ws, role: true, tables: 1 };
      expect(await store.legacy.workspaces()).toContain(ws);
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject({
        code: "conflict",
        ...seen,
      });
      expect(await appFailure(newStore().legacy.convert(ws))).toMatchObject(seen);
      expect(await appFailure(store.legacy.retire(ws))).toMatchObject(seen);
      // Ninguna de las dos copias se tocó, ni el rol que volvió.
      expect(await schemasOf("ventas", both)).toEqual([legacy.schema, place.schema].sort());
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
      expect(await contentOf(place.schema, "ventas")).toEqual(ours);
      expect(await hasRole(legacy.role)).toBe(true);
      // Leer desde la versión nueva tampoco: la conexión lee la suya, desde esta instancia y desde
      // una que la mira de cero.
      expect((await queryStore(store, a, "select count(*)::int from ventas")).rows).toEqual([[10]]);
      expect((await queryStore(newStore(), a, "select count(*)::int from ventas")).rows).toEqual([
        [10],
      ]);
      expect(await contentOf(legacy.schema, "ventas")).toEqual(theirs);
      // Cargar desde la versión nueva pone la suya y deja la del espacio como está: esa la decide
      // quien opera.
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

      // Quien opera detiene la instancia anterior, se queda con la carga que hizo desde la app y
      // borra la marca: la cola vuelve a las reglas de antes de la retirada. La fila describe la
      // tabla de la conexión, así que la del espacio no es de nadie: no pasa, y queda sin rol.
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
      // Lo que quedó sin dueña lleva la nota de la retirada: no es un rastro.
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
      expect(await store.legacy.workspaces()).not.toContain(ws);
      const orphan = await contentOf(legacy.schema, "huerfana");

      // Una instancia anterior solo prepara su lugar (para leer, por ejemplo): vuelve el rol.
      roles.add(await prepareWithLegacyFormat(test.db, store, ws));
      expect(await appFailure(store.legacy.convert(ws))).toMatchObject({
        reason: "legacy_reappeared",
        role: true,
        tables: 0,
      });
      expect(await store.legacy.workspaces()).toContain(ws);
      await dropRoleByHand(legacy);
      expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });

      // Pone una tabla con el nombre de la que quedó sin dueña. Aunque el rol se quite otra vez a
      // mano, la tabla sin la nota alcanza.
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
      // Sin el número no hay con qué probar que la fila describe la del espacio: no se borra nada.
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
    // La instancia nueva ya miró esta conexión: durante una hora no vuelve a convertir sola.
    await (await store.openSession(a)).close();

    // La instancia anterior carga "ventas", y enseguida la nueva la quita.
    await oldInstanceLoads(store, a, "ventas", 9);
    await removeMaterialization(test.db, store, {
      workspaceId: ws,
      materializationId: await rowIdOf(ws, "ventas"),
      actorId: null,
    });
    // No queda en ningún lado: ni una copia sin fila en el esquema del espacio.
    expect(await schemasOf("ventas", both)).toEqual([]);

    // La instancia anterior carga "stock", y enseguida la nueva la vuelve a cargar.
    await oldInstanceLoads(store, a, "stock", 9);
    await materialize(test.db, store, {
      ...a,
      table: "stock",
      columns: [{ name: "n", type: "integer" }],
      rows: [[[1], [2], [3]]],
      actorId: null,
    });
    // Queda una sola, la última carga, y nada que la conversión tenga que resolver después.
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
    // "reservada" quedó en el esquema del espacio sin fila en la cuenta: la cargó alguna vez otra
    // conexión, y nadie la lee.
    await legacyLayout(store, ws, [
      { name: "reservada", owner: null, rows: 7 },
      { name: "gastos", owner: b, rows: 3 },
    ]);
    const legacy = await store.legacyPlaceOf(ws);
    const both = [legacy.schema, placeA.schema];
    const leftover = await contentOf(legacy.schema, "reservada");

    // A carga un archivo con ese nombre y la carga falla (pasa su tope de filas): su fila lleva
    // el nombre, pero nunca cargó nada.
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
    // La tabla no pasó a su lugar y A no lee ni una fila de ella, ni en esta instancia ni en otra
    // que convierta de cero.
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
    // Sin dueña, no frena la retirada del rol del espacio.
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });

    // Cuando A sí carga la suya, reemplaza a la que llevaba ese nombre, como hacía el formato
    // anterior: A lee su carga y no queda una copia que alguien tenga que resolver.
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

    // Sin convertir, la tabla con dueña sigue allá: no se retira nada.
    expect(await store.legacy.retire(ws)).toEqual({ retired: false, pending: 1 });
    expect(await hasRole(legacy.role)).toBe(true);

    expect(await store.legacy.workspaces()).toContain(ws);
    await store.legacy.convert(ws);
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: true });
    expect(await hasRole(legacy.role)).toBe(false);
    // Lo que no tiene dueña no se borra: queda, sin rol que lo lea.
    expect(await hasSchema(legacy.schema)).toBe(true);
    expect(await contentOf(legacy.schema, "huerfana")).toEqual(orphan);
    // Ya no se cuenta entre los que faltan, aunque su esquema siga. Se puede repetir igual.
    expect(await store.legacy.workspaces()).not.toContain(ws);
    expect(await store.legacy.retire(ws)).toEqual({ retired: true, orphans: 1, removed: false });
    expect(await store.legacy.convert(ws)).toEqual({ moved: 0, replaced: 0, unsettled: 0 });
  }, 60_000);
});
