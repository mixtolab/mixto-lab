/**
 * Crear algo si falta cuando otra sesión puede estar creándolo a la vez, sin un candado que las
 * ordene (ADR 0180). Lo usan el diario de las migraciones (`migrate.ts`) y las tablas con que se
 * ordena el almacén (`@mixto/platform`, `materialization/postgres.ts`).
 *
 * Con `if not exists`, la base ordena las dos creaciones pero no deja pasar a la segunda: le
 * contesta con un error, y cuál depende de en qué paso de la creación la alcanzó la otra (23505,
 * 42P06, 42P07 o 42710, entre otros). Por eso no se decide por el código del error sino por lo que
 * quedó. Cada sentencia va sola, fuera de transacción, y crea todo o nada; y la base contesta así
 * solo cuando la otra creación ya se confirmó. Si después de fallar lo que se quería crear ya está,
 * lo creó otra sesión y se sigue; si no está, la falla es otra y se devuelve tal cual.
 *
 * Solo sirve fuera de una transacción: dentro, el error ya la deshizo y preguntar falla.
 */

/** Lo que se necesita de una conexión o de un pool: mandar una sentencia y leer sus filas. */
export interface SqlRunner {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Lo que crea la sentencia, con su nombre ya escrito como en SQL (con comillas si las lleva). */
export type CreatedObject = { readonly schema: string } | { readonly relation: string };

/** Corre `statement` (un `create … if not exists`); si falla, sigue solo si `object` ya está. */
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

/** Cierto si ya está, en una sentencia nueva. Si preguntar falla, no se sabe: falso. */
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
