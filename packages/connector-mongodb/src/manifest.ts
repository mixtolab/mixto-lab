/**
 * What the MongoDB connector declares about itself. From the manifest come the connection form, that
 * of each collection's options, the validation and which field is stored encrypted: it brings no
 * screen of its own.
 *
 * MongoDB does not run SQL: a collection is read whole as a table, loaded into the store and queried
 * there, the same as a resource of a web service (ADR 0278). That is why what is read is said by the
 * options and there is no `catalog`: the loads screen is that of the connectors that read by options,
 * and a catalog asks for the columns of each resource, which here are not known without reading the
 * documents.
 */
import type { ConnectorField, ConnectorManifest, ResourceField } from "@mixto/connectors";

export const MONGODB_CONNECTOR_ID = "mongodb";

/** How the connection is encrypted. */
export const SSL_MODES = ["verify-full", "require", "disable"] as const;
export type SslMode = (typeof SSL_MODES)[number];

export const AUTH_TYPES = ["password", "none"] as const;
export type AuthType = (typeof AUTH_TYPES)[number];

/** Which server of a replica set is read from. */
export const READ_FROM = ["primary", "secondary"] as const;
export type ReadFrom = (typeof READ_FROM)[number];

/** What is done with a field that appears after deciding the columns. */
export const NEW_FIELDS = ["stop", "leave_out"] as const;
export type NewFields = (typeof NEW_FIELDS)[number];

export const DEFAULT_PORT = 27017;
export const DEFAULT_SAMPLE = 10_000;
export const DEFAULT_FLATTEN_DEPTH = 3;

const WITH_PASSWORD = { field: "authType", equals: "password" } as const;

export const MONGODB_CONNECTION_FIELDS = [
  {
    key: "servers",
    kind: "text",
    format: "servers",
    label: { en: "Server or servers", es: "Servidor o servidores" },
    help: {
      en: "Name or address, with its port if it is not 27017. For a replica set, write one or more of its servers separated by commas: the others are found from there. If the service gives you an address that starts with mongodb+srv://, write only that and the server name, as in mongodb+srv://group.example.test.",
      es: "Nombre o dirección, con su puerto si no es el 27017. Si es un conjunto de réplicas, escribe uno o más de sus servidores separados por comas: los demás se encuentran a partir de ahí. Si el servicio te da una dirección que empieza con mongodb+srv://, escribe solo eso y el nombre del servidor, como en mongodb+srv://grupo.ejemplo.test.",
    },
    required: true,
    example: "base1.ejemplo.test:27017, base2.ejemplo.test:27017",
  },
  {
    key: "database",
    kind: "text",
    label: { en: "Database", es: "Base de datos" },
    required: true,
    example: "ventas",
  },
  {
    key: "authType",
    kind: "select",
    label: { en: "How to sign in", es: "Cómo identificarse" },
    required: false,
    default: "password",
    options: [
      { value: "password", label: { en: "User and password", es: "Usuario y contraseña" } },
      { value: "none", label: { en: "No credential", es: "Sin credencial" } },
    ],
  },
  {
    key: "user",
    kind: "text",
    label: { en: "User", es: "Usuario" },
    help: {
      en: "Use a user with the read role on this database. The product never writes, and this user is the only real guarantee of it.",
      es: "Usa un usuario con el rol read sobre esta base. El producto nunca escribe, y ese usuario es la única garantía real de ello.",
    },
    required: true,
    visibleWhen: WITH_PASSWORD,
  },
  {
    key: "password",
    kind: "secret",
    label: { en: "Password", es: "Contraseña" },
    required: true,
    visibleWhen: WITH_PASSWORD,
  },
  {
    key: "authDatabase",
    kind: "text",
    label: { en: "Database where the user was created", es: "Base donde se creó el usuario" },
    help: {
      en: "Usually admin. If the server rejects a password that is right, try the name of the database itself.",
      es: "Casi siempre es admin. Si el servidor rechaza una contraseña que está bien, prueba con el nombre de la misma base.",
    },
    required: false,
    default: "admin",
    visibleWhen: WITH_PASSWORD,
    advanced: true,
  },
  {
    key: "readFrom",
    kind: "select",
    label: { en: "Which server to read from", es: "De qué servidor leer" },
    help: {
      en: "Only matters in a replica set. The main server has the latest data. A copy may be some seconds behind, but reading from it does not add load to the main one.",
      es: "Solo cuenta en un conjunto de réplicas. El principal tiene los datos más recientes. Una copia puede ir unos segundos atrás, pero leer de ella no carga al principal.",
    },
    required: false,
    default: "primary",
    advanced: true,
    options: [
      { value: "primary", label: { en: "The main one", es: "El principal" } },
      {
        value: "secondary",
        label: { en: "A copy, if there is one", es: "Una copia, si hay" },
      },
    ],
  },
  {
    key: "sslMode",
    kind: "select",
    label: { en: "Encryption", es: "Cifrado de la conexión" },
    help: {
      en: "Verify checks the server certificate. Without verification the traffic is encrypted, but someone could pose as the server. Without encryption, someone on the network can read the data.",
      es: "Verificar comprueba el certificado del servidor. Sin verificar, el tráfico va cifrado, pero alguien podría hacerse pasar por el servidor. Sin cifrar, alguien en la red puede leer los datos.",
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

export const MONGODB_RESOURCE_FIELDS = [
  {
    key: "collection",
    kind: "text",
    label: { en: "Collection", es: "Colección" },
    help: {
      en: "The collection or view to read, as it is written in the database.",
      es: "La colección o vista que se lee, tal como está escrita en la base.",
    },
    required: true,
    example: "pedidos",
  },
  {
    key: "filter",
    kind: "text",
    label: { en: "Only the documents that meet", es: "Solo los documentos que cumplan" },
    help: {
      en: 'A condition as MongoDB writes it, in JSON. A date goes as {"$date": "2026-01-31T00:00:00Z"} and an identifier as {"$oid": "…"}. Leave it empty to read them all.',
      es: 'Una condición como las escribe MongoDB, en JSON. Una fecha va como {"$date": "2026-01-31T00:00:00Z"} y un identificador como {"$oid": "…"}. Déjalo vacío para leerlos todos.',
    },
    required: false,
    multiline: true,
    example: '{"estado": "pagado", "total": {"$gte": 100}}',
  },
  {
    key: "flattenDepth",
    kind: "integer",
    label: { en: "Levels to flatten", es: "Niveles a aplanar" },
    help: {
      en: "A document inside another becomes columns named cliente.nombre, down to this many levels. Deeper, and lists, stay as one JSON column. 0 leaves everything nested as JSON.",
      es: "Un documento dentro de otro se vuelve columnas con nombre cliente.nombre, hasta esta cantidad de niveles. Más abajo, y las listas, quedan en una sola columna JSON. Con 0 todo lo anidado queda como JSON.",
    },
    required: false,
    default: DEFAULT_FLATTEN_DEPTH,
    min: 0,
    max: 10,
    advanced: true,
  },
  {
    key: "sampleDocuments",
    kind: "integer",
    label: {
      en: "Documents looked at to choose the columns",
      es: "Documentos que se miran para elegir las columnas",
    },
    help: {
      en: "Each document can have its own fields. Before reading, half of these are looked at from the start of the collection and half from the most recent ones. 0 looks at them all, and takes about twice as long.",
      es: "Cada documento puede tener sus propios campos. Antes de leer se mira la mitad de estos desde el comienzo de la colección y la otra mitad desde los más recientes. Con 0 se miran todos, y tarda cerca del doble.",
    },
    required: false,
    default: DEFAULT_SAMPLE,
    min: 0,
    max: 10_000_000,
    advanced: true,
  },
  {
    key: "newFields",
    kind: "select",
    label: {
      en: "If a field appears that was not in those documents",
      es: "Si aparece un campo que no estaba en esos documentos",
    },
    required: false,
    default: "stop",
    advanced: true,
    options: [
      {
        value: "stop",
        label: { en: "Stop and say which one", es: "Detener la lectura y decir cuál" },
      },
      { value: "leave_out", label: { en: "Leave it out", es: "Dejarlo fuera" } },
    ],
  },
] as const satisfies readonly ResourceField[];

export const MONGODB_MANIFEST = {
  contract: 3,
  id: MONGODB_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "MongoDB database", es: "Base de datos MongoDB" },
  description: {
    en: "Reads a collection as a table: nested documents become columns, and the result is loaded to query it with SQL.",
    es: "Lee una colección como tabla: los documentos anidados se vuelven columnas, y el resultado se carga para consultarlo con SQL.",
  },
  family: "tabular",
  settingsVersion: 1,
  config: { fields: MONGODB_CONNECTION_FIELDS },
  resource: { fields: MONGODB_RESOURCE_FIELDS },
  // Cancelling cuts the read also on the server (`reader.ts`). It reads in batches, without holding
  // the whole collection in memory.
  capabilities: ["cancel", "streaming"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
