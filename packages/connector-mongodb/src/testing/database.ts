/**
 * Una base de prueba propia en un MongoDB de verdad, con las cuentas que cada prueba pida. La usan
 * las pruebas de este conector, su arnés y las de la app.
 */
import { randomBytes } from "node:crypto";
import type { ConnectorContext } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { type Db, type Document, MongoClient } from "mongodb";
import type { MongodbConfig } from "../settings";

export const MONGODB_URL_VARIABLE = "TEST_MONGODB_URL";

export interface TestDatabase {
  readonly name: string;
  readonly host: string;
  readonly port: number;
  /** La base, con la cuenta que administra el servidor. */
  readonly admin: Db;
  /** La cuenta que solo lee esta base. */
  readonly reader: MongodbConfig;
  /** La cuenta que además escribe en ella. */
  readonly writer: MongodbConfig;
  /** Crea otra cuenta con estos permisos y ninguno más. */
  account(privileges: readonly Document[]): Promise<MongodbConfig>;
  /** Cuántas órdenes corren ahora en el servidor sobre esta base. */
  activeWork(): Promise<number>;
  /** Cuántos cursores quedan abiertos en el servidor sobre esta base. */
  openCursors(): Promise<number>;
  /** Cuántos pedidos de documentos de esta colección recibe el servidor mientras dura el trabajo. */
  requestsDuring(collection: string, work: () => Promise<void>): Promise<number>;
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

/**
 * Crea una base con un nombre al azar en el servidor de `TEST_MONGODB_URL`, cuya cuenta tiene que
 * poder crear bases y usuarios.
 */
export async function createMongodbTestDatabase(): Promise<TestDatabase> {
  const url = process.env[MONGODB_URL_VARIABLE];
  if (!url) {
    throw new Error(
      `${MONGODB_URL_VARIABLE} is missing: point it to a server where the suite may create databases and users`,
    );
  }
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = parsed.port === "" ? 27_017 : Number(parsed.port);
  const suffix = randomBytes(5).toString("hex");
  const name = `mxt_${suffix}`;
  const password = `mxs-${randomBytes(12).toString("hex")}`;
  const client = new MongoClient(url, { directConnection: true });
  await client.connect();
  const admin = client.db(name);
  let accounts = 0;

  // Los usuarios y los roles se crean en la base de la prueba: se van con ella.
  const user = async (role: string | { role: string; db: string }): Promise<MongodbConfig> => {
    accounts += 1;
    const login = `cuenta_${accounts}`;
    await admin.command({ createUser: login, pwd: password, roles: [role] });
    return {
      servers: `${host}:${port}`,
      database: name,
      authType: "password",
      user: login,
      password,
      authDatabase: name,
      readFrom: "primary",
      sslMode: "disable",
    };
  };
  const running = (match: Document) =>
    client
      .db("admin")
      .aggregate([
        { $currentOp: { allUsers: true, idleCursors: true } },
        { $match: { ns: { $regex: `^${name}\\.` }, ...match } },
      ])
      .toArray();

  return {
    name,
    host,
    port,
    admin,
    reader: await user("read"),
    writer: await user("readWrite"),
    async account(privileges) {
      const role = `rol_${accounts}`;
      await admin.command({ createRole: role, privileges, roles: [] });
      return user({ role, db: name });
    },
    activeWork: async () => (await running({ active: true })).length,
    openCursors: async () => (await running({ type: "idleCursor" })).length,
    async requestsDuring(collection, work) {
      // El registro de órdenes es de cada base: no ve lo que hagan otras pruebas a la vez.
      const match = { ns: `${name}.${collection}`, op: { $in: ["query", "getmore"] } };
      const seen = () => admin.collection("system.profile").countDocuments(match);
      await admin.command({ profile: 2 });
      try {
        const before = await seen();
        await work();
        return (await seen()) - before;
      } finally {
        await admin.command({ profile: 0 });
      }
    },
    async drop() {
      await admin.command({ dropAllUsersFromDatabase: 1 });
      await admin.command({ dropAllRolesFromDatabase: 1 });
      await admin.dropDatabase();
      await client.close();
    },
  };
}
