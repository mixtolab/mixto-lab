/**
 * How the connector is tested with the conformance suite: against a real MongoDB (a container in
 * continuous integration), through the real network gateway and with a new database per run.
 *
 *   TEST_MONGODB_URL=mongodb://raiz:clave@localhost:27017 \
 *   pnpm conformance packages/connector-mongodb/src/testing/harness.ts#mongodbHarness
 *
 * The URL must be of an account that can create databases and users. Each table of the suite is loaded
 * as a collection, with MongoDB's own type where there is one. What MongoDB does not have (a day
 * without time, a clock time, a time of day) is kept as text and corrected with `typeOverrides`, which
 * is what a person would do on loading the collection.
 */
import type { CommonValue } from "@mixto/connectors";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { BSON, type Db } from "mongodb";
import { createMongodbConnector } from "../connector";
import { createMongodbTestDatabase } from "./database";

/** A password the source rejects, long and recognizable. */
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** A port where nobody answers. */
const NOBODY_PORT = 1;
const SLOW_VIEW = "lento";
/**
 * The type table without `_id`: MongoDB puts it on every document and the suite does not expect it.
 */
const TYPES_VIEW = "tipos_sin_id";

/**
 * What MongoDB does not say of the type table: whoever loads the collection corrects it.
 * `documento` goes as JSON so it stays in one column, which is what the suite expects, and not one
 * per field.
 */
const TYPE_OVERRIDES = {
  fecha: "date",
  reloj: "datetime",
  hora: "time",
  documento: "json",
} as const;

/** A value of the suite as an application would keep it in MongoDB. */
function storedValue(type: string, value: CommonValue): unknown {
  if (value === null) return null;
  switch (type) {
    case "integer":
      return BSON.Long.fromString(String(value));
    case "decimal":
      return BSON.Decimal128.fromString(String(value));
    case "float":
      return new BSON.Double(Number(value));
    case "datetime":
      return String(value).endsWith("Z") ? new Date(String(value)) : value;
    case "binary":
      return new BSON.Binary(Buffer.from(String(value), "base64"));
    default:
      return value;
  }
}

async function loadTable(db: Db, table: Omit<FixtureTable, "key">): Promise<void> {
  const documents = table.rows.map((row) =>
    Object.fromEntries(
      table.columns.map((column, i) => [column.name, storedValue(column.type, row[i] ?? null)]),
    ),
  );
  await db.collection(table.name).insertMany(documents);
}

/** A view that takes `ms` per document: the wait runs inside the server. */
export async function createSlowView(db: Db, name: string, on: string, ms: number): Promise<void> {
  const body = `function () { sleep(${ms}); return 1; }`;
  await db.createCollection(name, {
    viewOn: on,
    pipeline: [{ $addFields: { pausa: { $function: { body, args: [], lang: "js" } } } }],
  });
}

async function startSource(fixture: ConformanceFixture): Promise<ConformanceSource> {
  const database = await createMongodbTestDatabase();
  try {
    for (const table of fixture.tables) await loadTable(database.admin, table);
    await database.admin.createCollection(TYPES_VIEW, {
      viewOn: "tipos",
      pipeline: [{ $project: { _id: 0 } }],
    });
    await createSlowView(database.admin, SLOW_VIEW, "largo", 50);
    const inAll = { db: database.name, collection: "" };
    const last = fixture.tables.at(-1)?.name ?? "";
    // It writes on a single collection, the last one: whoever looks only at the first does not see
    // it.
    const partialWriter = await database.account([
      { resource: inAll, actions: ["find", "listCollections"] },
      { resource: { db: database.name, collection: last }, actions: ["insert"] },
    ]);
    // It signs in and sees which collections there are, but cannot read any.
    const nobody = await database.account([{ resource: inAll, actions: ["listCollections"] }]);
    const config = database.reader;
    const nameOf = (key: FixtureTableKey) =>
      key === "types" ? TYPES_VIEW : (fixture.tables.find((t) => t.key === key)?.name ?? "");
    return {
      network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
      config,
      wrongCredential: { ...config, password: WRONG_PASSWORD },
      unreachable: { ...config, servers: `${database.host}:${NOBODY_PORT}` },
      noReadPermission: nobody,
      writer: database.writer,
      partialWriter,
      path: (key) => [nameOf(key)],
      read: (key) => ({
        options: { collection: nameOf(key) },
        ...(key === "types" ? { typeOverrides: TYPE_OVERRIDES } : {}),
      }),
      missingRead: (marker) => ({ options: { collection: marker } }),
      // Fifty milliseconds per document: it takes more than ten seconds to deliver everything.
      slow: { read: { options: { collection: SLOW_VIEW } } },
      activeWork: () => database.activeWork(),
      stop: () => database.drop(),
    };
  } catch (error) {
    await database.drop();
    throw error;
  }
}

export function mongodbHarness(): ConformanceHarness {
  return {
    connector: createMongodbConnector(),
    start: startSource,
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
