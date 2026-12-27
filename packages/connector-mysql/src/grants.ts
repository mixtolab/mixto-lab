/**
 * ¿Puede escribir la credencial? Se lee de lo que dice `SHOW GRANTS`, que incluye lo de los roles
 * activos y, en MariaDB, lo dado a todos (`PUBLIC`).
 */
import type { WriteAccess } from "@mixto/connectors";

/** Los privilegios que no dejan cambiar nada que quede guardado. */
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

/** Los privilegios de una línea `GRANT … ON …`, sin las listas de columnas. */
function privilegesOf(list: string): string[] {
  return list
    .replace(/\([^)]*\)/g, "")
    .split(",")
    .map((privilege) => privilege.trim().toUpperCase())
    .filter((privilege) => privilege !== "");
}

/** El nombre de un rol sin comillas ni servidor: `` `lector`@`%` `` es `lector`. */
function roleName(written: string): string {
  return written
    .trim()
    .replace(/@.*$/, "")
    .replace(/^[`'"]|[`'"]$/g, "");
}

/** Los roles activos que dice `CURRENT_ROLE()`: `NONE`, nada, o nombres separados por comas. */
export function activeRoles(current: string | null): ReadonlySet<string> {
  if (current === null || current === "" || current === "NONE") return new Set();
  return new Set(current.split(",").map(roleName));
}

/**
 * `detected` si alguna línea da un privilegio que escribe; `unknown` si hay algo que no se pudo
 * mirar (un rol que no está activo, una línea que no se entiende); si no, `not_detected`.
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
