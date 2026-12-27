// Programador mínimo de Mixto Lab. Llama a `POST /api/internal/tick` con el secreto de la
// instalación cada tantos segundos; cada llamada corre las tareas vencidas (ADR 0012).
//
// Sirve en cualquier lado donde corra Node 24, sin dependencias:
// - En modo servidor, como un contenedor más del compose (deploy/server/compose.yaml).
// - En modo serverless, en cualquier máquina o servicio que pueda dejar un proceso corriendo,
//   o con `--once` desde el cron de un sistema (una llamada y termina).
//
// Va con `llamado-directo.mjs` a su lado: quien lo copie fuera del repo copia los dos.
//
// Variables:
//   TICK_URL               dirección completa del punto de entrada
//   TICK_SECRET            el mismo secreto que tiene la app
//   TICK_INTERVAL_SECONDS  cada cuánto llama (por defecto 20, mínimo 5, máximo 60)
//   TICK_TIMEOUT_SECONDS   cuánto espera una respuesta (por defecto 330: una tarea puede durar
//                          hasta cinco minutos y la llamada responde cuando terminan)
//
// Las llamadas pueden quedar superpuestas si una tarda: la app reparte las tareas con un
// bloqueo de fila, así que dos llamadas a la vez no duplican nada. Se limita a cuatro en
// curso para no apilar llamadas contra una app que no responde.
//
// El registro va en JSON, una línea por evento, en inglés como el de la app. Nunca escribe el
// secreto.

import { llamadoDirecto } from "./llamado-directo.mjs";

const DEFAULT_INTERVAL_SECONDS = 20;
const DEFAULT_TIMEOUT_SECONDS = 330;
const MAX_IN_FLIGHT = 4;

/**
 * Lee y valida la configuración. Devuelve `{ ok: true, config }` o `{ ok: false, problems }`,
 * con cada problema nombrando su variable.
 */
export function readSchedulerConfig(env) {
  const problems = [];
  const text = (name) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const seconds = (name, fallback, min, max) => {
    const raw = text(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push({ variable: name, problem: `must be a whole number from ${min} to ${max}` });
      return fallback;
    }
    return value;
  };

  const url = text("TICK_URL");
  if (url === undefined) {
    problems.push({ variable: "TICK_URL", problem: "is missing" });
  } else {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      parsed = undefined;
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
      problems.push({ variable: "TICK_URL", problem: "must be an http:// or https:// URL" });
    }
  }
  const secret = text("TICK_SECRET");
  if (secret === undefined) problems.push({ variable: "TICK_SECRET", problem: "is missing" });
  else if (secret.length < 32)
    problems.push({ variable: "TICK_SECRET", problem: "must be at least 32 characters" });

  const intervalSeconds = seconds("TICK_INTERVAL_SECONDS", DEFAULT_INTERVAL_SECONDS, 5, 60);
  const timeoutSeconds = seconds("TICK_TIMEOUT_SECONDS", DEFAULT_TIMEOUT_SECONDS, 5, 3600);

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, config: { url, secret, intervalSeconds, timeoutSeconds } };
}

/** Escribe una línea de registro en JSON. */
export function logLine(level, msg, fields = {}, write = (line) => process.stdout.write(line)) {
  write(`${JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields })}\n`);
}

/**
 * Hace una llamada. Devuelve `{ ok, status, result }` o `{ ok: false, error }`; nunca lanza.
 * `result` es lo que respondió la app (corridas tomadas, exitosas y fallidas).
 */
export async function callTick(config, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers: { authorization: `Bearer ${config.secret}`, "content-length": "0" },
      // Una redirección no se sigue: el secreto no viaja a otra dirección que la configurada,
      // y la llamada queda como falla con su código para que se corrija TICK_URL.
      redirect: "manual",
      signal: AbortSignal.timeout(config.timeoutSeconds * 1000),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      result = undefined;
    }
    return { ok: response.ok, status: response.status, result };
  } catch (error) {
    const reason =
      error instanceof Error ? (error.cause?.code ?? error.name ?? "Error") : String(error);
    return { ok: false, error: String(reason) };
  }
}

function report(outcome, log) {
  if (outcome.ok) {
    log("info", "scheduler.tick", { status: outcome.status, ...(outcome.result ?? {}) });
  } else if (outcome.status !== undefined) {
    log("error", "scheduler.tick_failed", { status: outcome.status });
  } else {
    log("error", "scheduler.tick_failed", { error: outcome.error });
  }
}

/**
 * Llama cada `intervalSeconds` hasta que `signal` se active. Las llamadas se cuentan desde el
 * inicio de la anterior, no desde que respondió.
 */
export async function runScheduler(config, { fetchImpl = fetch, signal, log = logLine } = {}) {
  let inFlight = 0;
  const pending = new Set();
  log("info", "scheduler.start", {
    intervalSeconds: config.intervalSeconds,
    timeoutSeconds: config.timeoutSeconds,
  });
  while (!signal?.aborted) {
    if (inFlight < MAX_IN_FLIGHT) {
      inFlight += 1;
      const call = callTick(config, fetchImpl)
        .then((outcome) => report(outcome, log))
        .finally(() => {
          inFlight -= 1;
          pending.delete(call);
        });
      pending.add(call);
    } else {
      log("warn", "scheduler.skipped", { reason: "too many calls in flight" });
    }
    // El oyente de "abort" se quita al terminar cada espera: si no, queda uno por vuelta.
    await new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, config.intervalSeconds * 1000);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  await Promise.allSettled([...pending]);
  log("info", "scheduler.stop");
}

async function main() {
  const read = readSchedulerConfig(process.env);
  if (!read.ok) {
    logLine("error", "scheduler.config_invalid", { problems: read.problems });
    process.exitCode = 1;
    return;
  }
  if (process.argv.includes("--once")) {
    const outcome = await callTick(read.config);
    report(outcome, logLine);
    process.exitCode = outcome.ok ? 0 : 1;
    return;
  }
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => controller.abort());
  await runScheduler(read.config, { signal: controller.signal });
}

if (llamadoDirecto(import.meta.url)) {
  await main();
}
