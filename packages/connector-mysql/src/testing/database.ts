/**
 * Una base de prueba propia en un MySQL o MariaDB de verdad, con una cuenta que solo lee y otra
 * que además escribe. La usan las pruebas de este conector.
 */
import { randomBytes } from "node:crypto";
import type { ConnectorContext } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { adminServer, connectAdmin, ident } from "./harness";

/** Los datos de conexión de una cuenta de la prueba, como los pide el manifiesto. */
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
  /** La cuenta que administra, parada en la base de la prueba. */
  readonly admin: Connection;
  /** La cuenta que solo lee. */
  readonly reader: TestConfig;
  /** La cuenta que puede hacer de todo en la base: la sesión igual no debe escribir. */
  readonly owner: TestConfig;
  /** Crea otra cuenta con los permisos dados (`SELECT ON {db}.tabla`). */
  account(...grants: readonly string[]): Promise<{ user: string; config: TestConfig }>;
  /** La primera fila de una consulta hecha por quien administra. */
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
