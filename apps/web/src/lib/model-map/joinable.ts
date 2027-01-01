import type { DatasetColumn } from "@mixto/core";
import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import { isDateColumn, isNumberColumn } from "@/lib/model-editor/document";
import type { MapColumn, MapTable, ModelMap } from "./graph";

export interface JoinableTable {
  readonly table: string;
  readonly title: string;
  readonly columns: readonly Pick<MapColumn, "name" | "label">[];
}

const classOf = (column: Pick<DatasetColumn, "type">): string =>
  isNumberColumn(column) ? "number" : isDateColumn(column) ? "date" : column.type;

/** Whether two columns hold the same kind of thing, and so can be equal. */
export const sameKind = (a: Pick<DatasetColumn, "type">, b: Pick<DatasetColumn, "type">): boolean =>
  classOf(a) === classOf(b);

/** The tables that are already joined with one. */
export const joinedTables = (model: DataModel, table: string): ReadonlySet<string> =>
  new Set(
    Object.values(model.relations).flatMap(({ from, to }) =>
      from === table ? [to] : to === table ? [from] : [],
    ),
  );

/**
 * The columns of other tables one can be joined by: those that hold the same kind of thing, first
 * the one called the same. A table that is already joined with this one is left out: two joins would
 * leave two ways of reaching it.
 */
export function joinableWith(
  model: DataModel,
  map: ModelMap,
  own: { readonly table: string; readonly column: MapColumn },
): JoinableTable[] {
  const joined = joinedTables(model, own.table);
  return [...map.lookups, ...map.facts].flatMap((table) => {
    if (table.name === own.table || joined.has(table.name)) return [];
    const columns = [...table.used, ...table.unused]
      .filter((one) => !one.hidden && !one.missing && sameKind(one, own.column))
      .sort((a, b) => Number(b.name === own.column.name) - Number(a.name === own.column.name));
    return columns.length === 0 ? [] : [{ table: table.name, title: table.title, columns }];
  });
}

const tells = (table: MapTable | undefined, column: string): boolean => {
  const label = [...(table?.used ?? []), ...(table?.unused ?? [])].find(
    (one) => one.name === column,
  )?.label;
  return table?.rowOf.length === 1 && table.rowOf[0] === label;
};

/**
 * The join of two columns. The other table is the one that is looked up, unless what is known is
 * that each row of this one is told apart by its column.
 */
export function joinOf(
  map: ModelMap,
  own: { readonly table: string; readonly column: string },
  other: { readonly table: string; readonly column: string },
): DataModelRelation {
  const table = (name: string) => [...map.lookups, ...map.facts].find((one) => one.name === name);
  const turned = tells(table(own.table), own.column) && !tells(table(other.table), other.column);
  const [from, to] = turned ? [other, own] : [own, other];
  return {
    from: from.table,
    to: to.table,
    on: [{ from: from.column, to: to.column }],
    cardinality: "many_to_one",
    default: false,
  };
}
