/**
 * A new database in the test SQL Server (`TEST_SQLSERVER_URL`) for the connector's own tests, with
 * the accounts each one asks for. On finishing everything is deleted.
 */
import { randomBytes } from "node:crypto";
import type { FieldValues } from "@mixto/connectors";
import type { Connection } from "@mixto/source-kit/tds";
import { dispose, ownQuery } from "../connection";
import { adminServer, connectAdmin, ident, run } from "./admin";

export type TestConfig = FieldValues & {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: "require" | "disable" | "verify-full";
  readonly allowLinkedServers: boolean;
};

export interface TestDatabase {
  readonly name: string;
  /** A statement of whoever administers, inside the database. */
  sql(statement: string): Promise<unknown[][]>;
  /** A statement of whoever administers, in `master`. */
  server(statement: string): Promise<unknown[][]>;
  /**
   * Creates an account with its user in the database and runs what is granted to it. `grants`
   * receives the name, already quoted.
   */
  account(grants: (user: string) => readonly string[]): Promise<TestConfig>;
  drop(): Promise<void>;
}

export async function createTestDatabase(
  collation = "Latin1_General_100_BIN2_UTF8",
): Promise<TestDatabase> {
  const address = adminServer("TEST_SQLSERVER_URL");
  const name = `mxt_${randomBytes(5).toString("hex")}`;
  const master = await connectAdmin(address);
  await run(master, `CREATE DATABASE ${ident(name)} COLLATE ${collation}`);
  let inside: Connection;
  try {
    inside = await connectAdmin(address, name);
  } catch (error) {
    await run(master, `DROP DATABASE ${ident(name)}`);
    dispose(master);
    throw error;
  }
  const logins: string[] = [];

  return {
    name,
    // As a batch: that way a transaction can stay open between one statement and another.
    sql: (statement) => ownQuery(inside, statement),
    server: (statement) => ownQuery(master, statement),
    async account(grants) {
      const user = `mxt_${randomBytes(5).toString("hex")}`;
      // Meets the server's password policy (upper case, lower case, number and sign).
      const password = `Mxs-${randomBytes(12).toString("hex")}`;
      await run(master, `CREATE LOGIN ${ident(user)} WITH PASSWORD = N'${password}'`);
      logins.push(user);
      await run(inside, `CREATE USER ${ident(user)} FOR LOGIN ${ident(user)}`);
      for (const statement of grants(ident(user))) await run(inside, statement);
      return {
        host: address.host,
        port: address.port,
        database: name,
        user,
        password,
        // The test container brings a certificate of its own.
        sslMode: "require",
        // The test server is everybody's and one test creates links on it: the other accounts
        // accept them, and whoever tests the links turns it off.
        allowLinkedServers: true,
      };
    },
    async drop() {
      dispose(inside);
      await run(master, `ALTER DATABASE ${ident(name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`);
      await run(master, `DROP DATABASE ${ident(name)}`);
      for (const login of logins) await run(master, `DROP LOGIN ${ident(login)}`);
      dispose(master);
    },
  };
}
