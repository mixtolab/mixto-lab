/**
 * El vaciado de los recorridos con la app en marcha (revisión, ADR 0071). Cada recorrido
 * vacía la base antes de empezar, y la app sigue corriendo: puede tener a medias una transacción
 * del recorrido anterior. El vaciado tiene que esperarla, no cortarla.
 */
import { closeDatabase, createDatabase, type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { count, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowsInstance } from "../e2e/env";
import { insertWorkspace } from "./server/test-helpers";

let t: TestDatabase;
/** La app: una conexión aparte, con su transacción a medias. */
let app: Database;
let which: FlowsInstance;
let resetInstallation: (which: FlowsInstance) => Promise<void>;

beforeEach(async () => {
  t = await createTestDatabase();
  app = createDatabase(t.url, { poolMax: 1 });
  // `e2e/env.ts` lee la dirección al cargarse: se carga con la del Postgres de pruebas.
  vi.stubEnv("FLOWS_ADMIN_DATABASE_URL", testDatabaseAdminUrl());
  vi.resetModules();
  const { FLOWS } = await import("../e2e/env");
  ({ resetInstallation } = await import("../e2e/db"));
  which = { ...FLOWS, databaseName: new URL(t.url).pathname.slice(1) };
});

afterEach(async () => {
  await closeDatabase(app);
  await t.drop();
  vi.unstubAllEnvs();
});

/**
 * Cuántos esperan un candado sobre esa tabla, en esta base. Se mira la tabla y la base, no
 * cualquier espera del servidor: otras pruebas corren a la vez contra el mismo Postgres.
 */
async function esperandoPor(table: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from pg_locks l
    where not l.granted and l.locktype = 'relation'
      and l.database = (select oid from pg_database where datname = current_database())
      and l.relation = ${table}::regclass`);
  return result.rows[0]?.n ?? 0;
}

async function hasta(condicion: () => Promise<boolean>): Promise<void> {
  const fin = Date.now() + 20_000;
  while (Date.now() < fin) {
    if (await condicion()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("se acabó la espera");
}

describe("el vaciado de los recorridos con la app en marcha", () => {
  it("una transacción de la app que leyó una tabla y después la escribe termina, y el vaciado la espera", async () => {
    let vaciado: Promise<unknown> = Promise.resolve("no corrió");
    const corte = await app
      .transaction(async (tx) => {
        // Como el primer arranque: mira si ya hay algo y después escribe en la misma tabla.
        await tx.select({ n: count() }).from(workspace);
        vaciado = resetInstallation(which).then(
          () => "vaciado",
          (error: unknown) => error,
        );
        // El vaciado ya llegó a la tabla y espera a esta transacción.
        await hasta(async () => (await esperandoPor("workspace")) > 0);
        await insertWorkspace(tx, "huerto", "XTS");
      })
      .then(
        () => null,
        (error: unknown) => error,
      );

    // Sin el candado pedido de entrada, aquí la app recibía `deadlock detected`.
    expect(corte).toBeNull();
    expect(await vaciado).toBe("vaciado");
    // El vaciado corrió después: se llevó también la fila de esa transacción.
    expect(await t.db.select({ n: count() }).from(workspace)).toEqual([{ n: 0 }]);
    const apagados = await t.db.execute(
      sql`select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O'`,
    );
    expect(apagados.rows).toEqual([]);
  });
});
