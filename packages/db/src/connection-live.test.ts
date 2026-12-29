/**
 * Nothing new hangs from a connection "being deleted" (ADR 0056). The trigger
 * `connection_assert_live` looks after it, and this test makes sure nobody skips it by oversight:
 * it does not trust a list of covered tables, it walks the database catalog. Each foreign key
 * towards `connection` has to be on one of two sides:
 *
 * - **covered**: its table rejects, through the trigger, both a new row and a row that
 *   changes connection; or
 * - **exempt**, below, with its written reason: a row of it on a connection being deleted does not
 *   keep it alive or leave anything loose outside the database.
 *
 * Whoever adds a table that hangs from `connection` sees this test fail until they decide which of
 * the two sides it goes on. Without the trigger, a row created on a connection being deleted would
 * leave it marked forever with its data already removed (key without cascade), or would go away
 * with it leaving its objects loose in the file store (key with cascade, like `file_upload`).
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
  /** The column of the table that points to `connection.id`. */
  connection_column: string;
  connection_attnum: number;
  has_workspace_id: boolean;
}

interface LiveTrigger {
  table_name: string;
  trigger_name: string;
  tgtype: number;
  /** The `UPDATE OF` columns; empty if it runs on any change. */
  columns: number[];
}

/**
 * The keys towards `connection` that do not go through the trigger, and why it is not needed. All
 * go away with the connection (cascade) or detach from it (`set null`), and none keeps anything
 * outside the database that only its row knows how to find.
 */
const EXEMPT: Record<string, string> = {
  connection_secret_connection_fk: "los secretos viven enteros en la base y se van con ella",
  catalog_snapshot_connection_fk: "la foto del catálogo vive entera en la base y se va con ella",
  query_job_connection_id_connection_id_fk:
    "el trabajo se va con ella; un resultado suelto lo recoge la limpieza de resultados sin trabajo",
  query_slot_connection_id_connection_id_fk: "el turno vence solo y se va con ella",
  query_run_connection_id_connection_id_fk: "el historial se suelta de ella (set null)",
};

// The bits of `pg_trigger.tgtype`.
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
    // The catalog query sees what it has to see: those known today are all there.
    expect(keys.map((key) => key.constraint_name).sort()).toEqual(
      expect.arrayContaining([
        ...Object.keys(EXEMPT),
        "dataset_connection_fk",
        "file_upload_connection_fk",
        "materialization_connection_fk",
      ]),
    );
    // An exemption is only for what goes away with the connection or detaches from it.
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
      // The function reads `NEW.workspace_id` and `NEW.connection_id`: the table has to have them.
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
