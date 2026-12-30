/**
 * A test database of its own in a real MongoDB, with the accounts each test asks for. The tests of
 * this connector, its harness and those of the app use it.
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
  /** The database, with the account that administers the server. */
  readonly admin: Db;
  /** The account that only reads this database. */
  readonly reader: MongodbConfig;
  /** The account that also writes in it. */
  readonly writer: MongodbConfig;
  /** Creates another account with these permissions and no other. */
  account(privileges: readonly Document[]): Promise<MongodbConfig>;
  /** How many commands are running now in the server on this database. */
  activeWork(): Promise<number>;
  /** How many cursors are left open in the server on this database. */
  openCursors(): Promise<number>;
  /** How many document requests of this collection the server receives while the job lasts. */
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
 * Creates a database with a random name in the server of `TEST_MONGODB_URL`, whose account has to
 * be able to create databases and users.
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

  // The users and roles are created in the test database: they go away with it.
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
      // The command log is per database: it does not see what other tests do at the same time.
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
