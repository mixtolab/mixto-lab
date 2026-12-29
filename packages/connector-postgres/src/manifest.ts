/**
 * Lo que el conector de Postgres declara de sí mismo. Del manifiesto salen el formulario de la
 * conexión, la validación y qué campo se guarda cifrado: este conector no trae pantalla propia.
 */
import { type ConnectorField, type ConnectorManifest, POSTGRES_FORMULAS } from "@mixto/connectors";

export const POSTGRES_CONNECTOR_ID = "postgres";

/** Cómo se cifra la conexión. */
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
    // Dentro de un nombre citado, la barra invertida no es un escape: solo se repite la comilla.
    identifierEscape: "doubled",
    // En un texto tampoco: la sesión fija `standard_conforming_strings` al abrirse
    // (`connection.ts`), así que no depende de cómo esté configurado el servidor. Los textos con
    // barra invertida se escriben con el prefijo `E'...'`, que el analizador ya conoce.
    stringEscape: "doubled",
    // Dos sentencias seguidas sin punto y coma son un error de sintaxis.
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    // Los valores viajan como texto y el servidor les da tipo por el lugar donde están. Donde no
    // hay lugar que lo diga (`{{a}} < {{b}}`, `select {{n}}`) los compara como textos, o falla.
    // Con el nombre de su tipo en la marca, un parámetro es del tipo que se declaró.
    //
    // `bigint` y no `integer`: un entero grande (un identificador de 19 dígitos) no cabe en
    // `integer`, y fallaría según el valor. Con `bigint` la comparación con una columna entera
    // de cualquier tamaño sigue usando su índice. El texto no lleva tipo: así se compara con
    // columnas como `uuid`, que se escriben como texto.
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
    // El texto como lo escribe el servidor (el de un `char(n)` con sus espacios) y comparado por
    // sus bytes, tenga la columna la intercalación que tenga (ADR 0226).
    grouping: {
      exactText: `CASE WHEN num_nulls({x}) = 0 THEN format('%s', {x}) COLLATE "C" END`,
    },
    formulas: POSTGRES_FORMULAS,
  },
  capabilities: ["catalog", "estimate", "cancel", "streaming", "read_only_session"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
