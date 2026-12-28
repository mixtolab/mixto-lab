/**
 * Lo que el motor de forma necesita saber de las columnas para calcular la fórmula de un widget (ADR 0274): en
 * qué está cada una, según su ajuste en el dataset. Con eso dólares y pesos no se suman.
 */
import { type DatasetColumn, magnitudeOf, type PageVariable } from "@mixto/core";
import type { ShapeFormulaContext } from "@mixto/query";

type Settings = Pick<DatasetColumn, "name" | "format" | "decimals" | "currency" | "unit">;

/** De qué tipo declara la página cada una de sus variables. */
export const variableTypesOf = (
  variables: Readonly<Record<string, PageVariable>>,
): ShapeFormulaContext["variables"] =>
  Object.fromEntries(Object.entries(variables).map(([name, { type }]) => [name, type]));

/** `currency`: la moneda del espacio, la de un monto que no nombra la suya. */
export function formulaColumns(
  columns: readonly Pick<DatasetColumn, "name" | "type">[],
  settings: readonly Settings[],
  currency: string,
): ShapeFormulaContext["columns"] {
  const said = new Map(settings.map((one) => [one.name, one]));
  return Object.fromEntries(
    columns.map(({ name, type }) => {
      const { format, decimals, currency: own, unit } = said.get(name) ?? {};
      const column = { type, format, decimals, currency: own, unit };
      return [name, { magnitude: magnitudeOf(column, currency) }];
    }),
  );
}
