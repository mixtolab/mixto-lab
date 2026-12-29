/**
 * What the shape engine needs to know of the columns to calculate the formula of a widget (ADR 0274): what
 * each one is in, according to its setting in the dataset. With that, dollars and pesos are not added.
 */
import { type DatasetColumn, magnitudeOf, type PageVariable } from "@mixto/core";
import type { ShapeFormulaContext } from "@mixto/query";

type Settings = Pick<DatasetColumn, "name" | "format" | "decimals" | "currency" | "unit">;

/** Of what type the page declares each of its variables. */
export const variableTypesOf = (
  variables: Readonly<Record<string, PageVariable>>,
): ShapeFormulaContext["variables"] =>
  Object.fromEntries(Object.entries(variables).map(([name, { type }]) => [name, type]));

/** `currency`: the workspace currency, that of an amount that does not name its own. */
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
