/** Reconoce errores de Postgres que la pantalla sabe explicar. */

interface PgErrorShape {
  code?: unknown;
  constraint?: unknown;
}

function pgError(error: unknown): PgErrorShape | null {
  let current: unknown = error;
  // Drizzle envuelve el error del controlador en `cause`.
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const e = current as PgErrorShape & { cause?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e;
    current = e.cause;
  }
  return null;
}

/** ¿Se violó una restricción de valor único? Con `constraint`, solo esa. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = pgError(error);
  return e?.code === "23505" && (constraint === undefined || e.constraint === constraint);
}

/** ¿La base rechazó el cambio por una restricción con este nombre? */
export function violatesConstraint(error: unknown, constraint: string): boolean {
  return pgError(error)?.constraint === constraint;
}

/**
 * ¿La base rechazó el cambio porque la conexión se está quitando? Lo hace el disparador
 * `connection_assert_live` (ADR 0056): el último recurso para que nada nuevo cuelgue de una
 * conexión que ya se marcó "en borrado".
 */
export function isConnectionDeleting(error: unknown): boolean {
  return violatesConstraint(error, "connection_not_deleting");
}
