// Minimal scheduler of Mixto Lab. It calls `POST /api/internal/tick` with the installation's
// secret every so many seconds; each call runs the due tasks (ADR 0012).
//
// It works anywhere Node 24 runs, without dependencies:
// - In server mode, as one more container of the compose file (deploy/server/compose.yaml).
// - In serverless mode, on any machine or service that can keep a process running,
//   or with `--once` from a system's cron (one call and it ends).
//
// It goes with `direct-call.mjs` beside it: whoever copies it outside the repo copies both.
//
// Variables:
//   TICK_URL               full address of the entry point
//   TICK_SECRET            the same secret the app has
//   TICK_INTERVAL_SECONDS  how often it calls (default 20, minimum 5, maximum 60)
//   TICK_TIMEOUT_SECONDS   how long it waits for an answer (default 330: a task can last
//                          up to five minutes and the call answers when they finish)
//
// Calls can overlap if one is slow: the app hands out the tasks with a row
// lock, so two calls at once duplicate nothing. It is limited to four in
// flight so as not to pile up calls against an app that does not answer.
//
// The log is JSON, one line per event, in English like the app's. It never writes the
// secret.

import { calledDirectly } from "./direct-call.mjs";

const DEFAULT_INTERVAL_SECONDS = 20;
const DEFAULT_TIMEOUT_SECONDS = 330;
const MAX_IN_FLIGHT = 4;

/**
 * Reads and validates the configuration. Returns `{ ok: true, config }` or `{ ok: false, problems }`,
 * with each problem naming its variable.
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

/** Writes a log line in JSON. */
export function logLine(level, msg, fields = {}, write = (line) => process.stdout.write(line)) {
  write(`${JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields })}\n`);
}

/**
 * Makes one call. Returns `{ ok, status, result }` or `{ ok: false, error }`; it never throws.
 * `result` is what the app answered (runs taken, successful and failed).
 */
export async function callTick(config, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers: { authorization: `Bearer ${config.secret}`, "content-length": "0" },
      // A redirect is not followed: the secret does not travel to an address other than the configured one,
      // and the call stays as a failure with its code so that TICK_URL gets fixed.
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
 * Calls every `intervalSeconds` until `signal` is aborted. Calls are counted from the
 * start of the previous one, not from when it answered.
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
    // The "abort" listener is removed when each wait ends: otherwise one is left per round.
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

if (calledDirectly(import.meta.url)) {
  await main();
}
