/** Acceso a la base de los recorridos: para dejarla vacía y para cambiar cosas que la pantalla aún no deja. */
import { closeDatabase, createDatabase, type Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { FLOWS, type FlowsInstance, flowsDatabaseUrl } from "./env";
import { dropReaderStores } from "./limpieza";

export async function withDatabase<T>(
  use: (db: Database) => Promise<T>,
  which: FlowsInstance = FLOWS,
): Promise<T> {
  const db = createDatabase(flowsDatabaseUrl(which), { poolMax: 1 });
  try {
    return await use(db);
  } finally {
    await closeDatabase(db);
  }
}

/** Deja la instalación como recién migrada: sin usuarios, sin espacios, sin intentos de entrada y sin los esquemas ni los roles de lectura de sus conexiones. */
export async function resetInstallation(which: FlowsInstance = FLOWS): Promise<void> {
  // Antes de vaciar las tablas: los esquemas y los roles de lectura de las conexiones se borran por
  // la vía de la app, y para eso hacen falta sus filas. También lo que dejó un recorrido que falló
  // a la mitad.
  await dropReaderStores(which);
  await withDatabase(async (db) => {
    const result = await db.execute<{ name: string }>(
      sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
    );
    const names = result.rows.map((row) => row.name);
    if (names.length > 0) {
      // El registro de auditoría y las versiones de datasets no dejan vaciarse (es su razón de
      // ser). Solo en esta base de pruebas, y solo dentro de esta transacción, se apagan los
      // disparadores propios de cada tabla. Pide ser dueño de las tablas, no superusuario, y si
      // algo falla la transacción vuelve atrás y los disparadores quedan como estaban.
      await db.transaction(async (tx) => {
        // Antes que nada, el candado que pide `truncate`, sobre todas las tablas y en una sola
        // orden. Apagar un disparador toma un candado más débil, que deja leer a la app: una
        // transacción suya que ya leyó la tabla y después la escribe quedaba esperando al
        // vaciado, el vaciado a ella, y Postgres cortaba a la app. Con el
        // candado fuerte pedido de entrada, esa transacción pasa primero y el vaciado la espera.
        await tx.execute(sql.raw(`lock table ${names.join(", ")} in access exclusive mode`));
        for (const name of names) {
          await tx.execute(sql.raw(`alter table ${name} disable trigger user`));
        }
        await tx.execute(sql.raw(`truncate table ${names.join(", ")} restart identity cascade`));
        for (const name of names) {
          await tx.execute(sql.raw(`alter table ${name} enable trigger user`));
        }
      });
    }
  }, which);
}
