/**
 * Nada nuevo cuelga de una conexión "en borrado" (ADR 0056). Lo cuida el disparador
 * `connection_assert_live`, y esta prueba cuida que nadie se lo salte por olvido: no confía en una
 * lista de tablas cubiertas, recorre el catálogo de la base. Cada clave foránea hacia `connection`
 * tiene que estar en uno de dos lados:
 *
 * - **cubierta**: su tabla rechaza, por el disparador, tanto una fila nueva como una fila que
 *   cambia de conexión; o
 * - **exenta**, aquí abajo, con su razón escrita: una fila suya sobre una conexión en borrado no
 *   la mantiene viva ni deja nada suelto fuera de la base.
 *
 * Quien agregue una tabla que cuelgue de `connection` ve fallar esta prueba hasta que decide en
 * cuál de los dos lados va. Sin el disparador, una fila creada sobre una conexión en borrado la
 * dejaría marcada para siempre con sus datos ya quitados (clave sin cascada), o se iría con ella
 * dejando sus objetos sueltos en el almacén de archivos (clave con cascada, como `file_upload`).
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "./test-database";

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});

afterAll(async () => {
  await t?.drop();
});

interface ForeignKey {
  table_name: string;
  constraint_name: string;
  on_delete: string;
  /** La columna de la tabla que apunta a `connection.id`. */
  connection_column: string;
  connection_attnum: number;
  has_workspace_id: boolean;
}

interface LiveTrigger {
  table_name: string;
  trigger_name: string;
  tgtype: number;
  /** Las columnas de `UPDATE OF`; vacío si corre con cualquier cambio. */
  columns: number[];
}

/**
 * Las claves hacia `connection` que no pasan por el disparador, y por qué no hace falta. Todas se
 * van con la conexión (cascada) o se sueltan de ella (`set null`), y ninguna guarda nada fuera de
 * la base que solo su fila sepa encontrar.
 */
const EXEMPT: Record<string, string> = {
  connection_secret_connection_fk: "los secretos viven enteros en la base y se van con ella",
  catalog_snapshot_connection_fk: "la foto del catálogo vive entera en la base y se va con ella",
  query_job_connection_id_connection_id_fk:
    "el trabajo se va con ella; un resultado suelto lo recoge la limpieza de resultados sin trabajo",
  query_slot_connection_id_connection_id_fk: "el turno vence solo y se va con ella",
  query_run_connection_id_connection_id_fk: "el historial se suelta de ella (set null)",
};

// Los bits de `pg_trigger.tgtype`.
const ROW = 1;
const BEFORE = 2;
const INSERT = 4;
const UPDATE = 16;

describe("el disparador que cuida a una conexión en borrado", () => {
  it("cubre cada clave foránea hacia connection, salvo las exentas con su razón", async () => {
    const keys = (
      await t.db.execute(sql`
        select c.conrelid::regclass::text as table_name,
               c.conname as constraint_name,
               c.confdeltype::text as on_delete,
               child.attname as connection_column,
               child.attnum::int as connection_attnum,
               exists (
                 select 1 from pg_attribute w
                 where w.attrelid = c.conrelid and w.attname = 'workspace_id' and not w.attisdropped
               ) as has_workspace_id
        from pg_constraint c
        cross join lateral unnest(c.conkey, c.confkey) as pair(child_attnum, parent_attnum)
        join pg_attribute parent
          on parent.attrelid = c.confrelid and parent.attnum = pair.parent_attnum
        join pg_attribute child
          on child.attrelid = c.conrelid and child.attnum = pair.child_attnum
        where c.contype = 'f'
          and c.confrelid = 'public.connection'::regclass
          and parent.attname = 'id'
        order by 1, 2`)
    ).rows as unknown as ForeignKey[];
    const triggers = (
      await t.db.execute(sql`
        select g.tgrelid::regclass::text as table_name,
               g.tgname as trigger_name,
               g.tgtype::int as tgtype,
               coalesce(string_to_array(nullif(g.tgattr::text, ''), ' ')::int[], '{}') as columns
        from pg_trigger g
        where not g.tgisinternal
          and g.tgenabled <> 'D'
          and g.tgfoid = 'public.connection_assert_live'::regproc`)
    ).rows as unknown as LiveTrigger[];

    const holding = keys.filter((key) => !(key.constraint_name in EXEMPT));
    // La consulta del catálogo ve lo que tiene que ver: las que hoy se conocen están todas.
    expect(keys.map((key) => key.constraint_name).sort()).toEqual(
      expect.arrayContaining([
        ...Object.keys(EXEMPT),
        "dataset_connection_fk",
        "file_upload_connection_fk",
        "materialization_connection_fk",
      ]),
    );
    // Una exención es solo para lo que se va con la conexión o se suelta de ella.
    for (const key of keys.filter((entry) => entry.constraint_name in EXEMPT)) {
      expect(["c", "n"], key.constraint_name).toContain(key.on_delete);
    }

    const uncovered: string[] = [];
    for (const key of holding) {
      const own = triggers.filter(
        (trigger) =>
          trigger.table_name === key.table_name &&
          (trigger.tgtype & ROW) !== 0 &&
          (trigger.tgtype & BEFORE) !== 0,
      );
      const onInsert = own.some((trigger) => (trigger.tgtype & INSERT) !== 0);
      const onMove = own.some(
        (trigger) =>
          (trigger.tgtype & UPDATE) !== 0 &&
          (trigger.columns.length === 0 || trigger.columns.includes(key.connection_attnum)),
      );
      // La función lee `NEW.workspace_id` y `NEW.connection_id`: la tabla tiene que tenerlas.
      const readable = key.connection_column === "connection_id" && key.has_workspace_id;
      if (!onInsert) uncovered.push(`${key.table_name} (${key.constraint_name}): insert`);
      if (!onMove)
        uncovered.push(
          `${key.table_name} (${key.constraint_name}): update of ${key.connection_column}`,
        );
      if (!readable) uncovered.push(`${key.table_name} (${key.constraint_name}): columns`);
    }
    expect(uncovered).toEqual([]);
  });
});
