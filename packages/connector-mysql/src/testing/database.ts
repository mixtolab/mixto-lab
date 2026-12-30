/**
 * A test database of its own in a real MySQL or MariaDB, with an account that only reads and
 * another that also writes. The tests of this connector use it.
 */
import { randomBytes } from "node:crypto";
import type { ConnectorContext } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { adminServer, connectAdmin, ident } from "./harness";

/** The connection data of a test account, as the manifest asks for it. */
export type TestConfig = {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: "disable" | "require" | "verify-full";
};

export interface TestDatabase {
  readonly name: string;
  readonly mariadb: boolean;
  /** The account that administers, standing in the test database. */
  readonly admin: Connection;
  /** The account that only reads. */
  readonly reader: TestConfig;
  /** The account that can do everything in the database: the session still must not write. */
  readonly owner: TestConfig;
  /** Creates another account with the given permissions (`SELECT ON {db}.tabla`). */
  account(...grants: readonly string[]): Promise<{ user: string; config: TestConfig }>;
  /** The first row of a query made by whoever administers. */
  one(sql: string): Promise<RowDataPacket>;
  drop(): Promise<void>;
}

export function testContext(signal: AbortSignal = new AbortController().signal): ConnectorContext {
  const quiet = () => {};
  return {
    signal,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    log: { debug: quiet, info: quiet, warn: quiet, error: quiet },
  };
}

export async function createTestDatabase(urlVariable: string): Promise<TestDatabase> {
  const server = adminServer(urlVariable);
  const suffix = randomBytes(5).toString("hex");
  const name = `mxt_${suffix}`;
  const password = `mxs-${randomBytes(12).toString("hex")}`;
  const users: string[] = [];
  const admin = await connectAdmin(server);
  const one = async (sql: string): Promise<RowDataPacket> => {
    const [rows] = await admin.query<RowDataPacket[]>(sql);
    const [row] = rows;
    if (!row) throw new Error(`no rows for ${sql}`);
    return row;
  };
  const mariadb = /mariadb/i.test(String((await one("SELECT VERSION() AS v")).v));
  await admin.query(`CREATE DATABASE ${ident(name)} CHARACTER SET utf8mb4`);
  await admin.query(`USE ${ident(name)}`);

  const account: TestDatabase["account"] = async (...grants) => {
    const user = `mxt_${users.length}_${suffix}`;
    await admin.query(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
    users.push(user);
    for (const grant of grants) {
      await admin.query(`GRANT ${grant.replaceAll("{db}", ident(name))} TO '${user}'@'%'`);
    }
    const config: TestConfig = {
      host: server.host,
      port: server.port,
      database: name,
      user,
      password,
      sslMode: "disable",
    };
    return { user, config };
  };

  const reader = await account("SELECT ON {db}.*");
  const owner = await account("ALL PRIVILEGES ON {db}.*");
  return {
    name,
    mariadb,
    admin,
    reader: reader.config,
    owner: owner.config,
    account,
    one,
    async drop() {
      await admin.query(`DROP DATABASE IF EXISTS ${ident(name)}`);
      for (const user of users) await admin.query(`DROP USER IF EXISTS '${user}'@'%'`);
      await admin.end().catch(() => {});
    },
  };
}
