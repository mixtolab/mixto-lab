/**
 * Conformance suite of the materialization store (ADR 0033 and 0064): what every implementation
 * meets, whether in the app database or in an embedded analytics engine. What is particular to each
 * (how it isolates, which names it reserves) goes in its own tests.
 *
 * Tables belong to the connection that loaded them: a session of one connection does not see
 * another's, nor those of another connection of the same workspace.
 *
 * The data is made up.
 */
import {
  type CommonValue,
  type ExecutionLimits,
  type Row,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { isAppError, uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type {
  MaterializationStore,
  ReplaceTableResult,
  SavedDatasetsOwner,
  StoreColumn,
  StoreOwner,
  StorePlaceOwner,
  StoreSession,
} from "../materialization/types";

export interface MaterializationStoreHarness {
  readonly store: MaterializationStore;
  /**
   * A new connection for a test: of that workspace, or of a new one if none is said. The harness
   * cleans it on finishing.
   */
  newConnection(workspaceId?: string): Promise<StoreOwner>;
  /** The place of a workspace's saved datasets (ADR 0269), also cleaned on finishing. */
  savedDatasetsOf(workspaceId: string): Promise<SavedDatasetsOwner>;
}

const LIMITS: ExecutionLimits = { maxRows: 10_000, maxBatchRows: 500, timeoutMs: 20_000 };

const live = () => ({ signal: new AbortController().signal });

/** Runs a query in a new session and returns columns and rows. */
export async function queryStore(
  store: MaterializationStore,
  owner: StorePlaceOwner,
  sql: string,
): Promise<{ columns: readonly { name: string; type: string }[]; rows: Row[] }> {
  const session = await store.openSession(owner);
  try {
    return await queryIn(session, sql);
  } finally {
    await session.close();
  }
}

export async function queryIn(
  session: StoreSession,
  sql: string,
): Promise<{ columns: readonly { name: string; type: string }[]; rows: Row[] }> {
  const cursor = await session.execute({ sql, params: [], limits: LIMITS }, live());
  const rows: Row[] = [];
  try {
    for (;;) {
      const batch = await cursor.next();
      if (batch === null) break;
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { columns: cursor.columns, rows };
}

/** The source error with which something fails, or `null` if it does not fail that way. */
export async function sourceFailure(work: Promise<unknown>): Promise<SourceErrorClass | null> {
  try {
    await work;
  } catch (error) {
    return sourceErrorClass(error);
  }
  throw new Error("It was expected to fail");
}

/** The reason (`details.reason`) of an app error. */
export async function appFailure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, ...error.details };
  }
  throw new Error("It was expected to fail");
}

/** A column of each common type, with the two forms of date and time. */
export const ALL_TYPES: readonly StoreColumn[] = [
  { name: "nombre", type: "text" },
  { name: "unidades", type: "integer" },
  { name: "precio", type: "decimal" },
  { name: "peso", type: "float" },
  { name: "activo", type: "boolean" },
  { name: "dia", type: "date" },
  { name: "registrado", type: "datetime" },
  { name: "hora local", type: "datetime" },
  { name: "apertura", type: "time" },
  { name: "detalle", type: "json" },
  { name: "firma", type: "binary" },
];

export const ALL_TYPES_ROWS: readonly (readonly CommonValue[])[] = [
  [
    "Tetera de barro, 'grande' y \"azul\" \\ ñandú",
    42,
    "12345.6789",
    1.5,
    true,
    "2026-03-15",
    "2026-03-15T10:20:30.123Z",
    "2026-03-15T10:20:30",
    "08:30:00",
    { forma: ["redonda", 2, null], nueva: true },
    "AQID/w==",
  ],
  [
    "Taza",
    "9007199254740993",
    "-0.5",
    0.1,
    false,
    "1999-12-31",
    "1999-12-31T23:59:59Z",
    "1999-12-31T23:59:59.5",
    "23:59:59.25",
    [1, "dos"],
    "",
  ],
  [null, null, null, null, null, null, null, null, null, null, null],
];

const ORDERED = 'select * from "inventario" order by "nombre" desc nulls last';

export function describeMaterializationStoreConformance(
  name: string,
  setup: () => Promise<MaterializationStoreHarness>,
): void {
  describe(`almacén de materialización: ${name}`, () => {
    it("carga los diez tipos y los devuelve iguales por SQL", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const result = await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: ALL_TYPES,
        rows: [ALL_TYPES_ROWS],
      });
      expect(result.rowCount).toBe(3);
      expect(result.columns.map((column) => [column.name, column.type])).toEqual(
        ALL_TYPES.map((column) => [column.name, column.type]),
      );
      for (const column of result.columns) expect(column.sourceType.length).toBeGreaterThan(0);

      const read = await queryStore(store, ws, ORDERED);
      expect(read.columns.map((column) => [column.name, column.type])).toEqual(
        ALL_TYPES.map((column) => [column.name, column.type]),
      );
      expect(read.rows).toEqual([ALL_TYPES_ROWS[0], ALL_TYPES_ROWS[1], ALL_TYPES_ROWS[2]]);
    });

    it("el fin del día se guarda y vuelve igual, en `time` y en la columna que ordena", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "turnos",
        columns: [
          { name: "id", type: "integer" },
          { name: "cierre", type: "time" },
        ],
        rows: [
          [
            [1, "24:00:00"],
            [2, "23:59:59.999999"],
            [3, "00:00:00"],
            [4, null],
          ],
        ],
      });
      const ordered = await queryStore(
        store,
        ws,
        'select id, cierre from "turnos" order by cierre desc nulls last',
      );
      expect(ordered.rows).toEqual([
        [1, "24:00:00"],
        [2, "23:59:59.999999"],
        [3, "00:00:00"],
        [4, null],
      ]);
      // Filtering and comparing: the end of the day is greater than any time of the day.
      const filtered = await queryStore(
        store,
        ws,
        `select id from "turnos" where cierre > time '23:59:59.999999' or cierre = time '24:00:00' order by id`,
      );
      expect(filtered.rows).toEqual([[1]]);
    });

    it("describe las tablas de la conexión por su nombre", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "Ventas del Mes",
        columns: [
          { name: "Producto", type: "text" },
          { name: "cantidad", type: "integer" },
        ],
        rows: [[["Mate", 3]]],
      });
      const session = await store.openSession(ws);
      try {
        const catalog = await session.introspect({ maxResources: 10 }, live());
        expect(catalog.truncated).toBe(false);
        expect(catalog.resources.map((resource) => resource.path)).toEqual([["Ventas del Mes"]]);
        expect(catalog.resources[0]?.columns?.map((column) => [column.name, column.type])).toEqual([
          ["Producto", "text"],
          ["cantidad", "integer"],
        ]);
        const read = await queryIn(session, 'select "Producto", cantidad from "Ventas del Mes"');
        expect(read.rows).toEqual([["Mate", 3]]);
      } finally {
        await session.close();
      }
    });

    it("reemplazar cambia la tabla entera, columnas incluidas", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: ALL_TYPES,
        rows: [ALL_TYPES_ROWS],
      });
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "nombre", type: "text" }],
        rows: (async function* () {
          yield [["Plato"]];
          yield [["Cuchara"], ["Olla"]];
        })(),
      });
      const read = await queryStore(store, ws, ORDERED);
      expect(read.columns.map((column) => column.name)).toEqual(["nombre"]);
      expect(read.rows).toEqual([["Plato"], ["Olla"], ["Cuchara"]]);
    });

    it("si la carga falla a medias, la tabla anterior queda como estaba", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "nombre", type: "text" }],
        rows: [[["Plato"]]],
      });
      const broken = (async function* () {
        yield [["Cuchara"]];
        throw new Error("The file was cut");
      })();
      await expect(
        store.replaceTable({
          ...ws,
          table: "inventario",
          columns: [{ name: "nombre", type: "text" }],
          rows: broken,
        }),
      ).rejects.toThrow();
      expect((await queryStore(store, ws, ORDERED)).rows).toEqual([["Plato"]]);
    });

    it("un valor que no cabe en su tipo es un error de configuración y no cambia nada", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "unidades", type: "integer" }],
        rows: [[[1]]],
      });
      const tooBig = store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "unidades", type: "integer" }],
        rows: [[[2], ["99999999999999999999999"]]],
      });
      expect(await sourceFailure(tooBig)).toBe("configuration");
      const nul = store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "unidades", type: "text" }],
        rows: [[["con\u0000nulo"]]],
      });
      expect(await sourceFailure(nul)).toBe("configuration");
      expect((await queryStore(store, ws, 'select * from "inventario"')).rows).toEqual([[1]]);
    });

    it("una columna de fechas y horas toma la forma de su primer valor", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      // Empty in the first thousands of rows and then with instants: nothing is lost.
      const empties: CommonValue[][] = Array.from({ length: 6000 }, (_, index) => [index, null]);
      await store.replaceTable({
        ...ws,
        table: "bajas",
        columns: [
          { name: "n", type: "integer" },
          { name: "fecha de baja", type: "datetime" },
        ],
        rows: [empties, [[6000, "2026-01-02T03:04:05Z"]]],
      });
      const read = await queryStore(
        store,
        ws,
        'select n, "fecha de baja" from "bajas" where "fecha de baja" is not null',
      );
      expect(read.rows).toEqual([[6000, "2026-01-02T03:04:05Z"]]);

      const mixed = store.replaceTable({
        ...ws,
        table: "bajas",
        columns: [{ name: "cuando", type: "datetime" }],
        rows: [[["2026-01-02T03:04:05Z"], ["2026-01-02T03:04:05"]]],
      });
      expect(await sourceFailure(mixed)).toBe("configuration");
    });

    it("más filas que el tope hacen fallar la carga", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const many = store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1], [2], [3]]],
        maxRows: 2,
      });
      expect(await sourceFailure(many)).toBe("limit_exceeded");
      expect(await sourceFailure(queryStore(store, ws, 'select * from "inventario"'))).toBe(
        "syntax",
      );
    });

    it("una carga cancelada no deja nada", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const controller = new AbortController();
      const rows = (async function* () {
        yield [[1]];
        controller.abort(new Error("Stopped by the test"));
        yield [[2]];
      })();
      await expect(
        store.replaceTable({
          ...ws,
          table: "inventario",
          columns: [{ name: "n", type: "integer" }],
          rows,
          signal: controller.signal,
        }),
      ).rejects.toThrow("Stopped by the test");
      expect(await sourceFailure(queryStore(store, ws, 'select * from "inventario"'))).toBe(
        "syntax",
      );
    });

    it("una sesión no ve las tablas de otra conexión, ni del mismo espacio ni de otro", async () => {
      const { store, newConnection } = await setup();
      const mine = await newConnection();
      const neighbor = await newConnection(mine.workspaceId);
      const other = await newConnection();
      await store.replaceTable({
        ...neighbor,
        table: "vecina",
        columns: [{ name: "dato", type: "text" }],
        rows: [[["solo de la conexión de al lado"]]],
      });
      await store.replaceTable({
        ...other,
        table: "secreto",
        columns: [{ name: "dato", type: "text" }],
        rows: [[["solo del otro espacio"]]],
      });
      await store.replaceTable({
        ...mine,
        table: "propio",
        columns: [{ name: "dato", type: "text" }],
        rows: [[["mío"]]],
      });
      for (const table of ["vecina", "secreto"]) {
        expect(await sourceFailure(queryStore(store, mine, `select * from "${table}"`))).not.toBe(
          null,
        );
      }
      const session = await store.openSession(mine);
      try {
        const catalog = await session.introspect({ maxResources: 10 }, live());
        expect(catalog.resources.map((resource) => resource.path)).toEqual([["propio"]]);
      } finally {
        await session.close();
      }
      // The one next door still sees its own, and only its own.
      expect((await queryStore(store, neighbor, 'select * from "vecina"')).rows).toEqual([
        ["solo de la conexión de al lado"],
      ]);
      expect(await sourceFailure(queryStore(store, neighbor, 'select * from "propio"'))).not.toBe(
        null,
      );
    });

    it("dos conexiones del mismo espacio pueden tener cada una su tabla con el mismo nombre", async () => {
      const { store, newConnection } = await setup();
      const first = await newConnection();
      const second = await newConnection(first.workspaceId);
      for (const [owner, value] of [
        [first, "de la primera"],
        [second, "de la segunda"],
      ] as const) {
        await store.replaceTable({
          ...owner,
          table: "cifras",
          columns: [{ name: "dato", type: "text" }],
          rows: [[[value]]],
        });
      }
      expect((await queryStore(store, first, 'select * from "cifras"')).rows).toEqual([
        ["de la primera"],
      ]);
      // Removing one's does not touch the other's.
      await store.dropTable(first, "cifras");
      expect((await queryStore(store, second, 'select * from "cifras"')).rows).toEqual([
        ["de la segunda"],
      ]);
    });

    it("borrar el lugar de una conexión se lleva sus tablas, no deja abrirla otra vez y se puede repetir", async () => {
      const { store, newConnection } = await setup();
      const gone = await newConnection();
      const stays = await newConnection(gone.workspaceId);
      for (const owner of [gone, stays]) {
        await store.replaceTable({
          ...owner,
          table: "cifras",
          columns: [{ name: "n", type: "integer" }],
          rows: [[[1], [2]]],
        });
      }
      await store.dropConnection(gone);
      await store.dropConnection(gone);
      expect(await appFailure(store.openSession(gone))).toMatchObject({ code: "not_found" });
      expect(
        await appFailure(
          store.replaceTable({
            ...gone,
            table: "cifras",
            columns: [{ name: "n", type: "integer" }],
            rows: [[[3]]],
          }),
        ),
      ).toMatchObject({ code: "not_found" });
      // Removing a table from a place that is no longer there is not an error.
      await store.dropTable(gone, "cifras");
      expect((await queryStore(store, stays, 'select n from "cifras" order by n')).rows).toEqual([
        [1],
        [2],
      ]);
    });

    it("la sesión no escribe", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1]]],
      });
      for (const sql of [
        'insert into "inventario" values (2)',
        'delete from "inventario"',
        'create table "nueva" (n int)',
        'drop table "inventario"',
      ]) {
        expect(await sourceFailure(queryStore(store, ws, sql))).not.toBe(null);
      }
      expect((await queryStore(store, ws, 'select * from "inventario"')).rows).toEqual([[1]]);
    });

    it("borra una tabla, y borrar una que no existe no es un error", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1]]],
      });
      await store.dropTable(ws, "inventario");
      await store.dropTable(ws, "inventario");
      expect(await sourceFailure(queryStore(store, ws, 'select * from "inventario"'))).toBe(
        "syntax",
      );
    });

    it("la baja corre el paso de la cuenta con ella: si el paso falla, la tabla queda y su error sigue tal cual", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1]]],
      });
      const failure = new Error("La cuenta no pudo quitar la fila");
      const refused = await store
        .dropTable(ws, "inventario", {
          account: async () => {
            throw failure;
          },
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toBe(failure);
      expect((await queryStore(store, ws, 'select * from "inventario"')).rows).toEqual([[1]]);

      let steps = 0;
      await store.dropTable(ws, "inventario", {
        account: async (tx) => {
          // The step receives a live transaction of the account database.
          await tx.execute(sql`select 1`);
          steps += 1;
        },
      });
      expect(steps).toBe(1);
      expect(await sourceFailure(queryStore(store, ws, 'select * from "inventario"'))).toBe(
        "syntax",
      );
    });

    it("la carga corre el paso de la cuenta con el cambio de tabla: si el paso falla, la tabla anterior queda y su error sigue tal cual", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "n", type: "integer" }],
        rows: [[[1]]],
      });
      const failure = new Error("La cuenta no pudo anotar la carga");
      const refused = await store
        .replaceTable({
          ...ws,
          table: "inventario",
          columns: [{ name: "m", type: "text" }],
          rows: [[["a"], ["b"]]],
          account: async () => {
            throw failure;
          },
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toBe(failure);
      // The previous one, whole: its columns and its rows.
      const kept = await queryStore(store, ws, 'select * from "inventario"');
      expect(kept.rows).toEqual([[1]]);

      // The step runs once, with a live transaction and what was left loaded, and the new one
      // stays.
      let seen: ReplaceTableResult | undefined;
      let steps = 0;
      const result = await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "m", type: "text" }],
        rows: [[["a"], ["b"]]],
        account: async (tx, loaded) => {
          await tx.execute(sql`select 1`);
          steps += 1;
          seen = loaded;
        },
      });
      expect(steps).toBe(1);
      expect(seen).toEqual(result);
      expect(result.rowCount).toBe(2);
      expect((await queryStore(store, ws, 'select * from "inventario" order by 1')).rows).toEqual([
        ["a"],
        ["b"],
      ]);

      // A load that fails before changing the table does not run the step.
      let ran = false;
      const tooBig = await store
        .replaceTable({
          ...ws,
          table: "inventario",
          columns: [{ name: "m", type: "text" }],
          rows: [[["a"], ["b"]]],
          maxRows: 1,
          account: async () => {
            ran = true;
          },
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(tooBig).toBeDefined();
      expect(ran).toBe(false);
    });

    it("rechaza nombres que no sirven, sin decir cuáles", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const load = (table: string, columns: StoreColumn[]) =>
        appFailure(store.replaceTable({ ...ws, table, columns, rows: [] }));
      const one: StoreColumn[] = [{ name: "n", type: "integer" }];
      expect(await load("", one)).toMatchObject({ reason: "invalid_table_name", problem: "empty" });
      expect(await load("ñ".repeat(32), one)).toMatchObject({ problem: "too_long" });
      expect(await load("dos\nlíneas", one)).toMatchObject({ problem: "control_character" });
      expect(await load("t", [])).toMatchObject({ reason: "invalid_columns", problem: "empty" });
      expect(
        await load("t", [
          { name: "a", type: "text" },
          { name: "a", type: "integer" },
        ]),
      ).toMatchObject({ reason: "invalid_columns", problem: "duplicate", column: 1 });
      // An empty table can be loaded.
      const empty = await store.replaceTable({
        ...ws,
        table: "vacía",
        columns: one,
        rows: [],
      });
      expect(empty.rowCount).toBe(0);
      expect((await queryStore(store, ws, 'select * from "vacía"')).rows).toEqual([]);
    });

    it("con una columna de posición, las filas se pueden devolver en el orden en que llegaron", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const result = await store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "nombre", type: "text" }],
        rows: [
          [["Plato"], ["Olla"]],
          [["Cuchara"], ["Olla"]],
        ],
        positionColumn: "orden",
      });
      // The position belongs to the store: it is not among the columns of what was loaded.
      expect(result.columns.map((column) => column.name)).toEqual(["nombre"]);
      const read = await queryStore(store, ws, 'select * from "inventario" order by "orden"');
      expect(read.columns).toMatchObject([
        { name: "nombre", type: "text" },
        { name: "orden", type: "integer" },
      ]);
      expect(read.rows).toEqual([
        ["Plato", 1],
        ["Olla", 2],
        ["Cuchara", 3],
        ["Olla", 4],
      ]);
      const taken = store.replaceTable({
        ...ws,
        table: "inventario",
        columns: [{ name: "orden", type: "text" }],
        rows: [],
        positionColumn: "orden",
      });
      expect(await appFailure(taken)).toMatchObject({
        reason: "invalid_columns",
        problem: "duplicate",
      });
    });

    it("más bytes que el tope hacen fallar la carga y la tabla anterior queda", async () => {
      const { store, newConnection } = await setup();
      const ws = await newConnection();
      const columns: StoreColumn[] = [{ name: "nombre", type: "text" }];
      const first = await store.replaceTable({
        ...ws,
        table: "inventario",
        columns,
        rows: [[["Plato"]]],
        maxBytes: 10_000_000,
      });
      expect(first.bytes).toBeGreaterThan(0);
      let read = 0;
      const endless = (async function* () {
        for (;;) {
          read += 500;
          if (read > 1_000_000) throw new Error("La carga no se cortó");
          yield Array.from({ length: 500 }, (_, index) => [
            `fila inventada número ${read + index}`,
          ]);
        }
      })();
      const refused = store.replaceTable({
        ...ws,
        table: "inventario",
        columns,
        rows: endless,
        maxBytes: 1_000_000,
      });
      expect(await appFailure(refused)).toEqual({
        code: "validation_failed",
        reason: "table_too_large",
        maxBytes: 1_000_000,
      });
      expect((await queryStore(store, ws, ORDERED)).rows).toEqual([["Plato"]]);
      const invalid = store.replaceTable({
        ...ws,
        table: "inventario",
        columns,
        rows: [],
        maxBytes: 0,
      });
      expect(await appFailure(invalid)).toMatchObject({ reason: "invalid_max_bytes" });
    });

    it("lo que guardan los datasets de un espacio no se ve desde sus conexiones ni desde otro espacio", async () => {
      const { store, newConnection, savedDatasetsOf } = await setup();
      const connection = await newConnection();
      const elsewhere = await newConnection();
      const saved = await savedDatasetsOf(connection.workspaceId);
      const other = await savedDatasetsOf(elsewhere.workspaceId);
      const columns: StoreColumn[] = [{ name: "dato", type: "text" }];
      await store.replaceTable({ ...saved, table: "copia", columns, rows: [[["guardado"]]] });
      await store.replaceTable({ ...other, table: "ajena", columns, rows: [[["de otro"]]] });
      await store.replaceTable({ ...connection, table: "propia", columns, rows: [[["cargado"]]] });

      expect((await queryStore(store, saved, 'select * from "copia"')).rows).toEqual([
        ["guardado"],
      ]);
      for (const [owner, table] of [
        [connection, "copia"],
        [other, "copia"],
        [saved, "ajena"],
        [saved, "propia"],
      ] as const) {
        const hidden = queryStore(store, owner, `select * from "${table}"`);
        expect(await sourceFailure(hidden), table).toBe("syntax");
      }

      // A failing load leaves the previous copy, and removing it takes it.
      const broken = (async function* () {
        yield [["a medias"]];
        throw new Error("The source was cut");
      })();
      await expect(
        store.replaceTable({ ...saved, table: "copia", columns, rows: broken }),
      ).rejects.toThrow("The source was cut");
      expect((await queryStore(store, saved, 'select * from "copia"')).rows).toEqual([
        ["guardado"],
      ]);
      await store.dropTable(saved, "copia");
      expect(await sourceFailure(queryStore(store, saved, 'select * from "copia"'))).toBe("syntax");
    });

    it("un lugar es de una conexión o de los datasets del espacio, nunca de los dos", async () => {
      const { store, newConnection } = await setup();
      const connection = await newConnection();
      const both = { ...connection, savedDatasets: true as const };
      expect(await appFailure(store.dropTable(both, "copia"))).toMatchObject({
        reason: "invalid_place",
      });
      const load = store.replaceTable({
        ...both,
        table: "copia",
        columns: [{ name: "n", type: "integer" }],
        rows: [],
      });
      expect(await appFailure(load)).toMatchObject({ reason: "invalid_place" });
    });

    it("quitar una copia que se está leyendo no espera: no cambia nada y lo dice", async () => {
      const { store, newConnection, savedDatasetsOf } = await setup();
      const { workspaceId } = await newConnection();
      const saved = await savedDatasetsOf(workspaceId);
      const columns: StoreColumn[] = [{ name: "n", type: "integer" }];
      await store.replaceTable({ ...saved, table: "c_leida", columns, rows: [[[1], [2]]] });

      const session = await store.openSession(saved);
      try {
        // A half-read cursor holds the table until it is closed.
        const cursor = await session.execute(
          { sql: 'select * from "c_leida"', params: [], limits: LIMITS },
          live(),
        );
        let accounted = false;
        const account = async () => {
          accounted = true;
        };
        expect(await appFailure(store.dropTable(saved, "c_leida", { account }))).toMatchObject({
          reason: "table_busy",
        });
        expect(accounted).toBe(false);
        // The place lock was left free: another copy can be put meanwhile.
        await store.replaceTable({ ...saved, table: "c_siguiente", columns, rows: [[[3]]] });
        await cursor.close();
      } finally {
        await session.close();
      }
      await store.dropTable(saved, "c_leida");
      expect(await sourceFailure(queryStore(store, saved, 'select * from "c_leida"'))).toBe(
        "syntax",
      );
    });

    it("un dataset encadenado lee solo las columnas que se le nombran de cada copia", async () => {
      const { store, newConnection, savedDatasetsOf } = await setup();
      const connection = await newConnection();
      const { workspaceId } = connection;
      const saved = await savedDatasetsOf(workspaceId);
      const columns: StoreColumn[] = [
        { name: "producto", type: "text" },
        { name: "Costo Interno", type: "text" },
      ];
      const rows = [[["Mate", "reservado"]]];
      await store.replaceTable({ ...saved, table: "c_ventas", columns, rows });
      await store.replaceTable({ ...saved, table: "c_otra", columns, rows });
      await store.replaceTable({ ...connection, table: "propia", columns, rows });
      const readingOf = uuidv7();
      const datasetId = uuidv7();
      const reading = (table: string) => ({
        workspaceId,
        readingOf,
        sources: [{ datasetId, table, columns: ["producto"] }],
      });
      const run = async (sql: string, table = "c_ventas") => {
        const session = await store.openSession(reading(table));
        try {
          return (await queryIn(session, sql)).rows;
        } finally {
          await session.close();
        }
      };

      expect(await run('select producto from "c_ventas"')).toEqual([["Mate"]]);
      for (const sql of [
        'select * from "c_ventas"',
        'select "Costo Interno" from "c_ventas"',
        'select producto from "c_otra"',
      ]) {
        expect(await sourceFailure(run(sql)), sql).toBe("permission");
      }
      // A connection's table is not even in sight.
      expect(await sourceFailure(run('select producto from "propia"'))).toBe("syntax");

      // A refresh puts another copy and removes the previous one: the new one is read, the old one
      // is said.
      await store.replaceTable({ ...saved, table: "c_nueva", columns, rows: [[["Termo", "x"]]] });
      expect(await run('select producto from "c_nueva"', "c_nueva")).toEqual([["Termo"]]);
      await store.dropTable(saved, "c_ventas");
      expect(await appFailure(store.openSession(reading("c_ventas")))).toMatchObject({
        reason: "saved_copy_gone",
        table: "c_ventas",
      });

      // Removing the credentials can be repeated, and afterwards they are built again.
      const mine = { workspaceId, datasetId: readingOf };
      expect(await store.listReading()).toContainEqual(mine);
      await store.dropReading(mine);
      await store.dropReading(mine);
      expect(await store.listReading()).not.toContainEqual(mine);
      expect(await run('select producto from "c_nueva"', "c_nueva")).toEqual([["Termo"]]);

      // The one that no longer reads anything (its copy was deleted) removes itself; the one that
      // reads something stays.
      expect(await store.dropIdleReadings()).toBe(0);
      expect(await store.listReading()).toContainEqual(mine);
      await store.dropTable(saved, "c_nueva");
      expect(await store.dropIdleReadings()).toBe(1);
      expect(await store.listReading()).not.toContainEqual(mine);
    });
  });
}
