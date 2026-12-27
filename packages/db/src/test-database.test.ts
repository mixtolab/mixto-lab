import { sql } from "drizzle-orm";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { closeDatabase, createDatabase } from "./client";
import { createTestDatabase, leakedConnections, testDatabaseAdminUrl } from "./test-database";

/**
 * Estas pruebas crean su base dentro de la prueba, no en un `beforeAll`: con todo el repo
 * corriendo a la vez, crear una base puede tardar más que el plazo por defecto de una prueba.
 */
const CREATE_TIMEOUT_MS = 30_000;

describe("base de prueba y detección de conexiones abiertas", () => {
  it(
    "cierra limpia cuando todas las conexiones se soltaron antes de drop()",
    async () => {
      const t = await createTestDatabase({ migrate: false });
      await t.db.execute(sql`select 1`);
      await expect(t.drop()).resolves.toBeUndefined();
    },
    CREATE_TIMEOUT_MS,
  );

  it(
    "falla en drop() si quedó otra conexión abierta a la base de prueba, y la borra igual",
    async () => {
      const t = await createTestDatabase({ migrate: false });
      const dbName = new URL(t.url).pathname.slice(1);
      const leaked = createDatabase(t.url, { poolMax: 1, onPoolError: () => {} });
      try {
        await leaked.execute(sql`select 1`);
        await expect(t.drop()).rejects.toThrow(/still had 1 open connection/);

        // Aunque drop() falló para avisar de la fuga, la base sí quedó borrada.
        const admin = new Client({ connectionString: testDatabaseAdminUrl() });
        await admin.connect();
        try {
          const check = await admin.query("select 1 from pg_database where datname = $1", [dbName]);
          expect(check.rowCount).toBe(0);
        } finally {
          await admin.end();
        }
      } finally {
        await closeDatabase(leaked).catch(() => {});
      }
    },
    CREATE_TIMEOUT_MS,
  );

  it("no cuenta como fuga lo que el servidor hace por su cuenta en la base", () => {
    // Visto en una corrida completa: la limpieza automática entró a la tabla recién cargada
    // justo al borrar la base, y el cierre falló sin que nadie hubiera dejado nada abierto.
    const autovacuum = {
      backend_type: "autovacuum worker",
      usename: null,
      state: "active",
      application_name: "",
      query: "autovacuum: VACUUM ANALYZE mixto_data_0.ventas",
    };
    const client = {
      backend_type: "client backend",
      usename: "mixto_reader_0",
      state: "idle",
      application_name: "mixto-materialization-reader",
      query: "rollback",
    };
    const parallel = { ...client, backend_type: "parallel worker", state: "active" };
    expect(leakedConnections([autovacuum])).toEqual([]);
    expect(leakedConnections([autovacuum, client, parallel])).toEqual([client]);
  });
});
