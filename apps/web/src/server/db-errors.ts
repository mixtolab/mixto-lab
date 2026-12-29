/** Recognizes Postgres errors the screen knows how to explain. */

interface PgErrorShape {
  code?: unknown;
  constraint?: unknown;
}

function pgError(error: unknown): PgErrorShape | null {
  let current: unknown = error;
  // Drizzle wraps the driver error in `cause`.
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const e = current as PgErrorShape & { cause?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e;
    current = e.cause;
  }
  return null;
}

/** Was a unique value constraint violated? With `constraint`, only that one. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = pgError(error);
  return e?.code === "23505" && (constraint === undefined || e.constraint === constraint);
}

/** Did the database reject the change because of a constraint with this name? */
export function violatesConstraint(error: unknown, constraint: string): boolean {
  return pgError(error)?.constraint === constraint;
}

/**
 * Did the database reject the change because the connection is being removed? The
 * `connection_assert_live` trigger does it (ADR 0056): the last resort so that nothing new hangs
 * from a connection already marked "being deleted".
 */
export function isConnectionDeleting(error: unknown): boolean {
  return violatesConstraint(error, "connection_not_deleting");
}
