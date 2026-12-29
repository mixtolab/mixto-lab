/**
 * Reads the connection data and the options of a collection. Everything a person wrote is checked
 * here, before asking anything of the network. Errors name the field, never the value.
 */
import { domainToASCII } from "node:url";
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

/** The connection data, ready to connect. */
export interface MongodbSettings {
  /** The servers typed one by one. Empty when a `mongodb+srv://` address was typed. */
  readonly servers: readonly NetworkTarget[];
  /** The name whose servers the DNS knows. */
  readonly clusterName: string | null;
  readonly database: string;
  readonly credential: {
    readonly user: string;
    readonly password: string;
    readonly database: string;
  } | null;
  readonly readFrom: ReadFrom;
  readonly sslMode: SslMode;
}

/** More servers than a replica set admits is not the list of one. */
export const MAX_SERVERS = 50;

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

const ADDRESS_HELP = {
  text: {
    en: "Of the address, leave only mongodb+srv:// and the server name. The user, the password, the database and the rest go in their own fields.",
    es: "De la dirección, deja solo mongodb+srv:// y el nombre del servidor. El usuario, la contraseña, la base y lo demás van en sus propios campos.",
  },
};

/** `[::1]:27017`, `10.0.0.5`, `base.ejemplo.test:27018`. */
const SERVER = /^(?:\[([0-9a-f:.]+)\]|([^\s:[\]/@?#,]+))(?::(\d{1,5}))?$/i;

/** A server with its port, or `undefined` if it does not have that shape. */
export function serverOf(text: string): NetworkTarget | undefined {
  const match = SERVER.exec(text.trim());
  const host = match?.[1] ?? match?.[2];
  if (!match || host === undefined) return undefined;
  const port = match[3] === undefined ? DEFAULT_PORT : Number(match[3]);
  return port >= 1 && port <= 65_535 ? { host, port } : undefined;
}

const SRV_SCHEME = /^\s*mongodb\+srv:/i;
/** `mongodb+srv://` and a name, with nothing else: the rest of what a provider gives has its own fields. */
const SRV_ADDRESS = /^mongodb\+srv:\/\/([^\s/\\@:?#]+)\/?$/i;
/** At least two labels: any server on the internet would belong to a single one. */
const CLUSTER_NAME = /^[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})+$/;

/**
 * The name in a `mongodb+srv://` address. The form of the field already asks for this (ADR 0295), but
 * a stored value is read without that check, so it is looked at again here. Nothing of the value is
 * repeated: this field is not stored encrypted.
 */
function clusterNameOf(text: string): string {
  const name = SRV_ADDRESS.exec(text.trim())?.[1] ?? "";
  const host = domainToASCII(name.endsWith(".") ? name.slice(0, -1) : name).toLowerCase();
  // An address made of numbers has no servers behind it in the DNS.
  if (!CLUSTER_NAME.test(host) || /^[\d.]+$/.test(host)) {
    throw new SourceError("configuration", "The address is not valid", { help: ADDRESS_HELP });
  }
  return host;
}

/** Is the server of the same domain as the name? MongoDB requires it of every driver. */
export function belongsTo(server: string, clusterName: string): boolean {
  const labels = clusterName.split(".");
  // With two labels the whole name is the domain; with more, the first one is dropped.
  const domain = labels.length < 3 ? clusterName : labels.slice(1).join(".");
  return server.toLowerCase().endsWith(`.${domain}`);
}

function serversOf(text: string): NetworkTarget[] {
  if (text.includes("://") || text.includes("@")) {
    // A full address may bring the password, and this field is not stored encrypted.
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

/** What MongoDB does not admit in the name of a database. */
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
  const settings = {
    database: databaseOf(config.database),
    credential,
    readFrom: config.readFrom ?? "primary",
    sslMode: config.sslMode ?? "verify-full",
  } as const;
  return SRV_SCHEME.test(config.servers)
    ? { ...settings, servers: [], clusterName: clusterNameOf(config.servers) }
    : { ...settings, servers: serversOf(config.servers), clusterName: null };
}

// ── Options of a collection ──────────────────────────────────────────────────────────

export interface CollectionSettings {
  readonly collection: string;
  readonly filter: BSON.Document;
  readonly flattenDepth: number;
  /** How many documents are looked at to choose the columns. 0, all. */
  readonly sample: number;
  readonly newFields: NewFields;
}

/** Operators that run code inside the server: a condition does not need them. */
const CODE_OPERATORS = new Set(["$where", "$function", "$accumulator", "$code"]);
/**
 * The values JSON does not have, as MongoDB writes them. Anything else that starts with `$` is an
 * operator.
 */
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
/** What the server admits nested in a condition, and less than what fits in the stack. */
const MAX_FILTER_DEPTH = 100;

function ownValueOf(raw: object): unknown {
  let value: unknown;
  try {
    // Without `relaxed`: with it, a long integer comes back as a machine number and loses digits.
    value = BSON.EJSON.deserialize({ value: raw }, { relaxed: false }).value;
  } catch {
    value = undefined;
  }
  // A badly written date is not an error for the library: it arrives as a date without a value.
  const isValid =
    value instanceof Date ? !Number.isNaN(value.getTime()) : value instanceof BSON.BSONValue;
  if (!isValid) {
    throw invalid("A date, an identifier or a number of the condition is not valid");
  }
  return value;
}

/**
 * What was written, with MongoDB's own values already converted. Operators stay as they are: the
 * library's reader joins a value with its neighbors and loses the rest without warning
 * (`{"$regex": "^a", "$ne": "ab"}` is left with only the first half).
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
 * The condition as the server receives it. An integer that does not fit exactly in a machine number
 * is rejected: it would look for another value without warning.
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
  // A bare `{"$oid": "…"}` is a value, not a condition.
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
