/**
 * What the two connectors of this package declare about themselves: MySQL (with the compatible
 * managed versions) and MariaDB. From the manifest come the connection form, the validation and
 * which field is stored encrypted: they bring no screen of their own.
 *
 * They are two connection types with the same code because the servers do not behave the same: what
 * a connector declares holds for everything that connects with it (ADR 0233).
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";
import {
  MARIADB_EXACT_NUMBERS,
  MARIADB_FORMULAS,
  MARIADB_VALUE_TYPES,
  MYSQL_EXACT_NUMBERS,
  MYSQL_FORMULAS,
} from "./formulas";

export const MYSQL_CONNECTOR_ID = "mysql";
export const MARIADB_CONNECTOR_ID = "mariadb";

/** How the connection is encrypted. */
export const SSL_MODES = ["verify-full", "require", "disable"] as const;
export type SslMode = (typeof SSL_MODES)[number];

export const MYSQL_CONNECTION_FIELDS = [
  {
    key: "host",
    kind: "text",
    format: "server",
    label: { en: "Server", es: "Servidor" },
    help: {
      en: "Name or address of the server that runs the database.",
      es: "Nombre o dirección del servidor donde corre la base de datos.",
    },
    required: true,
    example: "base.ejemplo.test",
  },
  {
    key: "port",
    kind: "integer",
    label: { en: "Port", es: "Puerto" },
    required: false,
    default: 3306,
    min: 1,
    max: 65535,
  },
  {
    key: "database",
    kind: "text",
    label: { en: "Database", es: "Base de datos" },
    required: true,
    example: "ventas",
  },
  {
    key: "user",
    kind: "text",
    label: { en: "User", es: "Usuario" },
    help: {
      en: "Use a user that can only read. The product never writes, and this user is the only real guarantee of it.",
      es: "Usa un usuario que solo pueda leer. El producto nunca escribe, y ese usuario es la única garantía real de ello.",
    },
    required: true,
  },
  {
    key: "password",
    kind: "secret",
    label: { en: "Password", es: "Contraseña" },
    required: true,
  },
  {
    key: "sslMode",
    kind: "select",
    label: { en: "Encryption", es: "Cifrado de la conexión" },
    help: {
      en: "Verify checks the server certificate. Without verification the traffic is encrypted, but someone could pose as the server and get the password. Without encryption, someone on the network can read the data and get the password.",
      es: "Verificar comprueba el certificado del servidor. Sin verificar, el tráfico va cifrado, pero alguien podría hacerse pasar por el servidor y obtener la contraseña. Sin cifrar, alguien en la red puede leer los datos y obtener la contraseña.",
    },
    required: false,
    default: "verify-full",
    advanced: true,
    options: [
      {
        value: "verify-full",
        label: {
          en: "Encrypt and verify the certificate",
          es: "Cifrar y verificar el certificado",
        },
      },
      {
        value: "require",
        label: { en: "Encrypt without verifying", es: "Cifrar sin verificar" },
      },
      {
        value: "disable",
        label: { en: "Do not encrypt", es: "No cifrar" },
        unencrypted: true,
      },
    ],
  },
] as const satisfies readonly ConnectorField[];

const DIALECT = {
  name: "mysql",
  identifierQuote: "backtick",
  identifierEscape: "doubled",
  // The session removes `NO_BACKSLASH_ESCAPES` from the server mode (`connection.ts`), so the
  // backslash always escapes inside a text.
  stringEscape: "backslash",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  // The values travel as text and the placeholder carries its type, so that they are compared as
  // what they are also where no column gives them a type. `DECIMAL(65,0)` and not `SIGNED`: a
  // 64-bit unsigned integer does not fit in `SIGNED` and the server would wrap it around without
  // warning. The connector rejects beforehand a number that does not fit in the type, because the
  // server would trim it silently. An instant arrives with `Z` and the connector sends it as UTC
  // time, the session zone.
  parameterTypes: {
    integer: "DECIMAL(65,0)",
    decimal: "DECIMAL(65,30)",
    float: "DOUBLE",
    boolean: "SIGNED",
    date: "DATE",
    datetime: "DATETIME(6)",
    instant: "DATETIME(6)",
    time: "TIME(6)",
  },
  rowLimit: "limit",
  // With one more, error 1473 in both servers.
  nestedSelects: 63,
} as const;

export const MYSQL_MANIFEST = {
  contract: 3,
  id: MYSQL_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "MySQL database", es: "Base de datos MySQL" },
  description: {
    en: "Reads tables and views from a MySQL or MySQL-compatible server, in a read-only session. MariaDB has its own connection type.",
    es: "Lee tablas y vistas de un servidor MySQL o compatible con MySQL, en una sesión de solo lectura. MariaDB tiene su propio tipo de conexión.",
  },
  family: "sql",
  settingsVersion: 1,
  config: { fields: MYSQL_CONNECTION_FIELDS },
  dialect: {
    ...DIALECT,
    // MySQL sometimes keeps the order of a subquery: not when numbering the rows of a union of
    // tables. The text as the connector delivers it, compared by its bytes and without ignoring
    // trailing spaces. A `FLOAT` is written with six digits, so no operation is done on those
    // columns there.
    grouping: {
      exactText: "CONVERT({x} USING utf8mb4) COLLATE utf8mb4_0900_bin",
      textRoundsFloats: true,
      losesQueryOrder: true,
    },
    formulas: MYSQL_FORMULAS,
    exactNumbers: MYSQL_EXACT_NUMBERS,
  },
  capabilities: ["catalog", "cancel", "streaming", "read_only_session"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;

export const MARIADB_MANIFEST = {
  ...MYSQL_MANIFEST,
  id: MARIADB_CONNECTOR_ID,
  // The name is read by whoever writes the query, a person or the agent: it is not MySQL's SQL.
  dialect: {
    ...DIALECT,
    name: "mariadb",
    // MariaDB ignores the `ORDER BY` of a subquery, also if outside it is only filtered.
    grouping: {
      exactText: "CONVERT({x} USING utf8mb4) COLLATE utf8mb4_nopad_bin",
      textRoundsFloats: true,
      losesQueryOrder: true,
      filteringLosesOrder: true,
    },
    formulas: MARIADB_FORMULAS,
    valueTypes: MARIADB_VALUE_TYPES,
    exactNumbers: MARIADB_EXACT_NUMBERS,
  },
  name: { en: "MariaDB database", es: "Base de datos MariaDB" },
  description: {
    en: "Reads tables and views from a MariaDB server, in a read-only session.",
    es: "Lee tablas y vistas de un servidor MariaDB, en una sesión de solo lectura.",
  },
} as const satisfies ConnectorManifest;
