/**
 * What the connector declares about itself. It is plain data: from here come the connection form,
 * what is encrypted, what it knows how to do and what it asks of the installation (ADR 0022).
 *
 * This template is of the `tabular` family: the source delivers the rows of a resource (a table, a
 * sheet, a file). For a source that runs queries (`sql`) or for an HTTP service (`api`) change the
 * family and what follows it; the guide (`docs/connectors/guide.md`) says what.
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";

/** The data to reach the source. `password` is secret: it is stored encrypted and not shown. */
export const PLANTILLA_CONNECTION_FIELDS = [
  {
    key: "host",
    kind: "text",
    format: "server",
    label: { en: "Server", es: "Servidor" },
    help: { en: "Name of the server to connect to.", es: "Nombre del servidor al que conectarse." },
    required: true,
    example: "datos.ejemplo.test",
  },
  {
    key: "port",
    kind: "integer",
    label: { en: "Port", es: "Puerto" },
    required: false,
    default: 7000,
    min: 1,
    max: 65535,
    advanced: true,
  },
  { key: "user", kind: "text", label: { en: "User", es: "Usuario" }, required: true },
  { key: "password", kind: "secret", label: { en: "Password", es: "Contraseña" }, required: true },
] as const satisfies readonly ConnectorField[];

/** The options of what is read from a resource. Here, one: reading only the first rows. */
export const PLANTILLA_RESOURCE_FIELDS = [
  {
    key: "firstRows",
    kind: "integer",
    label: { en: "Only the first rows", es: "Solo las primeras filas" },
    help: {
      en: "Leave it empty to read every row.",
      es: "Déjalo vacío para leer todas las filas.",
    },
    required: false,
    min: 1,
  },
] as const satisfies readonly ConnectorField[];

export const PLANTILLA_MANIFEST = {
  // The contract version it was written for. Today, 3.
  contract: 3,
  // The short, unique name of the connector: lowercase, numbers and hyphens.
  id: "plantilla",
  version: "1.0.0",
  name: { en: "Template source", es: "Fuente de plantilla" },
  description: {
    en: "A starting point for a new connector. Replace it with your source.",
    es: "Un punto de partida para un conector nuevo. Cámbialo por tu fuente.",
  },
  family: "tabular",
  // The version of what is stored of this connector. If you change the fields, raise this number
  // and write the conversion in `upgrades` (see `connector.ts`).
  settingsVersion: 1,
  config: { fields: PLANTILLA_CONNECTION_FIELDS },
  // If a person uploads the content (a file), also declare `upload`: the extensions you accept and,
  // without a default value, which of them are text and in which encodings (with the names of
  // `TEXT_ENCODINGS`). The platform checks that a text upload is one before storing it; an
  // extension you do not declare as text (a workbook) you check yourself on reading. For example,
  // for CSV in UTF-8 and workbooks:
  //   upload: {
  //     extensions: ["csv", "xlsx"],
  //     text: [{ extension: "csv", encodings: ["utf-8"] }],
  //   },
  // If you declare it, your harness delivers as an uploaded file at least one of the tables the
  // suite reads (`types` or `long`): if not, the `manifest` check fails.
  resource: { fields: PLANTILLA_RESOURCE_FIELDS },
  // What it knows how to do. Each capability you declare requires its method in the session (the
  // compiler checks it) and the suite puts it to the test.
  capabilities: ["catalog", "cancel", "streaming"],
  // What it asks of the installation. If it reaches the source over the network, declare
  // `outbound_network`. If it reads a file of the server where the installation runs,
  // `local_files`.
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
