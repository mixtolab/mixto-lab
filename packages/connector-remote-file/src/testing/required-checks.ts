/**
 * Which checks of the conformance suite cannot be skipped, according to what the manifest declares.
 * `conformance.test.ts` uses it so that a test that passes because almost everything was skipped
 * does not count as passed. The list comes from the manifest and is not edited on changing family.
 */
import type { Capability, ConnectorManifest } from "@mixto/connectors";
import type { ConformanceReport } from "@mixto/connectors/conformance";

/** The checks the manifest makes mandatory. */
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
    // Every connector receives limits (and a catalog, its cap): the contract rejects those that are
    // not a finite number greater than 0 before calling it (ADR 0106).
    "limits",
    "requirements",
    // Every source can receive a request for something that does not exist: a query on a missing
    // table or, in one that reads resources, a missing resource (without a catalog, the harness
    // delivers the read that has to fail: `missingRead`).
    "error_classes",
    "error_messages",
    ...(declares("catalog") ? ["catalog"] : []),
    // With secrets there is a wrong credential to try and a secret to look for.
    ...(hasSecret ? ["wrong_credential", "secrets"] : []),
    // With network there is a server one cannot reach.
    ...(manifest.requirements.includes("outbound_network") ? ["unreachable"] : []),
    // A sql source receives values and queries written in its dialect; one that reads resources,
    // read options.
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
    // Whoever says how a formula is calculated in its source proves that it gives the same as the
    // server.
    ...(manifest.family === "sql" && manifest.dialect.formulas !== undefined ? ["formulas"] : []),
    ...(declares("cancel") ? ["abort"] : []),
    ...(declares("estimate") ? ["estimate"] : []),
    ...(declares("async_jobs") ? ["async_jobs"] : []),
    ...(declares("read_only_session") ? ["read_only_session"] : []),
  ];
}

/**
 * The checks that can be skipped with a true reason, and what that reason is (as the suite writes
 * it). Any other skipped, or with another reason, is not accepted.
 */
const EXCUSES: Readonly<Record<string, RegExp>> = {
  // The source has no permissions: there is no account that signs in and cannot read.
  no_read_permission: /no account without read permission/,
  // The source does not admit names with quotes (`hostileNamesUnsupported` in the harness).
  identifier_names: /does not admit these names/,
  // The dialect declares that two statements are separated without a semicolon
  // (`statementSeparator: "optional"`): there is nothing to ask the source.
  single_statement: /statements need no semicolon/,
};

/** The mandatory checks that did not pass and were not skipped for an accepted reason either. */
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
