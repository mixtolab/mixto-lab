/**
 * Una cuenta que solo lee, para las pruebas que consultan por el conector. La cuenta que
 * administra el servidor de prueba es superusuaria, y con una así el conector no consulta (ADR
 * 0234).
 */
import { randomBytes } from "node:crypto";
import { Client } from "pg";

export interface ReaderAccount {
  readonly user: string;
  readonly password: string;
  drop(): Promise<void>;
}

/**
 * Crea la cuenta en el servidor de `adminUrl`, con lectura de todas las tablas (también las que
 * se creen después). Quien la pide la borra con `drop` al terminar.
 */
export async function createReaderAccount(adminUrl: string): Promise<ReaderAccount> {
  const user = `mxc_consulta_${randomBytes(5).toString("hex")}`;
  const password = `mxs-${randomBytes(12).toString("hex")}`;
  // Las cuentas son del servidor: se administran desde su base de mantenimiento, así `drop`
  // sirve aunque la base de la prueba ya no exista.
  const maintenance = new URL(adminUrl);
  maintenance.pathname = "/postgres";
  const run = async (statements: readonly string[]): Promise<void> => {
    const client = new Client({ connectionString: maintenance.toString() });
    await client.connect();
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await run([
    `create role "${user}" login password '${password}'`,
    `grant pg_read_all_data to "${user}"`,
  ]);
  return { user, password, drop: () => run([`drop role if exists "${user}"`]) };
}
