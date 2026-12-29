// The peak of client connections of a Postgres, rebuilt from its log (ADR 0086).
//
// Looking at `pg_stat_activity` every now and then can miss a short peak. The server's log cannot: with
// `log_connections` and `log_disconnections` set to `on`, each connection leaves its entry line and its
// exit line, and the exact peak comes from counting them in order. It does not depend on looking in time.
//
// Usage (against a test Postgres in Docker):
//   docker exec <postgres> psql -U postgres -c "alter system set log_connections = on" \
//     -c "alter system set log_disconnections = on" -c "select pg_reload_conf()"
//   ... run the tests ...
//   docker logs --since <UTC time> <postgres> 2>&1 | node scripts/connection-peak.mjs
//   (when done: `alter system reset log_connections`, `... log_disconnections`, and reload)
//
// It counts only client connections (the ones that count for `max_connections`). A connection the
// server rejects or cuts after authorizing it ends with a `FATAL` line and no exit
// line: it also counts as closed. It writes the peak, when it was, and who caused it (by application
// name), in JSON.
import { readFileSync } from "node:fs";
import { calledDirectly } from "../deploy/direct-call.mjs";

const LOGIN_LINE = /\[(\d+)\] (?:LOG:\s+)?connection authorized: (.*)$/;
const LOGOUT_LINE = /\[(\d+)\] (?:LOG:\s+)?disconnection: /;
const FATAL = /\[(\d+)\] FATAL:/;
const TIMESTAMP = /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+ \S+) \[\d+\]/;

/** @param {string} text the server's log, with or without the time Docker puts on it */
export function connectionPeak(text) {
  /** @type {Map<string, string>} server process -> application name */
  const alive = new Map();
  /** @type {Map<string, number>} */
  const perApp = new Map();
  /** @type {Map<string, number>} */
  const peakPerApp = new Map();
  let peak = 0;
  let when = "";
  /** @type {Record<string, number>} */
  let who = {};

  const closes = (pid) => {
    const app = alive.get(pid);
    if (app === undefined) return;
    alive.delete(pid);
    perApp.set(app, (perApp.get(app) ?? 1) - 1);
  };

  for (const line of text.split("\n")) {
    const entry = LOGIN_LINE.exec(line);
    if (entry) {
      const [, pid, rest] = entry;
      const app = /application_name=(\S*)/.exec(rest)?.[1] || "-";
      alive.set(pid, app);
      perApp.set(app, (perApp.get(app) ?? 0) + 1);
      peakPerApp.set(app, Math.max(peakPerApp.get(app) ?? 0, perApp.get(app) ?? 0));
      if (alive.size > peak) {
        peak = alive.size;
        when = TIMESTAMP.exec(line)?.[1] ?? "";
        who = Object.fromEntries([...perApp].filter(([, n]) => n > 0));
      }
      continue;
    }
    const output = LOGOUT_LINE.exec(line) ?? FATAL.exec(line);
    if (output) closes(output[1]);
  }
  return {
    pico: peak,
    cuando: when,
    quien: who,
    picoPorAplicacion: Object.fromEntries(peakPerApp),
    abiertasAlFinal: alive.size,
  };
}

if (calledDirectly(import.meta.url)) {
  const file = process.argv[2];
  const text = readFileSync(file ?? 0, "utf8");
  process.stdout.write(`${JSON.stringify(connectionPeak(text), null, 2)}\n`);
}
