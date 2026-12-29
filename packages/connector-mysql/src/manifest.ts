/**
 * Lo que declaran de sí mismos los dos conectores de este paquete: MySQL (con las versiones
 * administradas compatibles) y MariaDB. Del manifiesto salen el formulario de la conexión, la
 * validación y qué campo se guarda cifrado: no traen pantalla propia.
 *
 * Son dos tipos de conexión con el mismo código porque los servidores no se comportan igual: lo
 * que un conector declara vale para todo lo que se conecta con él (ADR 0233).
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

/** Cómo se cifra la conexión. */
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
  // La sesión quita `NO_BACKSLASH_ESCAPES` del modo del servidor (`connection.ts`), así que la
  // barra invertida siempre escapa dentro de un texto.
  stringEscape: "backslash",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  // Los valores viajan como texto y la marca lleva su tipo, para que se comparen como lo que
  // son también donde ninguna columna les da tipo. `DECIMAL(65,0)` y no `SIGNED`: un entero sin
  // signo de 64 bits no cabe en `SIGNED` y el servidor lo daría vuelta sin avisar. El conector
  // rechaza antes un número que no quepa en el tipo, porque el servidor lo recortaría callado.
  // Un instante llega con `Z` y el conector lo manda como hora de UTC, la zona de la sesión.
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
  // Con uno más, el error 1473 en los dos servidores.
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
    // MySQL conserva a veces el orden de una subconsulta: no al numerar las filas de una unión de
    // tablas.
    // El texto como lo entrega el conector, comparado por sus bytes y sin ignorar los espacios del
    // final. Un `FLOAT` se escribe con seis cifras, así que sobre esas columnas no se opera allá.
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
  // El nombre lo leen quien escribe la consulta, una persona o el agente: no es el SQL de MySQL.
  dialect: {
    ...DIALECT,
    name: "mariadb",
    // MariaDB ignora el `ORDER BY` de una subconsulta, también si por fuera solo se filtra.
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
