/**
 * Lo que el conector declara de sí mismo. Es un dato llano: de aquí salen el formulario de la
 * conexión, qué se cifra, qué sabe hacer y qué pide de la instalación (ADR 0022).
 *
 * Esta plantilla es de la familia `tabular`: la fuente entrega las filas de un recurso (una tabla,
 * una hoja, un archivo). Para una fuente que ejecuta consultas (`sql`) o para un servicio HTTP
 * (`api`) cambia la familia y lo que le sigue; la guía (`docs/connectors/guide.md`) dice qué.
 */
import type { ConnectorField, ConnectorManifest } from "@mixto/connectors";

/** Los datos para llegar a la fuente. `password` es secreto: se guarda cifrado y no se muestra. */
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

/** Las opciones de lo que se lee de un recurso. Aquí, una: leer solo las primeras filas. */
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
  // La versión del contrato para la que se escribió. Hoy, 3.
  contract: 3,
  // El nombre corto y único del conector: minúsculas, números y guiones.
  id: "plantilla",
  version: "1.0.0",
  name: { en: "Template source", es: "Fuente de plantilla" },
  description: {
    en: "A starting point for a new connector. Replace it with your source.",
    es: "Un punto de partida para un conector nuevo. Cámbialo por tu fuente.",
  },
  family: "tabular",
  // La versión de lo que se guarda de este conector. Si cambias los campos, sube este número y
  // escribe la conversión en `upgrades` (ver `connector.ts`).
  settingsVersion: 1,
  config: { fields: PLANTILLA_CONNECTION_FIELDS },
  // Si el contenido lo sube una persona (un archivo), declara además `upload`: las extensiones que
  // aceptas y, sin valor por defecto, cuáles de ellas son texto y en qué codificaciones (con los
  // nombres de `TEXT_ENCODINGS`). La plataforma revisa que una subida de texto lo sea antes de
  // guardarla; una extensión que no declaras texto (un libro de cálculo) la revisas tú al leer.
  // Por ejemplo, para CSV en UTF-8 y libros de cálculo:
  //   upload: {
  //     extensions: ["csv", "xlsx"],
  //     text: [{ extension: "csv", encodings: ["utf-8"] }],
  //   },
  // Si la declaras, tu arnés entrega como archivo subido al menos una de las tablas que la suite
  // lee (`types` o `long`): si no, la comprobación `manifest` falla.
  resource: { fields: PLANTILLA_RESOURCE_FIELDS },
  // Lo que sabe hacer. Cada capacidad que declares exige su método en la sesión (el compilador
  // lo comprueba) y la suite la pone a prueba.
  capabilities: ["catalog", "cancel", "streaming"],
  // Lo que pide de la instalación. Si llega a la fuente por la red, declara `outbound_network`.
  // Si lee un archivo del servidor donde corre la instalación, `local_files`.
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;
