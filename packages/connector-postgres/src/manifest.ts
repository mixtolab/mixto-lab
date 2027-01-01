/**
 * What the Postgres connector declares about itself. From the manifest come the connection form,
 * the validation and which field is stored encrypted: this connector brings no screen of its own.
 */
import { type ConnectorField, type ConnectorManifest, POSTGRES_FORMULAS } from "@mixto/connectors";

export const POSTGRES_CONNECTOR_ID = "postgres";

/** How the connection is encrypted. */
export const SSL_MODES = ["verify-full", "require", "disable"] as const;
export type SslMode = (typeof SSL_MODES)[number];

export const POSTGRES_CONNECTION_FIELDS = [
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
    default: 5432,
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
      en: "Use a user that can only read. The product never writes, and this user is the only real guarantee of it. An account that can read the server's files or run programs is rejected.",
      es: "Usa un usuario que solo pueda leer. El producto nunca escribe, y ese usuario es la única garantía real de ello. Se rechaza una cuenta que pueda leer archivos del servidor o ejecutar programas.",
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
      en: "Verify checks the server certificate. Without verification the traffic is encrypted but the server could be someone else.",
      es: "Verificar comprueba el certificado del servidor. Sin verificar, el tráfico va cifrado pero el servidor podría ser otro.",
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

export const POSTGRES_MANIFEST = {
  contract: 3,
  id: POSTGRES_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "PostgreSQL database", es: "Base de datos PostgreSQL" },
  description: {
    en: "Reads tables and views from a PostgreSQL server, in a read-only session.",
    es: "Lee tablas y vistas de un servidor PostgreSQL, en una sesión de solo lectura.",
  },
  family: "sql",
  settingsVersion: 1,
  config: { fields: POSTGRES_CONNECTION_FIELDS },
  dialect: {
    name: "postgresql",
    identifierQuote: "double_quote",
    // Inside a quoted name, the backslash is not an escape: only the quote is repeated.
    identifierEscape: "doubled",
    // In a text neither: the session sets `standard_conforming_strings` on opening
    // (`connection.ts`), so it does not depend on how the server is configured. Texts with a
    // backslash are written with the `E'...'` prefix, which the parser already knows.
    stringEscape: "doubled",
    // Two statements in a row without a semicolon are a syntax error.
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    // The values travel as text and the server gives them a type by the place where they are. Where
    // there is no place that says it (`{{a}} < {{b}}`, `select {{n}}`) it compares them as texts,
    // or fails. With the name of its type in the placeholder, a parameter is of the declared type.
    //
    // `bigint` and not `integer`: a large integer (a 19-digit identifier) does not fit in
    // `integer`, and would fail depending on the value. With `bigint` the comparison with an
    // integer column of any size still uses its index. Text carries no type: that way it is
    // compared with columns like `uuid`, which are written as text.
    parameterTypes: {
      integer: "bigint",
      decimal: "numeric",
      float: "double precision",
      boolean: "boolean",
      date: "date",
      datetime: "timestamp",
      instant: "timestamptz",
      time: "time",
    },
    rowLimit: "limit",
    // A collation that takes different texts as equal has to be created on purpose, and given to the
    // column: the ones the server comes with do not.
    writtenText: { exact: true },
    // The text as the server writes it (that of a `char(n)` with its spaces) and compared by its
    // bytes, whatever collation the column has (ADR 0226).
    grouping: {
      exactText: `CASE WHEN num_nulls({x}) = 0 THEN format('%s', {x}) COLLATE "C" END`,
    },
    formulas: POSTGRES_FORMULAS,
  },
  capabilities: ["catalog", "estimate", "cancel", "streaming", "read_only_session"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
