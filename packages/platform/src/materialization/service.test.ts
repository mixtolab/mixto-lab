/**
 * Loading and removing materializations: the account (`materialization`) and the store say the
 * same, and the audit log notes each change without values. The data is made up.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { sourceErrorClass } from "@mixto/connectors";
import {
  createLogger,
  materializationColumnsDocument,
  resourceLoadDocument,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  connection,
  type DatabaseExecutor,
  materialization,
  user,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { and, eq, sql } from "drizzle-orm";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appFailure, queryStore, sourceFailure } from "../testing/materialization-conformance";
import { createPostgresMaterializationStore, type PostgresMaterializationStore } from "./postgres";
import {
  type MaterializationRecord,
  type MaterializeRequest,
  materialize,
  removeMaterialization,
} from "./service";
import type { MaterializationStore, StoreOwner, StoreRows } from "./types";

let test: TestDatabase;
let store: PostgresMaterializationStore;
const roles = new Set<string>();
/** The stores and pools the tests open, to close them at the end. */
const extraStores: PostgresMaterializationStore[] = [];
const extraPools: Pool[] = [];
/** All the stores of this file derive the read passwords from the same secret. */
const roleSecret = new Uint8Array(randomBytes(32));

beforeAll(async () => {
  test = await createTestDatabase();
  store = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
});

afterAll(async () => {
  await store.close();
  for (const extra of extraStores) await extra.close();
  for (const pool of extraPools) await pool.end();
  await test.drop();
  const admin = new Client({ connectionString: testDatabaseAdminUrl() });
  await admin.connect();
  for (const role of roles) await admin.query(`drop role if exists "${role}"`);
  await admin.end();
});

/** A workspace with a person and two connections. */
async function setting() {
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
  const person = uuidv7();
  await test.db.insert(user).values({ id: person, email: `${person}@ejemplo.test`, name: "Ana" });
  const newConnection = async (name: string) => {
    const id = uuidv7();
    await test.db.insert(connection).values({
      id,
      workspaceId: ws,
      name,
      connectorId: "archivo-de-prueba",
      settingsVersion: 1,
      config: {},
    });
    roles.add((await store.placeOf({ workspaceId: ws, connectionId: id })).role);
    return id;
  };
  return {
    ws,
    person,
    first: await newConnection("Planilla"),
    second: await newConnection("Otra"),
  };
}

const COLUMNS = [
  { name: "producto", type: "text" },
  { name: "unidades", type: "integer" },
] as const;

const auditOf = (ws: string) =>
  test.db.select().from(auditLog).where(eq(auditLog.workspaceId, ws)).orderBy(auditLog.id);

/** The rows of a load, which do not come out until released. */
function heldRows(rows: [string, number][]) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const source = (async function* () {
    await gate;
    yield rows;
  })();
  return { source, release };
}

/** Waits for the workspace's row to be taken by a load. */
async function untilLoading(ws: string): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    const [found] = await test.db
      .select()
      .from(materialization)
      .where(eq(materialization.workspaceId, ws));
    if (found?.status === "loading") return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The load never started");
}

describe("cargar una materialización", () => {
  it("deja la fila lista con sus columnas versionadas y anota la carga", async () => {
    const { ws, person, first } = await setting();
    const row = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [
        [
          ["Mate", 3],
          ["Termo", 1],
        ],
      ],
      sourceFingerprint: "sha256:prueba-1",
      actorId: person,
    });
    expect(row).toMatchObject({
      status: "ready",
      tableName: "ventas",
      rowCount: 2,
      sourceFingerprint: "sha256:prueba-1",
      error: null,
      createdBy: person,
    });
    expect(row.refreshedAt).toBeInstanceOf(Date);
    expect(row.columns).toMatchObject({ schemaVersion: 1 });
    expect(materializationColumnsDocument.parse(row.columns).value.columns).toEqual([
      { name: "producto", type: "text", sourceType: "text" },
      { name: "unidades", type: "integer", sourceType: "bigint" },
    ]);
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select sum(unidades) from ventas",
        )
      ).rows,
    ).toEqual([["4"]]);
    const audit = await auditOf(ws);
    expect(audit.map((entry) => entry.action)).toEqual(["materialization.refreshed"]);
    expect(audit[0]?.after).toEqual({
      table: "ventas",
      connectionId: first,
      rowCount: 2,
      columnCount: 2,
    });
  });

  it("no toma un nombre que ya es de otra conexión", async () => {
    const { ws, person, first, second } = await setting();
    await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    expect(
      await appFailure(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: second,
          table: "ventas",
          columns: COLUMNS,
          rows: [[["Yerba", 9]]],
          actorId: person,
        }),
      ),
    ).toEqual({ code: "conflict", reason: "table_taken" });
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Mate"]]);
  });

  /** A source that delivers nothing until released. */
  it("no empieza una carga mientras otra corre", async () => {
    const { ws, person, first } = await setting();
    const held = heldRows([["Mate", 3]]);
    const slow = materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: held.source,
      actorId: person,
    });
    await untilLoading(ws);
    expect(
      await appFailure(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "ventas",
          columns: COLUMNS,
          rows: [[["Termo", 1]]],
          actorId: person,
        }),
      ),
    ).toEqual({ code: "conflict", reason: "loading" });
    held.release();
    expect((await slow).status).toBe("ready");
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Mate"]]);
  });

  it("una carga que dejó de ser la de la fila no pone su tabla: manda la que tomó el nombre", async () => {
    const { ws, person, first } = await setting();
    await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    const held = heldRows([["Termo", 1]]);
    const late = materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: held.source,
      actorId: person,
    });
    await untilLoading(ws);
    // Another load takes the name while this one is still alive: the row now names the other.
    await test.db
      .update(materialization)
      .set({ loadId: randomUUID(), loadStartedAt: new Date() })
      .where(eq(materialization.workspaceId, ws));
    held.release();
    // The one left behind does not put its table: what is read is still what there was.
    expect(await appFailure(late)).toEqual({ code: "conflict", reason: "loading" });
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Mate"]]);
  });

  it("una carga que se pasa de su plazo se corta, aunque la fuente no conteste", async () => {
    const { ws, person, first } = await setting();
    const before = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    const held = heldRows([["Termo", 1]]);
    const cut = materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: held.source,
      maxLoadMs: 150,
      actorId: person,
    });
    expect(await sourceFailure(cut)).toBe("timeout");
    held.release();
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(eq(materialization.id, before.id));
    expect(row).toMatchObject({ status: "failed", rowCount: 1 });
    expect(row?.error).toMatchObject({ source: { errorClass: "timeout" } });
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Mate"]]);
  });

  it("una carga abandonada (el proceso se cayó) se releva pasada la hora", async () => {
    const { ws, person, first } = await setting();
    const before = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    // What a process that crashed while loading leaves: the row taken two hours ago.
    await test.db
      .update(materialization)
      .set({
        status: "loading",
        loadId: randomUUID(),
        loadStartedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      })
      .where(eq(materialization.id, before.id));
    const taken = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Termo", 1]]],
      actorId: person,
    });
    expect(taken).toMatchObject({ id: before.id, status: "ready", rowCount: 1 });
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Termo"]]);
  });

  it("si la carga falla, la fila queda con el error y los datos anteriores siguen", async () => {
    const { ws, person, first } = await setting();
    const ready = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    const failing = materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Yerba", "99999999999999999999999"]]],
      actorId: person,
    });
    expect(await sourceFailure(failing)).toBe("configuration");
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(eq(materialization.id, ready.id));
    expect(row).toMatchObject({ status: "failed", rowCount: 1 });
    expect(row?.refreshedAt).toEqual(ready.refreshedAt);
    expect(row?.error).toMatchObject({
      code: "source_error",
      source: { errorClass: "configuration" },
    });
    expect(
      (
        await queryStore(
          store,
          { workspaceId: ws, connectionId: first },
          "select producto from ventas",
        )
      ).rows,
    ).toEqual([["Mate"]]);
    expect((await auditOf(ws)).map((entry) => entry.action)).toEqual(["materialization.refreshed"]);
  });

  it("una carga que nunca terminó bien deja la fila sin datos descritos", async () => {
    const { ws, person, first } = await setting();
    const failing = materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Yerba", "99999999999999999999999"]]],
      actorId: person,
    });
    expect(sourceErrorClass(await failing.catch((error: unknown) => error))).toBe("configuration");
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(eq(materialization.workspaceId, ws));
    expect(row).toMatchObject({
      status: "failed",
      refreshedAt: null,
      columns: null,
      rowCount: null,
    });
  });

  /**
   * How the table was read (ADR 0091): it goes with the data it describes, neither before nor
   * after.
   */
  describe("el origen de una tabla que se refresca", () => {
    const FIRST = {
      settingsVersion: 1,
      options: { path: "/pedidos", pagination: "none" },
      typeOverrides: { unidades: "integer" },
    } as const;
    const SECOND = {
      settingsVersion: 1,
      options: { path: "/pedidos", pagination: "cursor" },
      typeOverrides: {},
    } as const;

    const originOf = async (id: string) => {
      const [row] = await test.db.select().from(materialization).where(eq(materialization.id, id));
      return row?.resourceLoad === null || row?.resourceLoad === undefined
        ? null
        : resourceLoadDocument.parse(row.resourceLoad).value;
    };

    it("se anota junto con las columnas, y sin él la tabla queda sin origen", async () => {
      const { ws, person, first } = await setting();
      const withOrigin = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      expect(withOrigin.resourceLoad).toMatchObject({ schemaVersion: 1 });
      expect(await originOf(withOrigin.id)).toEqual(FIRST);
      const without = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "otra",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        actorId: person,
      });
      expect(without.resourceLoad).toBeNull();
    });

    it("una carga que falla deja el origen de antes, con sus datos de antes", async () => {
      const { ws, person, first } = await setting();
      const ready = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      // A load with another origin that fails on the second batch: nothing of its own remains.
      async function* breaking() {
        yield [["Yerba", 9]];
        throw new Error("la fuente cortó a mitad de camino");
      }
      await expect(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "pedidos",
          columns: COLUMNS,
          rows: breaking(),
          resourceLoad: SECOND,
          actorId: person,
        }),
      ).rejects.toThrow("la fuente cortó");
      const [row] = await test.db
        .select()
        .from(materialization)
        .where(eq(materialization.id, ready.id));
      expect(row).toMatchObject({ status: "failed", rowCount: 1 });
      expect(row?.refreshedAt).toEqual(ready.refreshedAt);
      expect(await originOf(ready.id)).toEqual(FIRST);
      expect(
        (
          await queryStore(
            store,
            { workspaceId: ws, connectionId: first },
            "select producto from pedidos",
          )
        ).rows,
      ).toEqual([["Mate"]]);
    });

    it("una carga que termina bien con otro origen lo cambia, y con él las columnas", async () => {
      const { ws, person, first } = await setting();
      const ready = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 1]]],
        resourceLoad: SECOND,
        actorId: person,
      });
      expect(await originOf(ready.id)).toEqual(SECOND);
    });

    it("la base no admite un origen sin una carga terminada que describir", async () => {
      const { ws, first } = await setting();
      await expect(
        test.db.insert(materialization).values({
          workspaceId: ws,
          connectionId: first,
          tableName: "sin_datos",
          status: "loading",
          loadId: uuidv7(),
          loadStartedAt: new Date(),
          resourceLoad: resourceLoadDocument.serialize(FIRST),
        }),
      ).rejects.toMatchObject({
        cause: { constraint: "materialization_resource_load_check" },
      });
    });

    it("un origen que no se puede guardar se rechaza antes de tomar el nombre: la tabla de antes no cambia", async () => {
      const { ws, person, first } = await setting();
      const ready = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      // A connector may declare a text field of more than a thousand characters (`maxLength`), and
      // the `resource-load` document does not admit it. It has to be known before changing the
      // table.
      let asked = false;
      async function* rows() {
        asked = true;
        yield [["Termo", 1]] as [string, number][];
      }
      const failure = await appFailure(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "pedidos",
          columns: COLUMNS,
          rows: rows(),
          resourceLoad: {
            settingsVersion: 1,
            options: { path: `/${"p".repeat(1001)}` },
            typeOverrides: {},
          },
          actorId: person,
        }),
      );
      expect(failure).toMatchObject({
        code: "validation_failed",
        kind: "resource-load",
        reason: "schema_mismatch",
      });
      // Not a single row was asked of the source.
      expect(asked).toBe(false);
      const [row] = await test.db
        .select()
        .from(materialization)
        .where(eq(materialization.id, ready.id));
      // The row was not left taken (`loading`) or changed load: it describes the table there is.
      expect(row).toMatchObject({ status: "ready", loadId: ready.loadId, rowCount: 1 });
      expect(row?.refreshedAt).toEqual(ready.refreshedAt);
      expect(await originOf(ready.id)).toEqual(FIRST);
      expect(
        (
          await queryStore(
            store,
            { workspaceId: ws, connectionId: first },
            "select producto from pedidos",
          )
        ).rows,
      ).toEqual([["Mate"]]);
    });

    it("quien leyó la fila antes de cargar no pisa una carga que terminó entre medio", async () => {
      const { ws, person, first } = await setting();
      const read = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      // Another load changes the origin and finishes, after someone read the row to refresh.
      const changed = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 1]]],
        resourceLoad: SECOND,
        actorId: person,
      });
      let asked = false;
      async function* rows() {
        asked = true;
        yield [["Mate", 4]] as [string, number][];
      }
      // The refresh arrives with what it read (the origin from before): it does not take the name.
      expect(
        await appFailure(
          materialize(test.db, store, {
            workspaceId: ws,
            connectionId: first,
            table: "pedidos",
            columns: COLUMNS,
            rows: rows(),
            resourceLoad: FIRST,
            replaces: { id: read.id, loadId: read.loadId },
            actorId: person,
          }),
        ),
      ).toMatchObject({ code: "conflict", reason: "changed" });
      expect(asked).toBe(false);
      const [row] = await test.db
        .select()
        .from(materialization)
        .where(eq(materialization.id, read.id));
      expect(row).toMatchObject({ status: "ready", loadId: changed.loadId, error: null });
      expect(await originOf(read.id)).toEqual(SECOND);
      expect(
        (
          await queryStore(
            store,
            { workspaceId: ws, connectionId: first },
            "select producto from pedidos",
          )
        ).rows,
      ).toEqual([["Termo"]]);
      // With the row as it is now, it does load.
      const again = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 2]]],
        resourceLoad: SECOND,
        replaces: { id: changed.id, loadId: changed.loadId },
        actorId: person,
      });
      expect(again).toMatchObject({ id: read.id, status: "ready" });
      // A load that failed in between also counts: it took the row and changed its number.
      async function* breaking() {
        yield [["Yerba", 9]] as [string, number][];
        throw new Error("la fuente cortó a mitad de camino");
      }
      await expect(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "pedidos",
          columns: COLUMNS,
          rows: breaking(),
          resourceLoad: FIRST,
          actorId: person,
        }),
      ).rejects.toThrow("la fuente cortó");
      expect(
        await appFailure(
          materialize(test.db, store, {
            workspaceId: ws,
            connectionId: first,
            table: "pedidos",
            columns: COLUMNS,
            rows: [[["Mate", 5]]],
            resourceLoad: SECOND,
            replaces: { id: again.id, loadId: again.loadId },
            actorId: person,
          }),
        ),
      ).toMatchObject({ code: "conflict", reason: "changed" });
    });

    it("quien leyó la fila antes de cargar no vuelve a crear una tabla que se quitó entre medio", async () => {
      const { ws, person, first } = await setting();
      const read = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: FIRST,
        actorId: person,
      });
      await removeMaterialization(test.db, store, {
        workspaceId: ws,
        materializationId: read.id,
        actorId: person,
      });
      const refreshing = {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 4]]],
        resourceLoad: FIRST,
        replaces: { id: read.id, loadId: read.loadId },
        actorId: person,
      } satisfies MaterializeRequest;
      expect(await appFailure(materialize(test.db, store, refreshing))).toMatchObject({
        code: "not_found",
      });
      expect(
        await test.db.select().from(materialization).where(eq(materialization.workspaceId, ws)),
      ).toEqual([]);
      // And if another with the same name was loaded in between, it is not the one that was read
      // either.
      const other = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 1]]],
        resourceLoad: SECOND,
        actorId: person,
      });
      expect(other.id).not.toBe(read.id);
      expect(await appFailure(materialize(test.db, store, refreshing))).toMatchObject({
        code: "not_found",
      });
      expect(await originOf(other.id)).toEqual(SECOND);
      // A reference that is not an identifier is rejected without touching anything.
      expect(
        await appFailure(
          materialize(test.db, store, { ...refreshing, replaces: { id: "x", loadId: null } }),
        ),
      ).toMatchObject({ code: "validation_failed", reason: "invalid_reference" });
    });
  });

  describe("una tabla nueva no reemplaza a una que ya existe", () => {
    const rowsOf = async (ws: string, connectionId: string, table: string) =>
      (await queryStore(store, { workspaceId: ws, connectionId }, `select producto from ${table}`))
        .rows;

    it("con el nombre de una tabla cargada no sigue, dice cuál es y no la toca", async () => {
      const { ws, person, first } = await setting();
      const origin = { settingsVersion: 1, options: { path: "/pedidos" }, typeOverrides: {} };
      const ready = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        resourceLoad: origin,
        onlyNew: true,
        actorId: person,
      });
      let asked = false;
      async function* rows() {
        asked = true;
        yield [["Termo", 1]] as [string, number][];
      }
      expect(
        await appFailure(
          materialize(test.db, store, {
            workspaceId: ws,
            connectionId: first,
            table: "pedidos",
            columns: COLUMNS,
            rows: rows(),
            resourceLoad: { ...origin, options: { path: "/otra-cosa" } },
            onlyNew: true,
            actorId: person,
          }),
        ),
      ).toEqual({ code: "conflict", reason: "table_exists", tableId: ready.id });
      expect(asked).toBe(false);
      const [row] = await test.db
        .select()
        .from(materialization)
        .where(eq(materialization.id, ready.id));
      // It did not even take it: the row is the same, with its load, its time and its origin.
      expect(row).toEqual(ready);
      expect(await rowsOf(ws, first, "pedidos")).toEqual([["Mate"]]);

      // Saying which one it replaces, yes. It is not necessary to say in which state it was seen.
      const replaced = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 1]]],
        resourceLoad: { ...origin, options: { path: "/otra-cosa" } },
        replaces: { id: ready.id },
        actorId: person,
      });
      expect(replaced).toMatchObject({ id: ready.id, status: "ready" });
      expect(await rowsOf(ws, first, "pedidos")).toEqual([["Termo"]]);
      // Also if the last load failed: the table from before is still there and there is something
      // to lose.
      async function* breaking() {
        yield [["Yerba", 9]] as [string, number][];
        throw new Error("la fuente cortó a mitad de camino");
      }
      await expect(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "pedidos",
          columns: COLUMNS,
          rows: breaking(),
          replaces: { id: ready.id },
          actorId: person,
        }),
      ).rejects.toThrow("la fuente cortó");
      expect(
        await appFailure(
          materialize(test.db, store, {
            workspaceId: ws,
            connectionId: first,
            table: "pedidos",
            columns: COLUMNS,
            rows: [[["Mate", 4]]],
            onlyNew: true,
            actorId: person,
          }),
        ),
      ).toMatchObject({ code: "conflict", reason: "table_exists", tableId: ready.id });
      expect(await rowsOf(ws, first, "pedidos")).toEqual([["Termo"]]);
    });

    it("una fila que nunca terminó una carga no tiene nada que perder: se toma", async () => {
      const { ws, person, first } = await setting();
      async function* breaking() {
        yield [["Yerba", 9]] as [string, number][];
        throw new Error("la fuente cortó a mitad de camino");
      }
      await expect(
        materialize(test.db, store, {
          workspaceId: ws,
          connectionId: first,
          table: "pedidos",
          columns: COLUMNS,
          rows: breaking(),
          onlyNew: true,
          actorId: person,
        }),
      ).rejects.toThrow("la fuente cortó");
      const [stub] = await test.db
        .select()
        .from(materialization)
        .where(eq(materialization.workspaceId, ws));
      expect(stub).toMatchObject({ status: "failed", refreshedAt: null });
      const loaded = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        onlyNew: true,
        actorId: person,
      });
      expect(loaded).toMatchObject({ id: stub?.id, status: "ready" });
    });

    it("el nombre de otra conexión sigue siendo de ella, y no se puede pedir las dos cosas", async () => {
      const { ws, person, first, second } = await setting();
      const mine = await materialize(test.db, store, {
        workspaceId: ws,
        connectionId: first,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        actorId: person,
      });
      const other = {
        workspaceId: ws,
        connectionId: second,
        table: "pedidos",
        columns: COLUMNS,
        rows: [[["Termo", 1]]],
        actorId: person,
      } satisfies MaterializeRequest;
      expect(await appFailure(materialize(test.db, store, { ...other, onlyNew: true }))).toEqual({
        code: "conflict",
        reason: "table_taken",
      });
      // Not even saying it replaces it: the table belongs to the other connection.
      expect(
        await appFailure(materialize(test.db, store, { ...other, replaces: { id: mine.id } })),
      ).toEqual({ code: "conflict", reason: "table_taken" });
      expect(
        await appFailure(
          materialize(test.db, store, {
            ...other,
            connectionId: first,
            onlyNew: true,
            replaces: { id: mine.id },
          }),
        ),
      ).toMatchObject({ code: "validation_failed", reason: "invalid_reference" });
      expect(await rowsOf(ws, first, "pedidos")).toEqual([["Mate"]]);
    });
  });

  /**
   * The window between the store changing the table and the row becoming `ready` (from before, with
   * file tables, and task 28 extended it to API ones: ADR 0091). They were two transactions: if the
   * second did not run (the process dies), the table was the new one and the row described the
   * previous one. Since ADR 0069 ("El paso de la cuenta al cargar") the row is marked inside the
   * transaction in which `replaceTable` changes the table. This is the issue's reproduction, as is:
   * it removes every transaction of the account after taking the name. Those that kill the process
   * inside the store transaction are in "la fila de una carga y su tabla se confirman juntas",
   * further down.
   */
  it(" si lo que sigue al cambio de tabla no corre, la fila y la tabla dicen lo mismo", async () => {
    const { ws, person, first } = await setting();
    const FIRST = { settingsVersion: 1, options: { path: "/a" }, typeOverrides: {} };
    const SECOND = { settingsVersion: 1, options: { path: "/b" }, typeOverrides: {} };
    const base = { workspaceId: ws, connectionId: first, table: "pedidos", actorId: person };
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    // The process "dies" after taking the name: no more account transactions run. The first (taking
    // the name) does run.
    let transactions = 0;
    const dying = new Proxy(test.db, {
      get(target, property, receiver) {
        if (property !== "transaction") return Reflect.get(target, property, receiver);
        return (...args: Parameters<typeof target.transaction>) => {
          transactions += 1;
          if (transactions > 1) throw new Error("el proceso murió");
          return target.transaction(...args);
        };
      },
    });
    // A "Change and load again": another resource, other columns. Whether it ends well or not.
    await materialize(dying, store, {
      ...base,
      columns: [
        { name: "articulo", type: "text" },
        { name: "unidades", type: "integer" },
      ],
      rows: [
        [
          ["Termo", 1],
          ["Yerba", 2],
        ],
      ],
      resourceLoad: SECOND,
    }).catch(() => {});
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(eq(materialization.id, ready.id));
    const stored = await queryStore(
      store,
      { workspaceId: ws, connectionId: first },
      "select * from pedidos order by 1",
    );
    const origin =
      row?.resourceLoad === null || row?.resourceLoad === undefined
        ? null
        : resourceLoadDocument.parse(row.resourceLoad).value;
    const described = materializationColumnsDocument
      .parse(row?.columns)
      .value.columns.map((column) => column.name);
    // Either all the new remained, or all of before: never the table of one load with the row of
    // another.
    if (stored.rows.length === 2) {
      expect(stored.rows).toEqual([
        ["Termo", 1],
        ["Yerba", 2],
      ]);
      expect(row).toMatchObject({ status: "ready", rowCount: 2 });
      expect(described).toEqual(["articulo", "unidades"]);
      expect(origin).toEqual(SECOND);
    } else {
      expect(stored.rows).toEqual([["Mate"]]);
      expect(row?.rowCount).toBe(1);
      expect(described).toEqual(["producto"]);
      expect(origin).toEqual(FIRST);
      // And it is not left taken: it can be refreshed or removed without waiting an hour.
      expect(row?.status).not.toBe("loading");
    }
  });

  it("revisa el pedido antes de tocar nada", async () => {
    const { ws, person, first } = await setting();
    const base = {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [],
      actorId: person,
    };
    expect(await appFailure(materialize(test.db, store, { ...base, table: "" }))).toMatchObject({
      reason: "invalid_table_name",
    });
    expect(
      await appFailure(
        materialize(test.db, store, { ...base, sourceFingerprint: "x".repeat(201) }),
      ),
    ).toMatchObject({ reason: "invalid_fingerprint" });
    expect(
      await appFailure(materialize(test.db, store, { ...base, connectionId: "no-es-uuid" })),
    ).toMatchObject({ reason: "invalid_reference" });
    expect(
      await test.db.select().from(materialization).where(eq(materialization.workspaceId, ws)),
    ).toEqual([]);
  });
});

describe("quitar una materialización", () => {
  it("borra la tabla del almacén, después la fila, y lo anota", async () => {
    const { ws, person, first } = await setting();
    const row = await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    await removeMaterialization(test.db, store, {
      workspaceId: ws,
      materializationId: row.id,
      actorId: person,
    });
    expect(
      await sourceFailure(
        queryStore(store, { workspaceId: ws, connectionId: first }, "select * from ventas"),
      ),
    ).toBe("syntax");
    expect(
      await test.db.select().from(materialization).where(eq(materialization.id, row.id)),
    ).toEqual([]);
    const audit = await auditOf(ws);
    expect(audit.map((entry) => entry.action)).toEqual([
      "materialization.refreshed",
      "materialization.deleted",
    ]);
    expect(audit[1]?.before).toEqual({ table: "ventas", connectionId: first, rowCount: 1 });
  });

  it("no encuentra una materialización de otro espacio", async () => {
    const mine = await setting();
    const theirs = await setting();
    const row = await materialize(test.db, store, {
      workspaceId: theirs.ws,
      connectionId: theirs.first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: theirs.person,
    });
    expect(
      await appFailure(
        removeMaterialization(test.db, store, {
          workspaceId: mine.ws,
          materializationId: row.id,
          actorId: mine.person,
        }),
      ),
    ).toEqual({ code: "not_found" });
    expect(
      await appFailure(
        removeMaterialization(test.db, store, {
          workspaceId: mine.ws,
          materializationId: randomUUID(),
          actorId: mine.person,
        }),
      ),
    ).toEqual({ code: "not_found" });
  });

  it("una conexión con materializaciones no se puede borrar hasta quitarlas", async () => {
    const { ws, person, first } = await setting();
    await materialize(test.db, store, {
      workspaceId: ws,
      connectionId: first,
      table: "ventas",
      columns: COLUMNS,
      rows: [[["Mate", 3]]],
      actorId: person,
    });
    await expect(test.db.delete(connection).where(eq(connection.id, first))).rejects.toThrow();
  });

  /**
   * The caller's step on removal (`onRemoved`, review, ADR 0105): the mirror of `onReady`. It is
   * noted with a new person, seen from outside only if the removal committed.
   */
  describe("el paso de quien llama, en la transacción de la baja", () => {
    const stopped = new Error("el paso falló");
    const personOf = (id: string) => test.db.select().from(user).where(eq(user.id, id));
    const newPerson = () => {
      const id = uuidv7();
      return { id, email: `${id}@ejemplo.test`, name: "Paso" };
    };
    const loaded = async () => {
      const context = await setting();
      const owner = { workspaceId: context.ws, connectionId: context.first };
      const row = await materialize(test.db, store, {
        ...owner,
        table: "ventas",
        columns: COLUMNS,
        rows: [[["Mate", 3]]],
        actorId: context.person,
      });
      return { ...context, owner, row };
    };
    const rowOf = (id: string) =>
      test.db.select().from(materialization).where(eq(materialization.id, id));

    it("corre con la fila ya quitada, y lo que anota se confirma junto con la baja", async () => {
      const { ws, person, owner, row } = await loaded();
      const noted = newPerson();
      let seen: MaterializationRecord | undefined;
      let inside: unknown[] | undefined;
      let outside: unknown[] | undefined;
      await removeMaterialization(test.db, store, {
        workspaceId: ws,
        materializationId: row.id,
        actorId: person,
        onRemoved: async (tx, record) => {
          seen = record;
          await tx.insert(user).values(noted);
          // From inside the row is no longer there; from outside it is still there, and what was
          // noted is not seen yet.
          inside = await tx.select().from(materialization).where(eq(materialization.id, row.id));
          outside = [...(await rowOf(row.id)), ...(await personOf(noted.id))];
        },
      });
      expect(seen).toMatchObject({ id: row.id, tableName: "ventas", rowCount: 1 });
      expect(inside).toEqual([]);
      expect(outside).toHaveLength(1);
      expect(await rowOf(row.id)).toEqual([]);
      expect(await personOf(noted.id)).toHaveLength(1);
      expect(await sourceFailure(queryStore(store, owner, "select * from ventas"))).toBe("syntax");
    });

    it("si el paso falla, la tabla y la fila vuelven, lo que anotó no queda y la baja falla con su error", async () => {
      const { ws, person, owner, row } = await loaded();
      const noted = newPerson();
      await expect(
        removeMaterialization(test.db, store, {
          workspaceId: ws,
          materializationId: row.id,
          actorId: person,
          onRemoved: async (tx) => {
            await tx.insert(user).values(noted);
            throw stopped;
          },
        }),
      ).rejects.toBe(stopped);
      expect(await personOf(noted.id)).toEqual([]);
      expect(await rowOf(row.id)).toEqual([row]);
      expect((await queryStore(store, owner, "select producto from ventas")).rows).toEqual([
        ["Mate"],
      ]);
      // Nothing was noted as removed, and it can be removed right away.
      expect((await auditOf(ws)).map((entry) => entry.action)).toEqual([
        "materialization.refreshed",
      ]);
      await removeMaterialization(test.db, store, {
        workspaceId: ws,
        materializationId: row.id,
        actorId: person,
      });
      expect(await rowOf(row.id)).toEqual([]);
    });

    it("una baja que no quita nada, porque otra carga tomó el nombre, no corre el paso", async () => {
      const { ws, person, owner, row } = await loaded();
      let calls = 0;
      // The removal already read the row. Before it reaches the store, a whole reload puts its
      // table.
      const hooked: MaterializationStore = {
        ...store,
        dropTable: async (...args) => {
          await materialize(test.db, store, {
            ...owner,
            table: "ventas",
            columns: COLUMNS,
            rows: [[["Termo", 1]]],
            actorId: person,
          });
          await store.dropTable(...args);
        },
      };
      expect(
        await appFailure(
          removeMaterialization(test.db, hooked, {
            workspaceId: ws,
            materializationId: row.id,
            actorId: person,
            onRemoved: async () => {
              calls += 1;
            },
          }),
        ),
      ).toEqual({ code: "conflict", reason: "loading" });
      expect(calls).toBe(0);
      expect((await queryStore(store, owner, "select producto from ventas")).rows).toEqual([
        ["Termo"],
      ]);
    });
  });
});

describe("la fila de una carga y su tabla se confirman juntas", () => {
  const FIRST = { settingsVersion: 1, options: { path: "/a" }, typeOverrides: {} };
  const SECOND = { settingsVersion: 1, options: { path: "/b" }, typeOverrides: {} };
  const died = new Error("el proceso murió");

  /**
   * A store like another whose `replaceTable` runs what it is told right after the account step,
   * inside the table change transaction: what dies there, dies before committing. It passes the
   * step's transaction, to look at what is seen from inside.
   */
  function afterAccount(
    base: MaterializationStore,
    then: (tx: DatabaseExecutor) => Promise<void>,
  ): MaterializationStore {
    return {
      ...base,
      replaceTable: (request) => {
        const { account } = request;
        if (account === undefined) return base.replaceTable(request);
        return base.replaceTable({
          ...request,
          account: async (tx, loaded) => {
            await account(tx, loaded);
            await then(tx);
          },
        });
      },
    };
  }

  const setUp = async () => {
    const context = await setting();
    const owner = { workspaceId: context.ws, connectionId: context.first };
    const base = {
      workspaceId: context.ws,
      connectionId: context.first,
      table: "pedidos",
      actorId: context.person,
    };
    return { ...context, owner, base };
  };
  const rowOf = async (id: string) => {
    const [row] = await test.db.select().from(materialization).where(eq(materialization.id, id));
    return row;
  };
  const NEW_COLUMNS = [
    { name: "articulo", type: "text" },
    { name: "unidades", type: "integer" },
  ] as const;
  const NEW_ROWS = [
    [
      ["Termo", 1],
      ["Yerba", 2],
    ],
  ] as const;

  it("un refresco que muere con la cuenta ya anotada deja la carga anterior entera, con su fila", async () => {
    const { owner, base } = await setUp();
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    const dying = afterAccount(store, async () => {
      throw died;
    });
    await expect(
      materialize(test.db, dying, {
        ...base,
        columns: NEW_COLUMNS,
        rows: NEW_ROWS,
        resourceLoad: SECOND,
      }),
    ).rejects.toBe(died);
    // The table is the one from before, and the row says what it did before: columns, count, time
    // and origin.
    expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Mate"]]);
    const row = await rowOf(ready.id);
    expect(row).toMatchObject({ rowCount: 1, status: "failed", loadId: expect.any(String) });
    expect(row?.refreshedAt).toEqual(ready.refreshedAt);
    expect(row?.columns).toEqual(ready.columns);
    expect(row?.resourceLoad).toEqual(ready.resourceLoad);
    expect(resourceLoadDocument.parse(row?.resourceLoad).value).toEqual(FIRST);
    // It is not left taken: it can be refreshed again right away, without waiting an hour.
    const again = await materialize(test.db, store, {
      ...base,
      columns: NEW_COLUMNS,
      rows: NEW_ROWS,
      resourceLoad: SECOND,
      replaces: { id: ready.id },
    });
    expect(again).toMatchObject({ status: "ready", rowCount: 2 });
    expect((await queryStore(store, owner, "select * from pedidos order by 1")).rows).toEqual([
      ["Termo", 1],
      ["Yerba", 2],
    ]);
  });

  it("una primera carga que muere con la cuenta ya anotada no deja una tabla que la fila no describe", async () => {
    const { owner, base } = await setUp();
    const dying = afterAccount(store, async () => {
      throw died;
    });
    await expect(
      materialize(test.db, dying, {
        ...base,
        columns: NEW_COLUMNS,
        rows: NEW_ROWS,
        resourceLoad: SECOND,
        onlyNew: true,
      }),
    ).rejects.toBe(died);
    // Without a table to query, and the row does not say there is a finished load.
    expect(await sourceFailure(queryStore(store, owner, "select * from pedidos"))).toBe("syntax");
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(
        and(
          eq(materialization.workspaceId, base.workspaceId),
          eq(materialization.tableName, "pedidos"),
        ),
      );
    expect(row).toMatchObject({ status: "failed", refreshedAt: null, resourceLoad: null });
    // A new load with that name takes it: there was nothing to lose.
    const taken = await materialize(test.db, store, {
      ...base,
      columns: NEW_COLUMNS,
      rows: NEW_ROWS,
      onlyNew: true,
    });
    expect(taken).toMatchObject({ status: "ready", rowCount: 2 });
    // And since a load finished, a new table with that name no longer takes it without warning.
    expect(
      await appFailure(
        materialize(test.db, store, {
          ...base,
          columns: NEW_COLUMNS,
          rows: NEW_ROWS,
          onlyNew: true,
        }),
      ),
    ).toMatchObject({ code: "conflict", reason: "table_exists" });
  });

  it("si la respuesta del almacén se pierde tras confirmar, la carga terminó y la fila no pasa a fallida", async () => {
    const { owner, base } = await setUp();
    await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    // The store commits the transaction and the connection drops before the response arrives.
    const lost: MaterializationStore = {
      ...store,
      replaceTable: async (request) => {
        await store.replaceTable(request);
        throw died;
      },
    };
    const row = await materialize(test.db, lost, {
      ...base,
      columns: NEW_COLUMNS,
      rows: NEW_ROWS,
      resourceLoad: SECOND,
    });
    expect(row).toMatchObject({ status: "ready", rowCount: 2, error: null });
    expect(resourceLoadDocument.parse(row.resourceLoad).value).toEqual(SECOND);
    expect((await queryStore(store, owner, "select * from pedidos order by 1")).rows).toEqual([
      ["Termo", 1],
      ["Yerba", 2],
    ]);
  });

  it("un almacén que cambia la tabla sin correr el paso de la cuenta es una falla que se dice", async () => {
    const { base } = await setUp();
    const careless: MaterializationStore = {
      ...store,
      replaceTable: (request) => {
        const { account: _skipped, ...rest } = request;
        return store.replaceTable(rest);
      },
    };
    expect(
      await appFailure(
        materialize(test.db, careless, { ...base, columns: NEW_COLUMNS, rows: NEW_ROWS }),
      ),
    ).toMatchObject({ code: "internal" });
  });

  it("si otra carga tomó el nombre mientras esta corría, la tabla de la otra queda y esta no pone nada", async () => {
    const { ws, owner, base } = await setUp();
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    const held = heldRows([["Termo", 1]]);
    // A load abandoned (61 minutes ago) that is still alive, and another that takes its place and
    // finishes.
    const late = materialize(test.db, store, {
      ...base,
      columns: COLUMNS,
      rows: held.source,
      resourceLoad: SECOND,
      replaces: { id: ready.id },
      now: () => new Date(Date.now() - 61 * 60_000),
    });
    late.catch(() => {});
    await untilLoading(ws);
    const winner = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "otro", type: "text" }],
      rows: [[["Gana"]]],
      resourceLoad: FIRST,
      replaces: { id: ready.id },
    });
    held.release();
    expect(await appFailure(late)).toMatchObject({ code: "conflict" });
    expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Gana"]]);
    expect(await rowOf(ready.id)).toMatchObject({
      status: "ready",
      rowCount: 1,
      loadId: winner.loadId,
    });
  });

  /**
   * From the review. The ones above kill the load with the step already run, and pass the same if
   * the step runs in a transaction of its own before changing the table (or after): there the
   * process can die between the two. This one looks, with the step already run and the transaction
   * uncommitted, at what is seen through the step's transaction and what is seen from outside.
   * Through the step's, the row is already ready and the table is already this load's: the table
   * change was made in that same transaction. From outside, both are still the previous ones:
   * nothing was committed.
   */
  it("el paso corre en la transacción que cambia la tabla: adentro ya se ve la carga nueva entera, y afuera todavía la anterior entera", async () => {
    const { owner, base } = await setUp();
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    const { schema } = await store.placeOf(owner);
    /** The row and the load number noted on the table, seen by whoever is told. */
    const seenThrough = async (through: DatabaseExecutor) => {
      const [row] = await through
        .select()
        .from(materialization)
        .where(eq(materialization.id, ready.id));
      const noted = await through.execute<{ load: string | null }>(sql`
        select obj_description(c.oid, 'pg_class') as load
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = ${schema} and c.relname = 'pedidos' and c.relkind in ('r', 'p')`);
      return { status: row?.status, rowCount: row?.rowCount, table: noted.rows[0]?.load };
    };
    let inside: Awaited<ReturnType<typeof seenThrough>> | undefined;
    let outside: Awaited<ReturnType<typeof seenThrough>> | undefined;
    const watched = afterAccount(store, async (tx) => {
      inside = await seenThrough(tx);
      outside = await seenThrough(test.db);
    });
    const row = await materialize(test.db, watched, {
      ...base,
      columns: NEW_COLUMNS,
      rows: NEW_ROWS,
      resourceLoad: SECOND,
      replaces: { id: ready.id },
    });
    expect(row.loadId).not.toBe(ready.loadId);
    expect(inside).toEqual({ status: "ready", rowCount: 2, table: row.loadId });
    expect(outside).toEqual({ status: "loading", rowCount: 1, table: ready.loadId });
    // Committed, outside one sees the same that was seen inside.
    expect(await seenThrough(test.db)).toEqual(inside);
  });

  /**
   * The caller's step (`onReady`, another change, ADR 0105): a write of theirs in the same transaction. It
   * is noted with a new person, seen from outside only if the load committed.
   */
  describe("el paso de quien llama, en la misma transacción", () => {
    const personOf = (id: string) => test.db.select().from(user).where(eq(user.id, id));
    const newPerson = () => {
      const id = uuidv7();
      return { id, email: `${id}@ejemplo.test`, name: "Paso" };
    };

    it("corre con la fila ya lista, y lo que anota se confirma junto con la tabla", async () => {
      const { owner, base } = await setUp();
      const noted = newPerson();
      let seen: MaterializationRecord | undefined;
      let outside: unknown[] | undefined;
      const row = await materialize(test.db, store, {
        ...base,
        columns: NEW_COLUMNS,
        rows: NEW_ROWS,
        onlyNew: true,
        onReady: async (tx, record) => {
          seen = record;
          await tx.insert(user).values(noted);
          // From inside one sees what was noted and the row ready; from outside nothing yet.
          const [inside] = await tx.select().from(user).where(eq(user.id, noted.id));
          expect(inside?.id).toBe(noted.id);
          outside = await personOf(noted.id);
        },
      });
      expect(seen).toEqual(row);
      expect(seen).toMatchObject({ status: "ready", rowCount: 2 });
      expect(outside).toEqual([]);
      expect(await personOf(noted.id)).toHaveLength(1);
      expect((await queryStore(store, owner, "select * from pedidos order by 1")).rows).toEqual([
        ["Termo", 1],
        ["Yerba", 2],
      ]);
    });

    it("si el paso falla, la tabla, la fila y lo que anotó vuelven a lo de antes, y la carga falla con su error", async () => {
      const { owner, base } = await setUp();
      const ready = await materialize(test.db, store, {
        ...base,
        columns: [{ name: "producto", type: "text" }],
        rows: [[["Mate"]]],
        resourceLoad: FIRST,
      });
      const noted = newPerson();
      await expect(
        materialize(test.db, store, {
          ...base,
          columns: NEW_COLUMNS,
          rows: NEW_ROWS,
          resourceLoad: SECOND,
          replaces: { id: ready.id },
          onReady: async (tx) => {
            await tx.insert(user).values(noted);
            throw died;
          },
        }),
      ).rejects.toBe(died);
      expect(await personOf(noted.id)).toEqual([]);
      expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Mate"]]);
      const row = await rowOf(ready.id);
      expect(row).toMatchObject({ rowCount: 1, status: "failed" });
      expect(row?.refreshedAt).toEqual(ready.refreshedAt);
      expect(row?.columns).toEqual(ready.columns);
      expect(row?.resourceLoad).toEqual(ready.resourceLoad);
      // It is not left taken: it can be loaded again right away.
      const again = await materialize(test.db, store, {
        ...base,
        columns: NEW_COLUMNS,
        rows: NEW_ROWS,
        replaces: { id: ready.id },
        onReady: async (tx) => {
          await tx.insert(user).values(noted);
        },
      });
      expect(again).toMatchObject({ status: "ready", rowCount: 2 });
      expect(await personOf(noted.id)).toHaveLength(1);
    });

    it("si el proceso muere después del paso y antes de confirmar, tampoco queda lo que anotó", async () => {
      const { owner, base } = await setUp();
      const noted = newPerson();
      const dying = afterAccount(store, async () => {
        throw died;
      });
      await expect(
        materialize(test.db, dying, {
          ...base,
          columns: NEW_COLUMNS,
          rows: NEW_ROWS,
          onlyNew: true,
          onReady: async (tx) => {
            await tx.insert(user).values(noted);
          },
        }),
      ).rejects.toBe(died);
      expect(await personOf(noted.id)).toEqual([]);
      expect(await sourceFailure(queryStore(store, owner, "select * from pedidos"))).toBe("syntax");
    });

    it("una carga que falla antes de cambiar la tabla no corre el paso", async () => {
      const { base } = await setUp();
      let calls = 0;
      const broken = new Error("la fuente se cayó");
      await expect(
        materialize(test.db, store, {
          ...base,
          columns: NEW_COLUMNS,
          rows: (async function* () {
            yield [["Termo", 1]];
            throw broken;
          })(),
          onlyNew: true,
          onReady: async () => {
            calls += 1;
          },
        }),
      ).rejects.toBe(broken);
      expect(calls).toBe(0);
    });

    it("si otra carga tomó el nombre mientras esta corría, el paso se deshace con ella", async () => {
      const { ws, base } = await setUp();
      const held = heldRows([["Termo", 1]]);
      const noted = newPerson();
      const slow = materialize(test.db, store, {
        ...base,
        columns: NEW_COLUMNS,
        rows: held.source,
        onlyNew: true,
        onReady: async (tx) => {
          await tx.insert(user).values(noted);
        },
      });
      await untilLoading(ws);
      // Another load takes over (the one above passed the hour): the row already names the other.
      await test.db
        .update(materialization)
        .set({ loadId: randomUUID() })
        .where(eq(materialization.workspaceId, ws));
      held.release();
      expect(await appFailure(slow)).toEqual({ code: "conflict", reason: "loading" });
      expect(await personOf(noted.id)).toEqual([]);
    });
  });

  /**
   * From the review. The store checks that the row names this load before changing the table,
   * without taking it. Between that look and the account step another load may take the name
   * (taking it does not ask for the connection lock): the only thing that prevents marking the
   * other's row ready is that the step demands this load's number. The test above does not get
   * here: that one is stopped by the store's look.
   */
  it("si otra carga toma el nombre entre la mirada del almacén y el paso de la cuenta, el paso no marca la fila de la otra y la tabla no cambia", async () => {
    const { owner, base } = await setUp();
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    // The other load warns when it has already taken the name (it asks for its rows after taking
    // it) and does not go on until released.
    let claimed: () => void = () => {};
    const taken = new Promise<void>((resolve) => {
      claimed = resolve;
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const otherRows = (async function* () {
      claimed();
      await gate;
      yield [["Gana"]];
    })();
    let other: Promise<MaterializationRecord> | undefined;
    const raced: MaterializationStore = {
      ...store,
      replaceTable: (request) => {
        const { account } = request;
        if (account === undefined) return store.replaceTable(request);
        return store.replaceTable({
          ...request,
          account: async (tx, loaded) => {
            // Here the store already saw that the row named this load and already changed the
            // table.
            other = materialize(test.db, store, {
              ...base,
              columns: [{ name: "otro", type: "text" }],
              rows: otherRows,
              resourceLoad: FIRST,
              replaces: { id: ready.id },
            });
            // If the other failed before taking the name, it is not waited for forever.
            await Promise.race([taken, other]);
            await account(tx, loaded);
          },
        });
      },
    };
    // This load was given up as abandoned (61 minutes ago) and is still alive: that is why the
    // other takes over.
    const late = materialize(test.db, raced, {
      ...base,
      columns: NEW_COLUMNS,
      rows: NEW_ROWS,
      resourceLoad: SECOND,
      replaces: { id: ready.id },
      now: () => new Date(Date.now() - 61 * 60_000),
    });
    expect(await appFailure(late)).toMatchObject({ code: "conflict", reason: "loading" });
    // The table is the one from before, and the row belongs to the other load, in progress, with
    // all from before.
    expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Mate"]]);
    const between = await rowOf(ready.id);
    expect(between).toMatchObject({ status: "loading", rowCount: 1, error: null });
    expect(between?.loadId).not.toBe(ready.loadId);
    expect(between?.refreshedAt).toEqual(ready.refreshedAt);
    expect(between?.columns).toEqual(ready.columns);
    expect(resourceLoadDocument.parse(between?.resourceLoad).value).toEqual(FIRST);
    // The other finishes and rules.
    release();
    if (other === undefined) throw new Error("The other load never started");
    const winner = await other;
    expect(winner.loadId).toBe(between?.loadId);
    expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Gana"]]);
    expect(await rowOf(ready.id)).toMatchObject({
      status: "ready",
      rowCount: 1,
      loadId: winner.loadId,
    });
  });

  /**
   * From the review. Since the account step also demands the load number, the tests of a superseded
   * load pass the same without the store's look. The look is still the only thing that protects
   * whoever loads with a number and without a step (`ReplaceTableRequest.loadId`).
   */
  it("el almacén no pone la tabla de una carga que la fila ya no nombra, tampoco sin paso de la cuenta", async () => {
    const { owner, base } = await setUp();
    const ready = await materialize(test.db, store, {
      ...base,
      columns: [{ name: "producto", type: "text" }],
      rows: [[["Mate"]]],
      resourceLoad: FIRST,
    });
    expect(
      await appFailure(
        store.replaceTable({
          ...owner,
          table: "pedidos",
          loadId: randomUUID(),
          columns: NEW_COLUMNS,
          rows: NEW_ROWS,
        }),
      ),
    ).toMatchObject({ code: "conflict", reason: "loading" });
    expect((await queryStore(store, owner, "select * from pedidos")).rows).toEqual([["Mate"]]);
    expect(await rowOf(ready.id)).toMatchObject({
      status: "ready",
      rowCount: 1,
      loadId: ready.loadId,
    });
  });
});

describe("la baja y una carga a la vez", () => {
  const silent = createLogger({ sink: () => {} });

  /**
   * A store like another that runs something right before and right after its `dropTable`, the
   * first time it is called. It passes everything it receives, also what the account does with the
   * removal.
   */
  function aroundDrop(
    base: MaterializationStore,
    hooks: { readonly before?: () => Promise<void>; readonly after?: () => Promise<void> },
  ): MaterializationStore {
    let spent = false;
    return {
      ...base,
      async dropTable(...args) {
        const first = !spent;
        spent = true;
        if (first) await hooks.before?.();
        await base.dropTable(...args);
        if (first) await hooks.after?.();
      },
    };
  }

  /** What there is under a name: the account row, and the table with the load number noted. */
  async function stateOf(owner: StoreOwner, table: string) {
    const [row] = await test.db
      .select()
      .from(materialization)
      .where(
        and(
          eq(materialization.workspaceId, owner.workspaceId),
          eq(materialization.tableName, table),
        ),
      );
    const { schema } = await store.placeOf(owner);
    const found = await test.db.$client.query<{ load: string | null }>(
      `select obj_description(c.oid, 'pg_class') as load
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
      [schema, table],
    );
    return { row, stored: found.rows[0] };
  }

  /**
   * The row and the table say the same: without a row there is no table; a ready row names the load
   * that wrote its table; a row that ever finished a load has a table to read.
   */
  async function expectAgreement(owner: StoreOwner, table: string): Promise<void> {
    const { row, stored } = await stateOf(owner, table);
    if (row === undefined) {
      expect(stored, "una tabla sin su fila").toBeUndefined();
      return;
    }
    if (row.status === "ready") {
      expect(stored?.load, "una fila lista sin la tabla de su carga").toBe(row.loadId);
    } else if (row.refreshedAt !== null) {
      expect(stored, "una fila que terminó una carga, sin tabla").toBeDefined();
    }
  }

  const loadOf = (owner: StoreOwner, rows: StoreRows, extra: Partial<MaterializeRequest> = {}) =>
    materialize(test.db, store, {
      ...owner,
      table: "ventas",
      columns: COLUMNS,
      rows,
      actorId: null,
      ...extra,
    });

  it("una carga entera entre la lectura y la baja: la baja no se lleva la tabla nueva", async () => {
    const { ws, person, first } = await setting();
    const owner = { workspaceId: ws, connectionId: first };
    const before = await loadOf(owner, [[["Mate", 3]]]);
    // The removal already read the row. Before it reaches the store, a whole reload puts its table
    // and leaves the row ready with its number.
    const hooked = aroundDrop(store, {
      before: async () => {
        await loadOf(owner, [[["Termo", 1]]]);
      },
    });
    expect(
      await appFailure(
        removeMaterialization(test.db, hooked, {
          workspaceId: ws,
          materializationId: before.id,
          actorId: person,
        }),
      ),
    ).toEqual({ code: "conflict", reason: "loading" });
    await expectAgreement(owner, "ventas");
    const { row } = await stateOf(owner, "ventas");
    expect(row).toMatchObject({ id: before.id, status: "ready", rowCount: 1 });
    expect((await queryStore(store, owner, "select producto from ventas")).rows).toEqual([
      ["Termo"],
    ]);
    // Nothing was noted as removed.
    expect((await auditOf(ws)).map((entry) => entry.action)).toEqual([
      "materialization.refreshed",
      "materialization.refreshed",
    ]);
  });

  it("una carga que toma el nombre antes de la baja: lo cargado antes se sigue leyendo hasta que la carga pone lo suyo", async () => {
    const { ws, person, first } = await setting();
    const owner = { workspaceId: ws, connectionId: first };
    const before = await loadOf(owner, [[["Mate", 3]]]);
    const held = heldRows([["Termo", 1]]);
    let reload: Promise<unknown> = Promise.resolve();
    // The removal already read the row. Before it reaches the store, a reload takes the name.
    const hooked = aroundDrop(store, {
      before: async () => {
        reload = loadOf(owner, held.source);
        reload.catch(() => {});
        await untilLoading(ws);
      },
    });
    expect(
      await appFailure(
        removeMaterialization(test.db, hooked, {
          workspaceId: ws,
          materializationId: before.id,
          actorId: person,
        }),
      ),
    ).toEqual({ code: "conflict", reason: "loading" });
    // The row says "loading" over what finished before: that is still read.
    await expectAgreement(owner, "ventas");
    expect((await queryStore(store, owner, "select producto from ventas")).rows).toEqual([
      ["Mate"],
    ]);
    held.release();
    expect(await reload).toMatchObject({ status: "ready", rowCount: 1 });
    await expectAgreement(owner, "ventas");
    expect((await queryStore(store, owner, "select producto from ventas")).rows).toEqual([
      ["Termo"],
    ]);
  });

  it("una carga vieja que sigue viva y termina después de la baja no deja su tabla sin fila", async () => {
    const { ws, person, first } = await setting();
    const owner = { workspaceId: ws, connectionId: first };
    await loadOf(owner, [[["Mate", 3]]]);
    const held = heldRows([["Termo", 1]]);
    // The reload started 61 minutes ago: for the account it is already abandoned, but it is still
    // alive.
    const late = loadOf(owner, held.source, { now: () => new Date(Date.now() - 61 * 60_000) });
    late.catch(() => {});
    await untilLoading(ws);
    const { row } = await stateOf(owner, "ventas");
    if (row === undefined) throw new Error("The materialization row is missing");
    // The old load finishes right when the removal already dropped the table.
    const hooked = aroundDrop(store, {
      after: async () => {
        held.release();
        await late.then(
          () => {},
          () => {},
        );
      },
    });
    await removeMaterialization(test.db, hooked, {
      workspaceId: ws,
      materializationId: row.id,
      actorId: person,
    });
    await expectAgreement(owner, "ventas");
    expect(await stateOf(owner, "ventas")).toEqual({ row: undefined, stored: undefined });
    expect(await appFailure(late)).toEqual({ code: "conflict", reason: "loading" });
  });

  /** Waits for someone of this database to be waiting for one of the app's locks. */
  async function untilWaitingForStoreLock(): Promise<void> {
    for (let tries = 0; tries < 250; tries += 1) {
      const found = await test.db.$client.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
           and query like '%mixto_lock%for update'`,
      );
      if ((found.rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Nobody waited for the store lock");
  }

  it("con la base en repeatable read, la carga vieja igual ve que la baja se llevó su fila", async () => {
    // A store whose database opens each transaction in `repeatable read`, as whoever operates it
    // may leave it for the database or for the role.
    const pool = new Pool({
      connectionString: test.url,
      options: "-c default_transaction_isolation=repeatable\\ read",
    });
    extraPools.push(pool);
    const isolation = await pool.query<{ level: string }>(
      "select current_setting('default_transaction_isolation') as level",
    );
    expect(isolation.rows[0]?.level).toBe("repeatable read");
    const strict = createPostgresMaterializationStore({
      pool,
      databaseUrl: test.url,
      roleSecret,
      readerPoolMax: 2,
      logger: silent,
    });
    extraStores.push(strict);
    const { ws, person, first } = await setting();
    const owner = { workspaceId: ws, connectionId: first };
    const load = (rows: StoreRows, extra: Partial<MaterializeRequest> = {}) =>
      materialize(test.db, strict, {
        ...owner,
        table: "ventas",
        columns: COLUMNS,
        rows,
        actorId: null,
        ...extra,
      });
    await load([[["Mate", 3]]]);
    const held = heldRows([["Termo", 1]]);
    // The reload started 61 minutes ago: for the account it is already abandoned, but it is still
    // alive.
    const late = load(held.source, { now: () => new Date(Date.now() - 61 * 60_000) });
    late.catch(() => {});
    await untilLoading(ws);
    const { row } = await stateOf(owner, "ventas");
    if (row === undefined) throw new Error("The materialization row is missing");
    // With the removal inside (the table dropped and the connection lock taken), the old load
    // finishes reading and stays waiting for that lock: its transaction already started, before the
    // removal takes the row.
    const hooked: MaterializationStore = {
      ...strict,
      async dropTable(dropOwner, table, options) {
        await strict.dropTable(dropOwner, table, {
          account: async (tx) => {
            held.release();
            await untilWaitingForStoreLock();
            await options?.account?.(tx);
          },
        });
      },
    };
    await removeMaterialization(test.db, hooked, {
      workspaceId: ws,
      materializationId: row.id,
      actorId: person,
    });
    expect(await appFailure(late)).toEqual({ code: "conflict", reason: "loading" });
    await expectAgreement(owner, "ventas");
    expect(await stateOf(owner, "ventas")).toEqual({ row: undefined, stored: undefined });
  });
});
