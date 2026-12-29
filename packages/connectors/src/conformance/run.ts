/**
 * Runs the conformance suite on a connector and returns the report. It does not depend on any test
 * framework: the command (`command.ts`), the repo's tests and, later, any third party's connector
 * use it.
 *
 * Each check runs on its own, with a maximum time, and closes what it has opened. One failing does
 * not stop the others: the report says each point that failed.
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
  /** What failed, or why it was skipped. */
  readonly detail?: string;
  readonly durationMs: number;
}

export interface ConformanceReport {
  /** The connector tested, if its manifest could be read. */
  readonly connector: { readonly id: string; readonly version: string } | null;
  /** No check failed. */
  readonly ok: boolean;
  readonly checks: readonly ConformanceCheckResult[];
}

export interface ConformanceOptions {
  /** Run only these checks. The others are left skipped. */
  readonly only?: readonly CheckId[];
}

/** The checks that failed, by their name. */
export function failedChecks(report: ConformanceReport): CheckId[] {
  return report.checks.filter((check) => check.status === "failed").map((check) => check.id);
}

/** The minimum of a cut secret that is still recognized as its own. */
const MIN_SECRET_PIECE = 4;

/**
 * Removes the test secrets from the report: the report is printed and stays in the integration.
 * Also the start of a secret left half because the text was cut right there, and the secret written
 * as in an address.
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
  // The longest first: one can contain another.
  values.sort((a, b) => b.length - a.length);
  return (text: string) => {
    let out = text;
    for (const secret of values) out = out.replaceAll(secret, "[secret]");
    // A cut text ends in "…": what is left of a secret just before is removed too.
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
    // What was already checked holds even if the test source does not shut down: the report is not
    // lost.
    const stopped = Promise.resolve().then(() => source.stop());
    await withDeadline(stopped, timeoutMs, "stopping the test source").catch(() => undefined);
  }
  const ok = results.every((result) => result.status !== "failed");
  return { connector: identity, ok, checks: results };
}

/** The checks that exist, to validate what the command asks. */
export function isCheckId(value: string): value is CheckId {
  return (CHECK_IDS as readonly string[]).includes(value);
}

/** The report as text, one check per line. */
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
