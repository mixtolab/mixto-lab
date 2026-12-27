/**
 * Qué comprobaciones de la suite de conformidad no pueden saltarse, según lo que el manifiesto
 * declara. `conformance.test.ts` lo usa para que una prueba que pasa porque casi todo se saltó no
 * cuente como pasada. La lista sale del manifiesto y no se edita al cambiar de familia.
 */
import type { Capability, ConnectorManifest } from "@mixto/connectors";
import type { ConformanceReport } from "@mixto/connectors/conformance";

/** Las comprobaciones que el manifiesto hace obligatorias. */
export function requiredChecks(manifest: ConnectorManifest): string[] {
  const declares = (capability: Capability) => manifest.capabilities.includes(capability);
  const hasSecret = manifest.config.fields.some((field) => field.kind === "secret");
  const asksQueries = manifest.family === "sql";
  return [
    "manifest",
    "settings_versions",
    "connection_test",
    "no_read_permission",
    "session_methods",
    "types",
    "batches",
    "row_limit",
    // Todo conector recibe límites (y un catálogo, su tope): el contrato rechaza los que no son
    // un número finito y mayor que 0 antes de llamarlo (ADR 0106).
    "limits",
    "requirements",
    // Toda fuente puede recibir un pedido de algo que no existe: una consulta sobre una tabla que
    // falta o, en una que lee recursos, un recurso que falta (sin catálogo, la lectura que tiene
    // que fallar la entrega el arnés: `missingRead`).
    "error_classes",
    "error_messages",
    ...(declares("catalog") ? ["catalog"] : []),
    // Con secretos hay una credencial equivocada que probar y un secreto que buscar.
    ...(hasSecret ? ["wrong_credential", "secrets"] : []),
    // Con red hay un servidor al que no se llega.
    ...(manifest.requirements.includes("outbound_network") ? ["unreachable"] : []),
    // Una fuente sql recibe valores y consultas escritas con su dialecto; una que lee recursos,
    // opciones de lectura.
    ...(asksQueries
      ? [
          "parameters",
          "parameter_types",
          "malicious_values",
          "string_escape",
          "identifier_names",
          "single_statement",
        ]
      : ["read_options"]),
    // Quien dice cómo se calcula una fórmula en su fuente prueba que da lo mismo que el servidor.
    ...(manifest.family === "sql" && manifest.dialect.formulas !== undefined ? ["formulas"] : []),
    ...(declares("cancel") ? ["abort"] : []),
    ...(declares("estimate") ? ["estimate"] : []),
    ...(declares("async_jobs") ? ["async_jobs"] : []),
    ...(declares("read_only_session") ? ["read_only_session"] : []),
  ];
}

/**
 * Las comprobaciones que se pueden saltar con una razón verdadera, y cuál es esa razón (tal como
 * la escribe la suite). Cualquier otra saltada, o con otra razón, no se acepta.
 */
const EXCUSES: Readonly<Record<string, RegExp>> = {
  // La fuente no tiene permisos: no hay una cuenta que entre y no pueda leer.
  no_read_permission: /no account without read permission/,
  // La fuente no admite nombres con comillas (`hostileNamesUnsupported` en el arnés).
  identifier_names: /does not admit these names/,
  // El dialecto declara que dos sentencias se separan sin punto y coma (`statementSeparator:
  // "optional"`): no hay nada que preguntarle a la fuente.
  single_statement: /statements need no semicolon/,
};

/** Las comprobaciones obligatorias que no pasaron y tampoco se saltaron por una razón aceptada. */
export function missingChecks(manifest: ConnectorManifest, report: ConformanceReport): string[] {
  const passed = new Set(report.checks.filter((c) => c.status === "passed").map((c) => c.id));
  const excused = new Set(
    report.checks
      .filter((c) => c.status === "skipped" && EXCUSES[c.id]?.test(c.detail ?? ""))
      .map((c) => c.id),
  );
  return requiredChecks(manifest).filter(
    (id) => !passed.has(id as never) && !excused.has(id as never),
  );
}
