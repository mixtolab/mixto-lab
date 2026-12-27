/**
 * Lo que el conector de archivo remoto declara de sí mismo. Del manifiesto salen el formulario de la
 * conexión, el de cada archivo, la validación y qué campo se guarda cifrado: este conector no trae
 * pantalla propia.
 *
 * Una conexión es un lugar de donde se leen archivos, ante un proveedor: un enlace, un almacén de
 * objetos con su contenedor y su carpeta, o una carpeta en la nube compartida con una cuenta de
 * servicio. La persona elige ese lugar al crear la conexión, y el
 * conector no lee nada fuera de él. Qué archivo se lee y cómo lo dicen las opciones del recurso:
 * su nombre dentro del lugar, su formato y las mismas opciones de lectura que un archivo subido
 * (`@mixto/source-kit/file-options`). No tiene catálogo, así que la pantalla de recursos de la tarea
 * 28 sirve tal cual (ADR 0091).
 */
import type { ConnectorField, ConnectorManifest, ResourceField } from "@mixto/connectors";
import { FILE_READ_FIELDS } from "@mixto/source-kit/file-options";
import { DRIVE_FIELDS, DRIVE_ID } from "./providers/drive";
import { LINK_FIELDS, LINK_ID } from "./providers/link";
import { S3_FIELDS, S3_ID } from "./providers/s3";

export const REMOTE_FILE_CONNECTOR_ID = "remote-file";

/** Los formatos que se leen. `auto` lo decide por la extensión del nombre. */
export const FILE_FORMATS = ["auto", "text", "excel", "json", "jsonl"] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];

export const REMOTE_FILE_CONNECTION_FIELDS = [
  {
    key: "provider",
    kind: "select",
    label: { en: "Where the files are", es: "Dónde están los archivos" },
    help: {
      en: "A link that gives the file (or a folder of files), an object store with the S3 interface, or a cloud folder shared with a service account.",
      es: "Un enlace que entrega el archivo (o una carpeta de archivos), un almacén de objetos con la interfaz S3, o una carpeta en la nube compartida con una cuenta de servicio.",
    },
    required: true,
    default: LINK_ID,
    options: [
      { value: LINK_ID, label: { en: "Link", es: "Enlace" } },
      { value: S3_ID, label: { en: "Object store (S3)", es: "Almacén de objetos (S3)" } },
      {
        value: DRIVE_ID,
        label: { en: "Cloud folder (Google Drive)", es: "Carpeta en la nube (Google Drive)" },
      },
    ],
  },
  ...LINK_FIELDS,
  ...S3_FIELDS,
  ...DRIVE_FIELDS,
  {
    key: "testFile",
    kind: "text",
    label: { en: "File to test with", es: "Archivo con que probar" },
    help: {
      en: "The name of a file in the chosen place. The connection test reads its first byte to check that the credential can read. With a link to a folder it is also how each read checks the link, so keep that file in the folder. Leave it empty to skip that step.",
      es: "El nombre de un archivo del lugar elegido. La prueba de conexión lee su primer byte para comprobar que la credencial puede leer. Con un enlace a una carpeta es también cómo cada lectura comprueba el enlace: deja ese archivo en la carpeta. Déjalo vacío para saltar ese paso.",
    },
    required: false,
    maxLength: 1000,
    example: "ventas.csv",
  },
  {
    key: "allowPlainHttp",
    kind: "boolean",
    label: { en: "Allow addresses without encryption", es: "Permitir direcciones sin cifrado" },
    help: {
      en: "With http the traffic, credential and file included, travels in the clear. Use it only on a network you trust.",
      es: "Con http el tráfico, credencial y archivo incluidos, viaja sin cifrar. Úsalo solo en una red de confianza.",
    },
    required: false,
    default: false,
    advanced: true,
  },
] as const satisfies readonly ConnectorField[];

export const REMOTE_FILE_RESOURCE_FIELDS = [
  {
    key: "file",
    kind: "text",
    label: { en: "File", es: "Archivo" },
    help: {
      en: "Its name inside the folder of the connection, like ventas.csv or 2031/ventas.csv. In a cloud folder, only the name: its subfolders are not read. If the connection is a link to a single file, leave it empty.",
      es: "Su nombre dentro de la carpeta de la conexión, como ventas.csv o 2031/ventas.csv. En una carpeta en la nube, solo el nombre: sus subcarpetas no se leen. Si la conexión es un enlace a un solo archivo, déjalo vacío.",
    },
    required: false,
    maxLength: 1000,
    example: "ventas.csv",
  },
  {
    key: "format",
    kind: "select",
    label: { en: "Format", es: "Formato" },
    help: {
      en: "Automatic looks at the extension of the name: csv, tsv and txt are text separated by a character, xlsx is an Excel workbook, json is a JSON file, and jsonl and ndjson are JSON Lines (one object per line).",
      es: "En automático se mira la extensión del nombre: csv, tsv y txt son texto separado por un carácter, xlsx es un libro de Excel, json es un archivo JSON, y jsonl y ndjson son JSON Lines (un objeto por línea).",
    },
    required: false,
    default: "auto",
    options: [
      { value: "auto", label: { en: "Automatic", es: "Automático" } },
      { value: "text", label: { en: "Separated text (CSV)", es: "Texto separado (CSV)" } },
      { value: "excel", label: { en: "Excel workbook (xlsx)", es: "Libro de Excel (xlsx)" } },
      { value: "json", label: { en: "JSON", es: "JSON" } },
      { value: "jsonl", label: { en: "JSON Lines", es: "JSON Lines" } },
    ],
  },
  ...FILE_READ_FIELDS,
] as const satisfies readonly ResourceField[];

/** El dibujo del conector. La app lo muestra solo como imagen. */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4"/><path d="M13 3v5h5v3"/><path d="M15 17a3 3 0 0 1 5.7-1.3A2.5 2.5 0 0 1 20.5 21H15.5a2.5 2.5 0 0 1-.5-4z"/></svg>';

export const REMOTE_FILE_MANIFEST = {
  contract: 3,
  id: REMOTE_FILE_CONNECTOR_ID,
  version: "1.0.0",
  name: { en: "Remote file (CSV, Excel and JSON)", es: "Archivo remoto (CSV, Excel y JSON)" },
  description: {
    en: "Reads a file with rows and columns from a link, an object store or a cloud folder, and queries it with SQL. It reads only from the place you chose.",
    es: "Lee un archivo con filas y columnas desde un enlace, un almacén de objetos o una carpeta en la nube, y lo consulta con SQL. Solo lee del lugar que elegiste.",
  },
  icon: ICON,
  family: "tabular",
  settingsVersion: 4,
  config: { fields: REMOTE_FILE_CONNECTION_FIELDS },
  resource: { fields: REMOTE_FILE_RESOURCE_FIELDS },
  // Sin `catalog`: el archivo se escribe, y la pantalla de recursos de la tarea 28 sirve tal cual.
  // Entrega el archivo por lotes a medida que llega, y cancelar corta la descarga en curso.
  capabilities: ["streaming", "cancel"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
