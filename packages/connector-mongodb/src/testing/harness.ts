/**
 * Cómo se prueba el conector con la suite de conformidad: contra un MongoDB de verdad (un contenedor
 * en la integración continua), por la puerta a la red real y con una base nueva por corrida.
 *
 *   TEST_MONGODB_URL=mongodb://raiz:clave@localhost:27017 \
 *     pnpm conformance packages/connector-mongodb/src/testing/harness.ts#mongodbHarness
 *
 * La URL debe ser de una cuenta que pueda crear bases y usuarios. Cada tabla de la suite se carga
 * como una colección, con el tipo propio de MongoDB cuando lo hay. Lo que MongoDB no tiene (un día sin
 * hora, una hora de reloj, una hora del día) se guarda como texto y se corrige con `typeOverrides`,
 * que es lo que haría una persona al cargar la colección.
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

/** Una contraseña que la fuente rechaza, larga y reconocible. */
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** Un puerto donde no atiende nadie. */
const NOBODY_PORT = 1;
const SLOW_VIEW = "lento";
/** La tabla de tipos sin `_id`: MongoDB se lo pone a todo documento y la suite no lo espera. */
const TYPES_VIEW = "tipos_sin_id";

/**
 * Lo que MongoDB no dice de la tabla de tipos: lo corrige quien carga la colección. `documento` va
 * como JSON para que quede en una columna, que es lo que la suite espera, y no una por campo.
 */
const TYPE_OVERRIDES = {
  fecha: "date",
  reloj: "datetime",
  hora: "time",
  documento: "json",
} as const;

/** Un valor de la suite como lo guardaría una aplicación en MongoDB. */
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

/** Una vista que tarda `ms` por documento: la espera corre dentro del servidor. */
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
    // Escribe en una sola colección, la última: quien mire solo la primera no lo ve.
    const partialWriter = await database.account([
      { resource: inAll, actions: ["find", "listCollections"] },
      { resource: { db: database.name, collection: last }, actions: ["insert"] },
    ]);
    // Entra y ve qué colecciones hay, pero no puede leer ninguna.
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
      // Cincuenta milésimas por documento: tarda más de diez segundos en entregarlo todo.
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
