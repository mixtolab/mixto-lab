/**
 * Una base nueva en el SQL Server de prueba (`TEST_SQLSERVER_URL`) para las pruebas propias del
 * conector, con las cuentas que cada una pida. Al terminar se borra todo.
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
  /** Una sentencia de quien administra, dentro de la base. */
  sql(statement: string): Promise<unknown[][]>;
  /** Una sentencia de quien administra, en `master`. */
  server(statement: string): Promise<unknown[][]>;
  /**
   * Crea una cuenta con su usuario en la base y corre lo que se le conceda. `grants` recibe el
   * nombre, ya citado.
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
    // Como lote: así una transacción puede quedar abierta entre una sentencia y otra.
    sql: (statement) => ownQuery(inside, statement),
    server: (statement) => ownQuery(master, statement),
    async account(grants) {
      const user = `mxt_${randomBytes(5).toString("hex")}`;
      // Cumple la política de contraseñas del servidor (mayúscula, minúscula, número y signo).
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
        // El contenedor de prueba trae un certificado propio.
        sslMode: "require",
        // El servidor de prueba es de todos y una prueba le crea enlaces: las demás cuentas los
        // aceptan, y quien prueba los enlaces lo apaga.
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
