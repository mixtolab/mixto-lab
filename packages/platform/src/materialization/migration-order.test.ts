/**
 * El turno de las migraciones y el rol de lectura de una conexión (ADR 0054): el rol, por
 * la sesión del almacén o entrando con su propia clave, no puede tomar lo que ordena las
 * migraciones, y `runMigrations` no espera por él.
 *
 * Antes las migraciones se ordenaban con un candado suelto de número fijo (`pg_advisory_lock`),
 * que cualquier sesión de la base podía tomar. Con ese orden esta prueba falla: la consulta de la
 * conexión toma el número y la migración se queda esperando.
 *
 * Los datos y las claves son inventados.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createLogger } from "@mixto/core";
import { runMigrations } from "@mixto/db";
import {
  createTestDatabase,
  migrationsFolderWith,
  type TestDatabase,
  testDatabaseAdminUrl,
} from "@mixto/db/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryIn, queryStore, sourceFailure } from "../testing/materialization-conformance";
import { createPostgresMaterializationStore, type PostgresMaterializationStore } from "./postgres";

/** El número con que se ordenaban las migraciones antes. */
const OLD_MIGRATION_LOCK = 7_216_530_914;
/** Cuánto se le da a la migración pendiente: aplicarla sola tarda menos de un segundo. */
const MIGRATION_BOUND_MS = 15_000;

const silent = createLogger({ sink: () => {} });
const roleSecret = new Uint8Array(randomBytes(32));

let test: TestDatabase;
let store: PostgresMaterializationStore;
const roles = new Set<string>();

beforeAll(async () => {
  test = await createTestDatabase();
  store = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax: 2,
    logger: silent,
  });
});

afterAll(async () => {
  await store.close();
  await test.drop();
  const admin = new Client({ connectionString: testDatabaseAdminUrl() });
  await admin.connect();
  try {
    for (const role of roles) await admin.query(`drop role if exists "${role}"`);
  } finally {
    await admin.end();
  }
});

/** La dirección de la base de prueba con otro usuario y otra clave. */
function urlAs(base: string, user: string, password: string): string {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  return url.toString();
}

describe("el turno de las migraciones", () => {
  // Además de su base de prueba, prepara una conexión, entra como su rol y aplica una migración:
  // con el equipo cargado pasa de los 5 s de las demás (ADR 0042). El plazo cubre el límite que
  // se le da a la migración.
  it("un rol de lectura del almacén no puede tomarlo, y runMigrations no espera por él", async () => {
    const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
    const { role } = await store.placeOf(owner);
    roles.add(role);
    const session = await store.openSession(owner);
    const password = createHmac("sha256", roleSecret)
      .update(`password\u0000${role}`)
      .digest("base64url");
    const direct = new Client({ connectionString: urlAs(test.url, role, password) });
    direct.on("error", () => {});
    const pending = migrationsFolderWith([
      { tag: "9000_prueba_turno", sql: 'CREATE TABLE "mixto_prueba_turno" (id integer);' },
    ]);
    let migrating: Promise<void> | undefined;
    try {
      // La consulta de una persona, por la sesión del almacén: toma el número del orden viejo y
      // lo tiene mientras la sesión siga abierta.
      const sessionPid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];
      await queryIn(session, `select pg_advisory_lock(${OLD_MIGRATION_LOCK})`);
      expect(
        (
          await test.db.$client.query(
            "select count(*)::int as n from pg_locks where locktype = 'advisory' and granted and pid = $1",
            [sessionPid],
          )
        ).rows[0]?.n,
      ).toBe(1);
      // Y no alcanza el diario de las migraciones.
      expect(
        await sourceFailure(
          queryStore(store, owner, "select * from drizzle.__drizzle_migrations for update"),
        ),
      ).toBe("permission");

      // El rol mismo, entrando con su clave y sin el solo lectura que pone la sesión: lo intenta
      // todo sobre lo que ordena las migraciones, y la base se lo niega por permiso.
      await direct.connect();
      await direct.query("begin read write");
      for (const attempt of [
        "lock table drizzle.__drizzle_migrations in exclusive mode",
        "lock table drizzle.__drizzle_migrations in row share mode",
        "lock table drizzle.__drizzle_migrations in access share mode",
        "select * from drizzle.__drizzle_migrations for update",
        "select * from drizzle.__drizzle_migrations for key share",
        "insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 0)",
        "select pg_relation_size('drizzle.__drizzle_migrations'::regclass)",
        "comment on table drizzle.__drizzle_migrations is 'x'",
        "create table drizzle.mixto_prueba (id integer)",
        "create schema mixto_prueba",
      ]) {
        await direct.query("savepoint attempt");
        await expect(direct.query(attempt), attempt).rejects.toMatchObject({ code: "42501" });
        await direct.query("rollback to savepoint attempt");
      }
      // Por su número sí alcanza el tamaño del diario: la función toma un candado liviano mientras
      // corre y lo suelta. Al terminar no le queda nada sobre el diario, y la transacción sigue
      // abierta mientras se migra.
      await direct.query(
        "select pg_relation_size(c.oid) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'drizzle' and c.relname = '__drizzle_migrations'",
      );
      const directPid = (await direct.query("select pg_backend_pid() as pid")).rows[0]?.pid;
      expect(
        (
          await test.db.$client.query(
            "select count(*)::int as n from pg_locks where pid = $1 and relation = 'drizzle.__drizzle_migrations'::regclass",
            [directPid],
          )
        ).rows[0]?.n,
      ).toBe(0);

      // Con todo eso tomado, una migración pendiente se aplica sin esperar.
      migrating = runMigrations(test.db, pending.folder);
      migrating.catch(() => {});
      const outcome = await Promise.race([
        migrating.then(() => "migrated" as const),
        new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), MIGRATION_BOUND_MS)),
      ]);
      expect(outcome).toBe("migrated");
      const created = await test.db.$client.query(
        "select to_regclass('public.mixto_prueba_turno') is not null as found",
      );
      expect(created.rows[0]?.found).toBe(true);
    } finally {
      await direct.query("rollback").catch(() => {});
      await direct.end().catch(() => {});
      // Al cerrar, la sesión suelta lo que tomó; con el orden viejo, ahí termina la migración.
      await session.close();
      await migrating?.catch(() => {});
      pending.remove();
    }
  }, 30_000);
});
