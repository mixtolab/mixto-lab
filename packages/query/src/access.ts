/**
 * La puerta de acceso a datos del motor (ADR 0032). Aplica a cada fila que entrega la fuente la
 * decisión que `@mixto/core` tomó para quien pide: deja afuera las filas que no le tocan, vacía
 * las columnas sensibles y quita las ocultas.
 *
 * Se aplica al leer, dentro de `executeQuery`, antes de contar filas y tamaño: lo que el motor
 * devuelve ya está filtrado. Nada que venga después (la caché, una exportación, el historial)
 * llega a ver una fila o un valor que la persona no recibe, y que un resultado salga cortado no
 * depende de filas que no ve.
 *
 * No toca el texto de la consulta ni depende del dialecto: compara los valores del resultado,
 * ya en su forma común, con las reglas de `@mixto/core`. Por eso vale igual para cualquier
 * fuente.
 *
 * Cerrado por defecto: si el resultado no trae una columna que la política nombra, o la trae con
 * un tipo que no se sabe comparar, no se entrega nada, a nadie. Una columna renombrada en una
 * versión nueva no queda sin proteger en silencio.
 */
import type { ColumnInfo, CommonType, Row } from "@mixto/connectors";
import { type AccessDecision, AppError, rowFilterTest, type UserAttributeType } from "@mixto/core";

/** Una columna del resultado. `masked` va solo en las que llegan vacías por su clase. */
export interface ResultColumn extends ColumnInfo {
  readonly masked?: true;
}

/** Por qué una política no se puede aplicar al resultado. */
export type AccessPolicyProblem =
  /** El resultado no trae una columna que la política nombra. */
  | "column_missing"
  /** La columna de una política de fila tiene un tipo que no se compara con su atributo. */
  | "column_type";

/**
 * La política del dataset no calza con su resultado. No es un error de quien pide: lo arregla
 * quien escribe la consulta o quien administra el acceso. `columns` nombra las columnas del
 * problema; quien responde decide si quien pide puede verlas.
 */
export function accessPolicyError(problem: AccessPolicyProblem, columns: readonly string[]) {
  return new AppError(
    "conflict",
    "The access policy of this dataset cannot be applied to its result",
    {
      details: { reason: "access_policy_not_applicable", problem, columns: [...columns] },
    },
  );
}

/** Los tipos comunes que se comparan con cada tipo de atributo. Los demás no pasan. */
export const COMPARABLE: Readonly<Record<UserAttributeType, readonly CommonType[]>> = {
  text: ["text"],
  number: ["integer", "decimal"],
};

export interface AccessGate {
  /** Las columnas que salen: sin las ocultas, y con las vacías marcadas. */
  readonly columns: readonly ResultColumn[];
  /** Falso si la persona no recibe ninguna fila: no hace falta leer. */
  readonly readsRows: boolean;
  /** Cierto si deja filas afuera. Entonces el tope de filas del conector no sirve. */
  readonly filtersRows: boolean;
  /** La fila como la recibe la persona, o `null` si no la recibe. */
  admit(row: Row): Row | null;
}

/**
 * Arma la puerta para un resultado con estas columnas. Lanza `access_policy_not_applicable` si
 * la política no se puede aplicar entera.
 *
 * Una columna se busca por su nombre exacto. Si el resultado trae dos con el mismo nombre, la
 * regla vale para las dos: una fila pasa solo si pasa en ambas, y las dos se vacían o se quitan.
 */
export function openAccessGate(
  decision: AccessDecision,
  columns: readonly ColumnInfo[],
): AccessGate {
  const positions = new Map<string, number[]>();
  columns.forEach((column, index) => {
    const found = positions.get(column.name);
    if (found === undefined) positions.set(column.name, [index]);
    else found.push(index);
  });

  // Lo que la decisión usa tiene que estar, lo declare `required` o no. La decisión sale siempre
  // de `decideAccess`, que exige cada columna que nombra, pero la puerta no se fía: un filtro,
  // un vaciado o un ocultado sobre una columna que no está no puede quedar sin aplicar.
  const filters = decision.rows.kind === "filtered" ? decision.rows.filters : [];
  const named = new Set([
    ...decision.required,
    ...filters.map((filter) => filter.column),
    ...decision.masked,
    ...decision.hidden,
  ]);
  const missing = [...named].filter((name) => !positions.has(name)).sort();
  if (missing.length > 0) throw accessPolicyError("column_missing", missing);

  // El tipo se revisa con todas las políticas de fila, no solo con las que limitan a esta
  // persona: una política que no se puede aplicar falla igual para quien tiene el comodín.
  const mistyped = [...decision.compared, ...filters].filter(({ column, type }) =>
    (positions.get(column) ?? []).some(
      (index) => !COMPARABLE[type].includes(columns[index]?.type ?? "binary"),
    ),
  );
  if (mistyped.length > 0) {
    throw accessPolicyError("column_type", [...new Set(mistyped.map(({ column }) => column))]);
  }

  const tests: { index: number; passes: (value: unknown) => boolean }[] = [];
  for (const filter of filters) {
    const passes = rowFilterTest(filter);
    for (const index of positions.get(filter.column) ?? []) tests.push({ index, passes });
  }

  const hidden = new Set(decision.hidden.flatMap((name) => positions.get(name) ?? []));
  const masked = new Set(decision.masked.flatMap((name) => positions.get(name) ?? []));
  const reshapes = hidden.size > 0 || masked.size > 0;
  const kept = columns.map((_, index) => index).filter((index) => !hidden.has(index));
  const readsRows = decision.rows.kind !== "none";

  return {
    columns: kept.map((index): ResultColumn => {
      const column = columns[index] ?? { name: "", type: "text" };
      return masked.has(index) ? { ...column, nullable: true, masked: true } : column;
    }),
    readsRows,
    filtersRows: tests.length > 0,
    admit(row) {
      if (!readsRows) return null;
      for (const { index, passes } of tests) {
        if (!passes(row[index])) return null;
      }
      if (!reshapes) return row;
      return kept.map((index) => (masked.has(index) ? null : (row[index] ?? null)));
    },
  };
}
