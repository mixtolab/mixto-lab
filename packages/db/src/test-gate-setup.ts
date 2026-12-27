/**
 * Arranque de cada archivo de pruebas con la compuerta de conexiones (ADR 0086). Va en `setupFiles`
 * de la configuración de Vitest (`connectionGate`, en `test-gate-config.ts`).
 *
 * Antes de que el archivo empiece, toma su reserva (`acquireLease`) y la espera sin plazo de
 * prueba: ni `testTimeout` ni `hookTimeout` corren todavía. Al terminar, la suelta cuando el
 * servidor ya no tiene las conexiones que abrió el archivo.
 *
 * Se cambian por variable de entorno: `MIXTO_TEST_CONNECTION_CAP` (el tope), `MIXTO_TEST_GATE_WAIT_MS`
 * (cuánto espera un archivo antes de rendirse) y `MIXTO_TEST_GATE_STALL_MS` (cuánto puede estar
 * callado quien tiene la admisión antes de que la base se la quite, ADR 0098) y
 * `MIXTO_TEST_GATE_NOTICE_MS` (cada cuánto avisa quien espera, ADR 0102).
 *
 * Mientras espera, el archivo avisa por la salida de errores quién tiene los lugares y quién la
 * admisión: uno apenas empieza a esperar y los siguientes cada vez más espaciados.
 *
 * Con `MIXTO_TEST_GATE_REPORT=<archivo>`, deja al terminar una línea JSON por archivo con su pico
 * de conexiones: es de donde sale "quién pone el pico" y con qué se declara cada reserva.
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

/** Lo que un archivo puede tener abierto si su paquete no dice otra cosa. */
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
    // Los lugares ya no son de este archivo: que no abra más, con el motivo a la vista.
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
    // Quien pidió de más pudo tragarse el error (un `catch` vacío, un pool que lo convierte en
    // otro): el archivo falla aquí con el motivo y su nombre, no con un "timed out" o un "no
    // disponible" de otra capa.
    const problems = [...budget.violations, ...unreservedConnections()];
    if (problems.length > 0) throw new Error(problems.join("\n"));
  });
}
