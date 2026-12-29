/**
 * Creating something if it is missing when another session may be creating it at the same time,
 * without a lock that orders them (ADR 0180). It is used by the migration journal (`migrate.ts`)
 * and the tables with which the store is ordered (`@mixto/platform`,
 * `materialization/postgres.ts`).
 *
 * With `if not exists`, the database orders the two creations but does not let the second one
 * through: it answers it with an error, and which one depends on at which step of the creation the
 * other one reached it (23505, 42P06, 42P07 or 42710, among others). That is why it is not decided
 * by the error code but by what was left. Each statement goes alone, outside a transaction, and
 * creates all or nothing; and the database answers like that only when the other creation has
 * already been confirmed. If after failing what was to be created is already there, another session
 * created it and it carries on; if it is not, the failure is another and it is returned as is.
 *
 * It only works outside a transaction: inside, the error has already undone it and asking fails.
 */

/** What is needed of a connection or a pool: sending a statement and reading its rows. */
export interface SqlRunner {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * What the statement creates, with its name already written as in SQL (with quotes if it has them).
 */
export type CreatedObject = { readonly schema: string } | { readonly relation: string };

/**
 * Runs `statement` (a `create … if not exists`); if it fails, it carries on only if `object` is
 * already there.
 */
export async function createUnlessPresent(
  db: SqlRunner,
  statement: string,
  object: CreatedObject,
): Promise<void> {
  try {
    await db.query(statement);
  } catch (error) {
    if (!(await isPresent(db, object))) throw error;
  }
}

/** True if it is already there, in a new statement. If asking fails, it is not known: false. */
async function isPresent(db: SqlRunner, object: CreatedObject): Promise<boolean> {
  const [check, name] =
    "schema" in object
      ? ["select to_regnamespace($1) is not null as present", object.schema]
      : ["select to_regclass($1) is not null as present", object.relation];
  try {
    const row = (await db.query(check, [name])).rows[0];
    return typeof row === "object" && row !== null && "present" in row && row.present === true;
  } catch {
    return false;
  }
}
