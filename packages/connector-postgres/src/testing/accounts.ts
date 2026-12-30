/**
 * An account that only reads, for the tests that query through the connector. The account that
 * administers the test server is superuser, and with such a one the connector does not query (ADR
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
 * Creates the account in the `adminUrl` server, with read on all the tables (also those created
 * later). Whoever asks for it deletes it with `drop` on finishing.
 */
export async function createReaderAccount(adminUrl: string): Promise<ReaderAccount> {
  const user = `mxc_consulta_${randomBytes(5).toString("hex")}`;
  const password = `mxs-${randomBytes(12).toString("hex")}`;
  // Accounts belong to the server: they are administered from its maintenance database, so `drop`
  // serves even if the test database no longer exists.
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
