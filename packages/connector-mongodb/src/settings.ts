/**
 * Lee los datos de la conexión y las opciones de una colección. Todo lo que escribió una persona se
 * revisa aquí, antes de pedir nada a la red. Los errores nombran el campo, nunca el valor.
 */
import {
  type ConfigOf,
  type NetworkTarget,
  type ResourceOptionsOf,
  SourceError,
} from "@mixto/connectors";
import { BSON } from "mongodb";
import {
  type AuthType,
  DEFAULT_FLATTEN_DEPTH,
  DEFAULT_PORT,
  DEFAULT_SAMPLE,
  type MONGODB_MANIFEST,
  type NewFields,
  type ReadFrom,
  type SslMode,
} from "./manifest";

export type MongodbConfig = ConfigOf<typeof MONGODB_MANIFEST>;
export type MongodbResourceOptions = ResourceOptionsOf<typeof MONGODB_MANIFEST>;

/** Los datos de la conexión, listos para conectar. */
export interface MongodbSettings {
  readonly servers: readonly NetworkTarget[];
  readonly database: string;
  readonly credential: {
    readonly user: string;
    readonly password: string;
    readonly database: string;
  } | null;
  readonly readFrom: ReadFrom;
  readonly sslMode: SslMode;
}

/** Más servidores que los que admite un conjunto de réplicas no es una lista de uno. */
export const MAX_SERVERS = 50;

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

const SRV_HELP = {
  text: {
    en: "An address that starts with mongodb+srv:// hides the names of the servers behind one name, and it cannot be used yet. In the service that gave it to you, ask for the address for older drivers: it starts with mongodb:// and lists the servers. Write here only those servers, separated by commas.",
    es: "Una dirección que empieza con mongodb+srv:// esconde los nombres de los servidores detrás de uno solo, y todavía no se puede usar. En el servicio que te la dio, pide la dirección para controladores antiguos: empieza con mongodb:// y trae la lista de servidores. Escribe aquí solo esos servidores, separados por comas.",
  },
};

/** `[::1]:27017`, `10.0.0.5`, `base.ejemplo.test:27018`. */
const SERVER = /^(?:\[([0-9a-f:.]+)\]|([^\s:[\]/@?#,]+))(?::(\d{1,5}))?$/i;

/** Un servidor con su puerto, o `undefined` si no tiene esa forma. */
export function serverOf(text: string): NetworkTarget | undefined {
  const match = SERVER.exec(text.trim());
  const host = match?.[1] ?? match?.[2];
  if (!match || host === undefined) return undefined;
  const port = match[3] === undefined ? DEFAULT_PORT : Number(match[3]);
  return port >= 1 && port <= 65_535 ? { host, port } : undefined;
}

function serversOf(text: string): NetworkTarget[] {
  if (/^\s*mongodb\+srv:/i.test(text)) {
    throw new SourceError("configuration", "An SRV address cannot be used: list the servers", {
      help: SRV_HELP,
    });
  }
  if (text.includes("://") || text.includes("@")) {
    // Una dirección completa puede traer la contraseña, y este campo no se guarda cifrado.
    throw invalid("Write only the servers, without mongodb://, a user or a password");
  }
  const parts = text.split(",").filter((part) => part.trim() !== "");
  if (parts.length === 0) throw invalid("The connection needs a server");
  if (parts.length > MAX_SERVERS) throw invalid("There are too many servers");
  return parts.map((part) => {
    const server = serverOf(part);
    if (!server) throw invalid("A server is not a name or an address with its port");
    return server;
  });
}

/** Lo que MongoDB no admite en el nombre de una base. */
function databaseOf(text: string): string {
  if (text === "" || /[/\\. "$*<>:|?\0]/.test(text) || Buffer.byteLength(text) > 63) {
    throw invalid("The database name is not valid");
  }
  return text;
}

export function settingsOf(config: MongodbConfig): MongodbSettings {
  const authType: AuthType = config.authType ?? "password";
  let credential: MongodbSettings["credential"] = null;
  if (authType === "password") {
    const { user, password } = config;
    if (!user || !password) throw invalid("The connection needs a user and a password");
    credential = { user, password, database: config.authDatabase ?? "admin" };
  }
  return {
    servers: serversOf(config.servers),
    database: databaseOf(config.database),
    credential,
    readFrom: config.readFrom ?? "primary",
    sslMode: config.sslMode ?? "verify-full",
  };
}

// ── Opciones de una colección ──────────────────────────────────────────────────────────

export interface CollectionSettings {
  readonly collection: string;
  readonly filter: BSON.Document;
  readonly flattenDepth: number;
  /** Cuántos documentos se miran para elegir las columnas. 0, todos. */
  readonly sample: number;
  readonly newFields: NewFields;
}

/** Operadores que corren código dentro del servidor: una condición no los necesita. */
const CODE_OPERATORS = new Set(["$where", "$function", "$accumulator", "$code"]);
/** Los valores que JSON no tiene, como los escribe MongoDB. Lo demás que empieza con `$` es operador. */
const VALUE_KEYS = new Set([
  "$oid",
  "$date",
  "$numberInt",
  "$numberLong",
  "$numberDouble",
  "$numberDecimal",
  "$binary",
  "$uuid",
  "$timestamp",
  "$regularExpression",
  "$minKey",
  "$maxKey",
]);
/** Lo que el servidor admite anidado en una condición, y menos de lo que cabe en la pila. */
const MAX_FILTER_DEPTH = 100;

function ownValueOf(raw: object): unknown {
  let value: unknown;
  try {
    // Sin `relaxed`: con él, un entero largo vuelve como número de la máquina y pierde cifras.
    value = BSON.EJSON.deserialize({ value: raw }, { relaxed: false }).value;
  } catch {
    value = undefined;
  }
  // Una fecha mal escrita no es un error para la librería: llega como una fecha sin valor.
  const isValid =
    value instanceof Date ? !Number.isNaN(value.getTime()) : value instanceof BSON.BSONValue;
  if (!isValid) {
    throw invalid("A date, an identifier or a number of the condition is not valid");
  }
  return value;
}

/**
 * Lo escrito, con los valores propios de MongoDB ya convertidos. Los operadores quedan tal cual: el
 * lector de la librería junta un valor con sus vecinos y pierde el resto sin avisar
 * (`{"$regex": "^a", "$ne": "ab"}` queda solo en la primera mitad).
 */
function filterValueOf(raw: unknown, depth = 0): unknown {
  if (raw === null || typeof raw !== "object") return raw;
  if (depth > MAX_FILTER_DEPTH) throw invalid("The condition is nested too deep");
  if (Array.isArray(raw)) return raw.map((item) => filterValueOf(item, depth + 1));
  const entries = Object.entries(raw);
  if (entries.some(([key]) => VALUE_KEYS.has(key))) {
    if (entries.length === 1) return ownValueOf(raw);
    throw invalid("A date, an identifier or a number of the condition has something else inside");
  }
  return Object.fromEntries(
    entries.map(([key, inner]) => {
      if (CODE_OPERATORS.has(key)) throw invalid("The condition cannot run code on the server");
      return [key, filterValueOf(inner, depth + 1)];
    }),
  );
}

function isObject(value: unknown): value is BSON.Document {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const INTEGER_SOURCE = /^-?\d+$/;

/**
 * La condición como la recibe el servidor. Un entero que no cabe exacto en un número de la máquina se
 * rechaza: buscaría otro valor sin avisar.
 */
export function filterOf(text: string | undefined): BSON.Document {
  if (text === undefined || text.trim() === "") return {};
  let unsafe = false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
      if (
        typeof value === "number" &&
        !Number.isSafeInteger(value) &&
        INTEGER_SOURCE.test(context?.source ?? "")
      ) {
        unsafe = true;
      }
      return value;
    });
  } catch {
    throw invalid("The condition is not valid JSON");
  }
  if (unsafe) {
    throw invalid('A number of the condition is too long: write it as {"$numberLong": "…"}');
  }
  const filter = isObject(parsed) ? filterValueOf(parsed) : undefined;
  // `{"$oid": "…"}` a secas es un valor, no una condición.
  if (!isObject(filter) || filter instanceof BSON.BSONValue || filter instanceof Date) {
    throw invalid("The condition must be a JSON object");
  }
  return filter;
}

export function collectionSettingsOf(options: MongodbResourceOptions): CollectionSettings {
  const { collection } = options;
  if (collection === "" || collection.includes("\0") || collection.includes("$")) {
    throw invalid("The collection name is not valid");
  }
  return {
    collection,
    filter: filterOf(options.filter),
    flattenDepth: options.flattenDepth ?? DEFAULT_FLATTEN_DEPTH,
    sample: options.sampleDocuments ?? DEFAULT_SAMPLE,
    newFields: options.newFields ?? "stop",
  };
}
