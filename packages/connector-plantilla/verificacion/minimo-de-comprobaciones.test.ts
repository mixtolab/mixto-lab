/**
 * The minimum of checks `conformance.test.ts` demands (`src/testing/required-checks.ts`). This
 * folder (`verificacion/`) is not copied into a new connector: here the template is tested.
 *
 * What matters of a minimum is that it bites: a check the manifest demands and that was skipped
 * without an accepted reason has to show up as missing.
 */
import { type ConnectorManifest, POSTGRES_FORMULAS } from "@mixto/connectors";
import type { ConformanceReport } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { PLANTILLA_MANIFEST } from "../src/manifest";
import { missingChecks, requiredChecks } from "../src/testing/required-checks";

type Status = "passed" | "failed" | "skipped";

/** A report with the given checks; those not named, passed. */
function reportOf(
  manifest: ConnectorManifest,
  over: Readonly<Record<string, { status: Status; detail?: string }>>,
): ConformanceReport {
  const ids = [...new Set([...requiredChecks(manifest), ...Object.keys(over)])];
  return {
    connector: { id: manifest.id, version: manifest.version },
    ok: true,
    checks: ids.map((id) => ({
      id: id as never,
      title: id,
      durationMs: 1,
      ...(over[id] ?? { status: "passed" as const }),
    })),
  };
}

const SQL_SIN_CREDENCIAL: ConnectorManifest = {
  ...PLANTILLA_MANIFEST,
  family: "sql",
  config: {
    fields: [{ key: "path", kind: "text", label: { en: "File", es: "Archivo" }, required: true }],
  },
  dialect: {
    name: "mi-sql",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    rowLimit: "limit",
  },
  capabilities: ["catalog", "streaming"],
  // It reads a file on the server: it does not go out to the network.
  requirements: ["local_files"],
};

describe("el mínimo de comprobaciones sale del manifiesto", () => {
  it("la plantilla exige las 18 que hoy pasa", () => {
    expect(requiredChecks(PLANTILLA_MANIFEST).sort()).toEqual(
      [
        "manifest",
        "settings_versions",
        "connection_test",
        "no_read_permission",
        "session_methods",
        "types",
        "batches",
        "row_limit",
        "limits",
        "requirements",
        "catalog",
        "wrong_credential",
        "secrets",
        "unreachable",
        "error_classes",
        "error_messages",
        "read_options",
        "abort",
      ].sort(),
    );
  });

  it("una fuente sql sin credencial ni red exige las de consultas y no las de credencial", () => {
    const required = requiredChecks(SQL_SIN_CREDENCIAL);
    for (const id of [
      "parameters",
      "parameter_types",
      "malicious_values",
      "string_escape",
      "identifier_names",
      "single_statement",
      "error_classes",
    ]) {
      expect(required).toContain(id);
    }
    // It does not read resources: it has no read options to validate.
    for (const id of ["wrong_credential", "secrets", "unreachable", "abort", "read_options"]) {
      expect(required).not.toContain(id);
    }
  });

  it("las fórmulas se exigen a quien las declara", () => {
    if (SQL_SIN_CREDENCIAL.family !== "sql") throw new Error("se esperaba uno sql");
    const { dialect } = SQL_SIN_CREDENCIAL;
    const declared: ConnectorManifest = {
      ...SQL_SIN_CREDENCIAL,
      dialect: { ...dialect, formulas: POSTGRES_FORMULAS },
    };
    expect(requiredChecks(SQL_SIN_CREDENCIAL)).not.toContain("formulas");
    expect(requiredChecks(declared)).toContain("formulas");
  });

  it("los errores se exigen siempre, también a un conector sin catálogo", () => {
    const sinCatalogo: ConnectorManifest = {
      ...PLANTILLA_MANIFEST,
      capabilities: ["cancel", "streaming"],
    };
    const required = requiredChecks(sinCatalogo);
    expect(required).toContain("error_classes");
    expect(required).toContain("error_messages");
    expect(required).not.toContain("catalog");
    // If the harness does not deliver the read that has to fail, the suite fails and here it is
    // missing.
    const sinLectura = reportOf(sinCatalogo, { error_classes: { status: "failed" } });
    expect(missingChecks(sinCatalogo, sinLectura)).toEqual(["error_classes"]);
  });

  it("una comprobación obligatoria saltada sin razón aceptada aparece como faltante", () => {
    const skipped = reportOf(SQL_SIN_CREDENCIAL, {
      parameters: { status: "skipped", detail: "the test source gives no such thing" },
    });
    expect(missingChecks(SQL_SIN_CREDENCIAL, skipped)).toEqual(["parameters"]);
    const sinHacer = reportOf(PLANTILLA_MANIFEST, { catalog: { status: "failed" } });
    expect(missingChecks(PLANTILLA_MANIFEST, sinHacer)).toEqual(["catalog"]);
  });

  it("sin permisos, o sin nombres raros, se puede saltar con su razón y solo con ella", () => {
    const sinPermisos = reportOf(SQL_SIN_CREDENCIAL, {
      no_read_permission: {
        status: "skipped",
        detail: "the test source has no account without read permission",
      },
      identifier_names: {
        status: "skipped",
        detail: "the source does not admit these names: no hay nombres con comillas",
      },
    });
    expect(missingChecks(SQL_SIN_CREDENCIAL, sinPermisos)).toEqual([]);
    const otraRazon = reportOf(SQL_SIN_CREDENCIAL, {
      identifier_names: { status: "skipped", detail: "se me olvidó" },
      no_read_permission: { status: "skipped", detail: "tampoco sé" },
    });
    expect(missingChecks(SQL_SIN_CREDENCIAL, otraRazon).sort()).toEqual([
      "identifier_names",
      "no_read_permission",
    ]);
  });

  it("una fuente que separa sentencias sin punto y coma salta esa comprobación con su razón", () => {
    const declarado = reportOf(SQL_SIN_CREDENCIAL, {
      single_statement: {
        status: "skipped",
        detail: "the dialect says statements need no semicolon: there is nothing to ask the source",
      },
    });
    expect(missingChecks(SQL_SIN_CREDENCIAL, declarado)).toEqual([]);
    const sinRazon = reportOf(SQL_SIN_CREDENCIAL, {
      single_statement: { status: "skipped", detail: "no la corrí" },
      string_escape: { status: "skipped", detail: "tampoco" },
      parameter_types: { status: "skipped", detail: "ni esta" },
    });
    expect(missingChecks(SQL_SIN_CREDENCIAL, sinRazon).sort()).toEqual([
      "parameter_types",
      "single_statement",
      "string_escape",
    ]);
  });
});
