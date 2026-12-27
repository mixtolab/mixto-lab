/**
 * Corre la suite de conformidad sobre un conector y devuelve el informe. No depende de ningún
 * marco de pruebas: la usan el comando (`command.ts`), las pruebas del repo y, más adelante,
 * cualquier conector de un tercero.
 *
 * Cada comprobación corre por su cuenta, con un tiempo máximo, y cierra lo que haya abierto.
 * Que una falle no detiene a las demás: el informe dice cada punto que falló.
 */
import { checkConnector } from "../connector";
import { secretKeysOf } from "../fields";
import { CHECK_IDS, type CheckId, CONFORMANCE_CHECKS, oneLine } from "./checks";
import { conformanceFixture } from "./fixture";
import type { ConformanceHarness, ConformanceSource } from "./harness";
import {
  CheckFailure,
  CheckScope,
  CheckSkipped,
  describeError,
  newRunRecord,
  withDeadline,
} from "./scope";

export type CheckStatus = "passed" | "failed" | "skipped";

export interface ConformanceCheckResult {
  readonly id: CheckId;
  readonly title: string;
  readonly status: CheckStatus;
  /** Qué falló, o por qué se saltó. */
  readonly detail?: string;
  readonly durationMs: number;
}

export interface ConformanceReport {
  /** El conector probado, si su manifiesto se pudo leer. */
  readonly connector: { readonly id: string; readonly version: string } | null;
  /** Ninguna comprobación falló. */
  readonly ok: boolean;
  readonly checks: readonly ConformanceCheckResult[];
}

export interface ConformanceOptions {
  /** Correr solo estas comprobaciones. Las demás quedan saltadas. */
  readonly only?: readonly CheckId[];
}

/** Las comprobaciones que fallaron, por su nombre. */
export function failedChecks(report: ConformanceReport): CheckId[] {
  return report.checks.filter((check) => check.status === "failed").map((check) => check.id);
}

/** Lo mínimo de un secreto cortado que todavía se reconoce como suyo. */
const MIN_SECRET_PIECE = 4;

/**
 * Quita del informe los secretos de prueba: el informe se imprime y queda en la integración.
 * También el comienzo de un secreto que quedó a medias porque el texto se cortó justo ahí, y el
 * secreto escrito como en una dirección.
 */
function secretHider(source: ConformanceSource | undefined, harness: ConformanceHarness) {
  const values: string[] = [];
  if (source) {
    let keys: string[] = [];
    try {
      keys = secretKeysOf(harness.connector.manifest.config.fields);
    } catch {
      keys = [];
    }
    const configs = [
      source.config,
      source.wrongCredential,
      source.unreachable,
      source.noReadPermission,
      source.writer,
      source.partialWriter,
    ];
    for (const config of configs) {
      for (const key of keys) {
        const value = config?.[key];
        if (typeof value !== "string" || value === "") continue;
        values.push(value);
        const encoded = encodeURIComponent(value);
        if (encoded !== value) values.push(encoded);
      }
    }
  }
  // Los más largos primero: uno puede contener a otro.
  values.sort((a, b) => b.length - a.length);
  return (text: string) => {
    let out = text;
    for (const secret of values) out = out.replaceAll(secret, "[secret]");
    // Un texto cortado termina en "…": lo que quede de un secreto justo antes también se quita.
    for (const secret of values) {
      for (let length = secret.length - 1; length >= MIN_SECRET_PIECE; length -= 1) {
        out = out.replaceAll(`${secret.slice(0, length)}…`, "[secret]…");
      }
    }
    return out;
  };
}

export async function runConformance(
  harness: ConformanceHarness,
  options: ConformanceOptions = {},
): Promise<ConformanceReport> {
  const results: ConformanceCheckResult[] = [];
  const titles = new Map(CONFORMANCE_CHECKS.map((check) => [check.id, check.title]));
  const skipAll = (from: number, reason: string) => {
    for (const check of CONFORMANCE_CHECKS.slice(from)) {
      results.push({
        id: check.id,
        title: check.title,
        status: "skipped",
        detail: reason,
        durationMs: 0,
      });
    }
  };

  let connector: ReturnType<typeof checkConnector>;
  try {
    connector = checkConnector(harness.connector);
  } catch (error) {
    results.push({
      id: "manifest",
      title: titles.get("manifest") ?? "",
      status: "failed",
      detail: oneLine(`the connector does not pass checkConnector: ${describeError(error)}`),
      durationMs: 0,
    });
    skipAll(1, "the connector is not valid");
    return { connector: null, ok: false, checks: results };
  }
  const identity = { id: connector.manifest.id, version: connector.manifest.version };

  const fixture = conformanceFixture(harness.unsupportedTypes, {
    formulas:
      connector.manifest.family === "sql" && connector.manifest.dialect.formulas !== undefined,
    instantRange: harness.instantRange,
  });
  let source: ConformanceSource;
  try {
    source = await harness.start(fixture);
  } catch (error) {
    const hide = secretHider(undefined, harness);
    results.push({
      id: "manifest",
      title: titles.get("manifest") ?? "",
      status: "failed",
      detail: hide(oneLine(`the test source did not start: ${describeError(error)}`)),
      durationMs: 0,
    });
    skipAll(1, "the test source did not start");
    return { connector: identity, ok: false, checks: results };
  }

  const hide = secretHider(source, harness);
  const record = newRunRecord();
  const timeoutMs = harness.checkTimeoutMs ?? 60_000;
  try {
    for (const check of CONFORMANCE_CHECKS) {
      const started = Date.now();
      const done = (status: CheckStatus, detail?: string): void => {
        results.push({
          id: check.id,
          title: check.title,
          status,
          ...(detail === undefined ? {} : { detail: hide(oneLine(detail)) }),
          durationMs: Date.now() - started,
        });
      };
      if (options.only && !options.only.includes(check.id)) {
        done("skipped", "not asked for");
        continue;
      }
      const scope = new CheckScope({ connector, harness, source, fixture, record });
      try {
        await withDeadline(check.run(scope), timeoutMs, `the "${check.id}" check`);
        done("passed");
      } catch (error) {
        if (error instanceof CheckSkipped) done("skipped", error.message);
        else if (error instanceof CheckFailure) done("failed", error.message);
        else done("failed", `the connector failed unexpectedly: ${describeError(error)}`);
      } finally {
        await scope.closeAll();
      }
    }
  } finally {
    // Lo que ya se comprobó vale aunque la fuente de prueba no se apague: el informe no se pierde.
    const stopped = Promise.resolve().then(() => source.stop());
    await withDeadline(stopped, timeoutMs, "stopping the test source").catch(() => undefined);
  }
  const ok = results.every((result) => result.status !== "failed");
  return { connector: identity, ok, checks: results };
}

/** Las comprobaciones que existen, para validar lo que pide el comando. */
export function isCheckId(value: string): value is CheckId {
  return (CHECK_IDS as readonly string[]).includes(value);
}

/** El informe como texto, una comprobación por línea. */
export function formatReport(report: ConformanceReport): string {
  const name = report.connector
    ? `${report.connector.id} ${report.connector.version}`
    : "a connector";
  const width = Math.max(...report.checks.map((check) => check.id.length));
  const marks: Record<CheckStatus, string> = { passed: "PASS", failed: "FAIL", skipped: "SKIP" };
  const lines = [`Connector conformance: ${name}`, ""];
  for (const check of report.checks) {
    lines.push(`  ${marks[check.status]}  ${check.id.padEnd(width)}  ${check.title}`);
    if (check.detail !== undefined && check.status !== "passed") {
      lines.push(`        ${" ".repeat(width)}  ${check.detail}`);
    }
  }
  const count = (status: CheckStatus) => report.checks.filter((c) => c.status === status).length;
  lines.push(
    "",
    `${report.ok ? "Passed" : "Failed"}: ${count("passed")} passed, ${count("failed")} failed, ${count("skipped")} skipped.`,
  );
  return lines.join("\n");
}
