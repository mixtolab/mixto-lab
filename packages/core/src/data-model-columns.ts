/**
 * What a question brings of its own (ADR 0368 and 0390): each one becomes a measure or a cut of the
 * model, only for that question. From there on nobody tells it apart from what the model declares, so
 * there is a single way to calculate, to reach a table and to know what each person can see.
 */
import { checkFormulaMeasures, type DataModel, dataModelDateKinds } from "./data-model";
import type { QuestionColumn } from "./page-document";

export type OwnColumns = Readonly<Record<string, QuestionColumn>>;

/** Whether a name is that of one of these columns, and not one of the model. */
export const isOwnName = (name: string): boolean => name.startsWith("_");

/** By which column of its table the values of a column go, as a cut of it says (ADR 0462). */
export const dataModelOrderOf = (
  model: DataModel,
  table: string,
  column: string,
): string | undefined =>
  Object.values(model.dimensions).find(
    (cut) => cut.table === table && cut.column === column && cut.orderBy !== undefined,
  )?.orderBy;

/**
 * The model with those columns declared. Their names start with `_`, which no name of a model does:
 * nothing it declares is replaced. `moments`: the dates whose values turned out to bring their zone,
 * by `ownDateKey`.
 */
export function withOwnColumns(
  model: DataModel,
  columns: OwnColumns | undefined,
  moments: ReadonlySet<string> = new Set(),
): DataModel {
  const own = Object.entries(columns ?? {});
  if (own.length === 0) return model;
  const kindOf = dataModelDateKinds(model);
  const dimensions = { ...model.dimensions };
  const measures = { ...model.measures };
  for (const [name, one] of own) {
    if (one.kind === "formula") {
      const { kind, formula, ...said } = one;
      measures[name] = { ...said, value: { kind, formula } };
      continue;
    }
    const { table } = one;
    if (one.kind === "dimension") {
      const { column, label = column } = one;
      // How a date is read is of the column, not of who draws it: what the model says holds.
      const said = kindOf(table, column) ?? (moments.has(ownDateKey(one)) ? "instant" : "local");
      const order = one.date === true ? undefined : dataModelOrderOf(model, table, column);
      dimensions[name] = {
        label,
        table,
        column,
        ...(one.date === true ? { date: said } : {}),
        ...(order === undefined ? {} : { orderBy: order }),
      };
      continue;
    }
    const { overTime } = one;
    const held = overTime === undefined ? {} : { overTime };
    if (one.kind === "rows") {
      const { label = model.tables[table]?.label ?? table } = one;
      measures[name] = { label, table, value: { kind: "aggregate", agg: "count_rows" }, ...held };
      continue;
    }
    const { column, agg, label = column } = one;
    measures[name] = { label, table, value: { kind: "aggregate", agg, column }, ...held };
  }
  return { ...model, dimensions, measures };
}

export const ownDateKey = ({ table, column }: { table: string; column: string }): string =>
  JSON.stringify([table, column]);

/**
 * Whether the question brings that column as a date and the model does not say how it is read: then
 * its values say it.
 */
export function readsOwnDate(
  model: DataModel,
  columns: OwnColumns,
  at: { readonly table: string; readonly column: string },
): boolean {
  return (
    dataModelDateKinds(model)(at.table, at.column) === undefined &&
    Object.values(columns).some(
      (one) =>
        one.kind === "dimension" &&
        one.date === true &&
        one.table === at.table &&
        one.column === at.column,
    )
  );
}

export type OwnColumnReason =
  | "unknown_name"
  | "over_time_required"
  | "over_time_not_allowed"
  | "broken_formula";

/** What a plain schema cannot say of each one, looking only at the model. */
export function ownColumnProblems(
  model: DataModel,
  columns: OwnColumns,
): {
  readonly path: readonly string[];
  readonly reason: OwnColumnReason;
  readonly name: string;
}[] {
  const formulas = Object.keys(columns).filter((name) => columns[name]?.kind === "formula");
  // The same rules as a measure of the model: the formula names what is there, and is summarized from
  // a table that reaches the rest.
  const broken = new Map(
    formulas.length === 0
      ? []
      : checkFormulaMeasures(withOwnColumns(model, columns), new Set(formulas)).map((found) => [
          found.name,
          found.problem,
        ]),
  );
  return Object.entries(columns).flatMap(([name, one]) => {
    const at = (key: string, reason: OwnColumnReason, named = name) => [
      { path: ["columns", name, key], reason, name: named },
    ];
    if (one.kind === "formula") {
      const found = broken.get(name);
      if (found === undefined) return [];
      const { reason } = found;
      return reason === "over_time_required" || reason === "over_time_not_allowed"
        ? at("overTime", reason)
        : at("formula", "broken_formula");
    }
    const table = Object.hasOwn(model.tables, one.table) ? model.tables[one.table] : undefined;
    if (table === undefined) return at("table", "unknown_name", one.table);
    if (one.kind === "dimension") return [];
    if (table.kind === "snapshot" && one.overTime === undefined) {
      return at("overTime", "over_time_required");
    }
    return table.kind === "rows" && one.overTime !== undefined
      ? at("overTime", "over_time_not_allowed")
      : [];
  });
}
