/**
 * What the SQL Server connector (and compatible services) declares about itself. From the manifest
 * come the connection form, the validation and which field is stored encrypted: it brings no screen
 * of its own.
 *
 * It does not declare `read_only_session`: the source does not open read-only sessions. What
 * guarantees that nothing is written are the account's permissions, and the connector does not
 * query with one that can write (proposal, ADR 0253).
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";
import { EXACT_COLLATION, EXACT_NUMBERS, SQLSERVER_FORMULAS } from "./formulas";

export const SQLSERVER_CONNECTOR_ID = "sqlserver";

/** How the connection is encrypted. */
export const SSL_MODES = ["verify-full", "require", "disable"] as const;
export type SslMode = (typeof SSL_MODES)[number];

export const SQLSERVER_CONNECTION_FIELDS = [
  {
    key: "host",
    kind: "text",
    format: "server",
    label: { en: "Server", es: "Servidor" },
    help: {
      en: "Name or address of the server that runs the database. Named instances are reached by their port.",
      es: "Nombre o dirección del servidor donde corre la base de datos. A una instancia con nombre se entra por su puerto.",
    },
    required: true,
    example: "base.ejemplo.test",
  },
  {
    key: "port",
    kind: "integer",
    label: { en: "Port", es: "Puerto" },
    required: false,
    default: 1433,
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
      en: "A SQL Server user that can only read, for example a member of db_datareader. With a user that can write, no query runs.",
      es: "Un usuario de SQL Server que solo pueda leer, por ejemplo un miembro de db_datareader. Con un usuario que pueda escribir no se consulta.",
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
    key: "allowLinkedServers",
    kind: "boolean",
    label: {
      en: "Use even if the server has links to other servers",
      es: "Usar aunque el servidor tenga enlaces a otros servidores",
    },
    help: {
      en: "A linked server can take this user, with another credential, to write on another server, and the user does not see all its links. Off, nothing is queried if the server has links. Turn it on only if you know that no link allows writing.",
      es: "Un servidor enlazado puede llevar a este usuario, con otra clave, a escribir en otro servidor, y el usuario no ve todos sus enlaces. Apagada, si el servidor tiene enlaces no se consulta. Enciéndela solo si sabes que ningún enlace deja escribir.",
    },
    required: false,
    default: false,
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

/** How many digits fit in the types numbers are marked with. */
export const MAX_DIGITS = 38;
export const MAX_FRACTION = 18;

/**
 * The server admits 2,100 parameters per request, and the driver spends two: the query text and the
 * declaration of the others.
 */
export const MAX_PARAMETERS = 2098;

export const SQLSERVER_MANIFEST = {
  contract: 3,
  id: SQLSERVER_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "SQL Server database", es: "Base de datos SQL Server" },
  description: {
    en: "Reads tables and views from SQL Server or a compatible service. It only works with a user that can only read: that permission is what guarantees nothing is written.",
    es: "Lee tablas y vistas de SQL Server o un servicio compatible. Solo trabaja con un usuario que no pueda escribir: ese permiso es lo que garantiza que no se escriba nada.",
  },
  family: "sql",
  settingsVersion: 1,
  config: { fields: SQLSERVER_CONNECTION_FIELDS },
  dialect: {
    name: "tsql",
    identifierQuote: "bracket",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    // Two statements do not need a semicolon: `select 1 drop table t` are two.
    statementSeparator: "optional",
    parameters: { style: "named", prefix: "@" },
    // The values travel as text and the placeholder carries its type, so that a decimal does not go
    // through a machine number or get rounded. The connector rejects beforehand what does not fit.
    parameterTypes: {
      integer: `decimal(${MAX_DIGITS},0)`,
      decimal: `decimal(${MAX_DIGITS},${MAX_FRACTION})`,
      float: "float",
      boolean: "bit",
      date: "date",
      datetime: "datetime2(7)",
      // An instant arrives with `Z` and is sent as UTC time.
      instant: "datetime2(7)",
      time: "time(7)",
    },
    rowLimit: "top",
    // Without it, a letter outside the code page of the database arrives as a question mark.
    writtenText: { prefix: "N" },
    maxParameters: MAX_PARAMETERS,
    grouping: {
      // The text as the connector delivers it, without losing letters of other code pages, compared
      // letter by letter. With `ISNULL` and not `CAST`, because that way a `sql_variant` column is
      // rejected: its `CAST` to text would join two times of the same minute.
      exactText: `ISNULL(CAST(NULL AS nvarchar(max)), {x}) COLLATE ${EXACT_COLLATION}`,
      // Not even so do trailing spaces count: with something behind they are no longer at the end.
      distinctText: "({x} + N'.')",
      // Nor the trailing zeros of some bytes. Written as text they count. With a byte behind does not
      // work: the server takes as ordered what it already ordered without it, and splits the groups.
      distinctBinary: `(CONVERT(varchar(max), {x}, 2) COLLATE ${EXACT_COLLATION})`,
      // A `real` written as text is not the number the connector delivers.
      textRoundsFloats: true,
      losesQueryOrder: true,
      filteringLosesOrder: true,
      plainSubqueries: true,
      plainValues: true,
      // A `datetime` holds thirds of a hundredth: it delivers `.003` and is compared as `.0033333`.
      roundsClock: true,
      rowNumberOrder: "(SELECT NULL)",
      countFunction: "COUNT_BIG",
      integerTotals: `decimal(${MAX_DIGITS},0)`,
    },
    // Measured: 100 simple subqueries one inside another run and 104 do not (error 191). The server also
    // counts the parentheses between them, so slack is left.
    nestedSelects: 60,
    exactNumbers: EXACT_NUMBERS,
    formulas: SQLSERVER_FORMULAS,
  },
  capabilities: ["catalog", "cancel", "streaming"],
  requirements: ["outbound_network"],
  // There is no read-only session to offer: the guarantee is that the account cannot write.
  requiresReadOnlyCredential: true,
} as const satisfies ConnectorManifest;
