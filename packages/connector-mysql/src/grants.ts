/**
 * Can the credential write? It is read from what `SHOW GRANTS` says, which includes that of the
 * active roles and, in MariaDB, what is given to everyone (`PUBLIC`).
 */
import type { WriteAccess } from "@mixto/connectors";

/** The privileges that do not let anything that stays stored be changed. */
const READ_PRIVILEGES = new Set([
  "USAGE",
  "SELECT",
  "SHOW VIEW",
  "SHOW DATABASES",
  "SHOW_ROUTINE",
  "PROCESS",
  "LOCK TABLES",
  "CREATE TEMPORARY TABLES",
  "REPLICATION CLIENT",
  "REPLICATION SLAVE",
  "REPLICATION SLAVE MONITOR",
  "BINLOG MONITOR",
  "SLAVE MONITOR",
]);

/** The privileges of a `GRANT … ON …` line, without the column lists. */
function privilegesOf(list: string): string[] {
  return list
    .replace(/\([^)]*\)/g, "")
    .split(",")
    .map((privilege) => privilege.trim().toUpperCase())
    .filter((privilege) => privilege !== "");
}

/** The name of a role without quotes or server: `` `lector`@`%` `` is `lector`. */
function roleName(written: string): string {
  return written
    .trim()
    .replace(/@.*$/, "")
    .replace(/^[`'"]|[`'"]$/g, "");
}

/** The active roles `CURRENT_ROLE()` says: `NONE`, nothing, or names separated by commas. */
export function activeRoles(current: string | null): ReadonlySet<string> {
  if (current === null || current === "" || current === "NONE") return new Set();
  return new Set(current.split(",").map(roleName));
}

/**
 * `detected` if some line gives a privilege that writes; `unknown` if there is something that could
 * not be looked at (a role that is not active, a line that is not understood); otherwise,
 * `not_detected`.
 */
export function writeAccessOf(grants: readonly string[], active: ReadonlySet<string>): WriteAccess {
  let unknown = false;
  for (const line of grants) {
    if (/^SET DEFAULT ROLE /i.test(line)) continue;
    const granted = /^GRANT (.+?) ON .+ TO /is.exec(line);
    if (granted) {
      const writes = privilegesOf(granted[1] ?? "").some(
        (privilege) => !READ_PRIVILEGES.has(privilege),
      );
      if (writes || / WITH GRANT OPTION$/i.test(line)) return "detected";
      continue;
    }
    const role = /^GRANT (.+?) TO /is.exec(line);
    if (role && (role[1] ?? "").split(",").every((name) => active.has(roleName(name)))) continue;
    unknown = true;
  }
  return unknown ? "unknown" : "not_detected";
}
