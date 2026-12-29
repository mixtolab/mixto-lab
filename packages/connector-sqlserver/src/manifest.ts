/**
 * Lo que declara de sí mismo el conector de SQL Server (y los servicios compatibles). Del
 * manifiesto salen el formulario de la conexión, la validación y qué campo se guarda cifrado: no
 * trae pantalla propia.
 *
 * No declara `read_only_session`: la fuente no abre sesiones de solo lectura. Lo que garantiza que
 * no se escribe son los permisos de la cuenta, y el conector no consulta con una que pueda
 * escribir (propuesta, ADR 0253).
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";
import { EXACT_COLLATION, EXACT_NUMBERS, SQLSERVER_FORMULAS } from "./formulas";

export const SQLSERVER_CONNECTOR_ID = "sqlserver";

/** Cómo se cifra la conexión. */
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

/** Cuántas cifras caben en los tipos con que se marcan los números. */
export const MAX_DIGITS = 38;
export const MAX_FRACTION = 18;

/**
 * El servidor admite 2.100 parámetros por pedido, y el controlador gasta dos: el texto de la consulta y
 * la declaración de los demás.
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
    // Dos sentencias no necesitan punto y coma: `select 1 drop table t` son dos.
    statementSeparator: "optional",
    parameters: { style: "named", prefix: "@" },
    // Los valores viajan como texto y la marca lleva su tipo, para que un decimal no pase por un
    // número de la máquina ni se redondee. El conector rechaza antes lo que no quepa.
    parameterTypes: {
      integer: `decimal(${MAX_DIGITS},0)`,
      decimal: `decimal(${MAX_DIGITS},${MAX_FRACTION})`,
      float: "float",
      boolean: "bit",
      date: "date",
      datetime: "datetime2(7)",
      // Un instante llega con `Z` y se manda como hora de UTC.
      instant: "datetime2(7)",
      time: "time(7)",
    },
    rowLimit: "top",
    maxParameters: MAX_PARAMETERS,
    grouping: {
      // El texto como lo entrega el conector, sin perder letras de otras páginas de códigos, comparado
      // letra por letra. Con `ISNULL` y no `CAST`, porque así una columna `sql_variant` se rechaza: su
      // `CAST` a texto juntaría dos horas del mismo minuto.
      exactText: `ISNULL(CAST(NULL AS nvarchar(max)), {x}) COLLATE ${EXACT_COLLATION}`,
      // Ni así cuentan los espacios del final: con algo detrás ya no son del final.
      distinctText: "({x} + N'.')",
      // Ni los ceros del final de unos bytes. Escritos como texto cuentan. Con un byte detrás no sirve:
      // el servidor da por ordenado lo que ya ordenó sin él, y parte los grupos.
      distinctBinary: `(CONVERT(varchar(max), {x}, 2) COLLATE ${EXACT_COLLATION})`,
      // Un `real` escrito como texto no es el número que entrega el conector.
      textRoundsFloats: true,
      losesQueryOrder: true,
      filteringLosesOrder: true,
      plainSubqueries: true,
      plainValues: true,
      // Un `datetime` guarda tercios de centésima: entrega `.003` y se compara como `.0033333`.
      roundsClock: true,
      rowNumberOrder: "(SELECT NULL)",
      countFunction: "COUNT_BIG",
      integerTotals: `decimal(${MAX_DIGITS},0)`,
    },
    // Medido: 100 subconsultas simples una dentro de otra corren y 104 no (error 191). El servidor cuenta también los
    // paréntesis que van entre ellas, así que se deja holgura.
    nestedSelects: 60,
    exactNumbers: EXACT_NUMBERS,
    formulas: SQLSERVER_FORMULAS,
  },
  capabilities: ["catalog", "cancel", "streaming"],
  requirements: ["outbound_network"],
  // No hay sesión de solo lectura que ofrecer: la garantía es que la cuenta no pueda escribir.
  requiresReadOnlyCredential: true,
} as const satisfies ConnectorManifest;
