/**
 * Startup of each test file with the connection gate (ADR 0086). It goes in the Vitest configuration's
 * `setupFiles` (`connectionGate`, in `test-gate-config.ts`).
 *
 * Before the file starts, it takes its reservation (`acquireLease`) and waits for it without a test
 * deadline: neither `testTimeout` nor `hookTimeout` is running yet. On finishing, it releases it when
 * the server no longer has the connections the file opened.
 *
 * Changed by environment variable: `MIXTO_TEST_CONNECTION_CAP` (the cap), `MIXTO_TEST_GATE_WAIT_MS`
 * (how long a file waits before giving up) and `MIXTO_TEST_GATE_STALL_MS` (how long whoever holds
 * admission can be silent before the database takes it away, ADR 0098) and `MIXTO_TEST_GATE_NOTICE_MS`
 * (how often whoever waits notifies, ADR 0102).
 *
 * While it waits, the file reports through the error output who holds the slots and who admission: one
 * as soon as it starts waiting and the next ones spaced further apart.
 *
 * With `MIXTO_TEST_GATE_REPORT=<file>`, on finishing it leaves one JSON line per file with its
 * connection peak: it is where "who sets the peak" comes from and what each reservation is declared
 * with.
 */
import { appendFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { afterAll, expect } from "vitest";
import { DEFAULT_CONNECTION_CAP, type GateOptions } from "./test-gate";
import { GATE_SETTINGS_ENV } from "./test-gate-config";
import {
  ConnectionBudget,
  installConnectionCounter,
  setActiveBudget,
  unreservedConnections,
} from "./test-gate-count";
import { acquireLeaseWithNotices } from "./test-gate-notice";

/** What a file may have open if its package does not say otherwise. */
const FALLBACK_CONNECTIONS = 8;

interface Settings {
  default: number;
  files: Record<string, number>;
}

function readSettings(): Settings {
  const raw = process.env[GATE_SETTINGS_ENV];
  if (!raw) return { default: FALLBACK_CONNECTIONS, files: {} };
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null)
    return { default: FALLBACK_CONNECTIONS, files: {} };
  const record = parsed as { default?: unknown; files?: unknown };
  const files: Record<string, number> = {};
  if (typeof record.files === "object" && record.files !== null) {
    for (const [name, value] of Object.entries(record.files)) {
      if (typeof value === "number") files[name] = value;
    }
  }
  return {
    default: typeof record.default === "number" ? record.default : FALLBACK_CONNECTIONS,
    files,
  };
}

function envNumber(name: string): number | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} debe ser un entero desde 1 (vale "${value}")`);
  }
  return parsed;
}

const adminUrl = process.env.TEST_DATABASE_URL;
if (adminUrl) {
  const testPath = expect.getState().testPath ?? "";
  const file = relative(process.cwd(), testPath).split(sep).join("/");
  const settings = readSettings();
  const limit = settings.files[file] ?? settings.default;
  const cap = envNumber("MIXTO_TEST_CONNECTION_CAP") ?? DEFAULT_CONNECTION_CAP;
  const waitMs = envNumber("MIXTO_TEST_GATE_WAIT_MS");
  const stallMs = envNumber("MIXTO_TEST_GATE_STALL_MS");
  const noticeMs = envNumber("MIXTO_TEST_GATE_NOTICE_MS");

  installConnectionCounter();
  const asked = Date.now();
  const gate: GateOptions = {
    adminUrl,
    cap,
    label: file,
    ...(waitMs === undefined ? {} : { waitMs }),
    ...(stallMs === undefined ? {} : { stallMs }),
  };
  const lease = await acquireLeaseWithNotices(limit + 1, gate, {
    write: (line) => console.error(line),
    ...(noticeMs === undefined ? {} : { firstGapMs: noticeMs }),
  });
  const waitedMs = Date.now() - asked;
  const budget = new ConnectionBudget(file, limit);
  setActiveBudget(budget);
  lease.onLost((error) => {
    // The slots are no longer this file's: let it open no more, with the reason in view.
    setActiveBudget(null, `la reserva de ${file} se perdió (${error.message})`);
    console.error(`[mixto test] ${file}: la reserva de conexiones se perdió: ${error.message}`);
  });

  afterAll(async () => {
    const report = process.env.MIXTO_TEST_GATE_REPORT;
    if (report) {
      appendFileSync(
        report,
        `${JSON.stringify({ package: process.cwd().split(sep).slice(-2).join("/"), file, limit, peak: budget.peak, waitedMs })}\n`,
      );
    }
    try {
      await lease.release(budget.backendPids());
    } finally {
      setActiveBudget(null, `la reserva de ${file} ya se soltó`);
    }
    // Whoever asked for too many may have swallowed the error (an empty `catch`, a pool that turns
    // it into another): the file fails here with the reason and its name, not with a "timed out" or
    // an "unavailable" from another layer.
    const problems = [...budget.violations, ...unreservedConnections()];
    if (problems.length > 0) throw new Error(problems.join("\n"));
  });
}
