/**
 * What a column can be used for in a chart: how it is calculated in each slot and which way is
 * proposed. It is the same for a table on its own and for a column of a model (ADR 0326, 0368).
 */
import { type DatasetColumnType, FIELD_AGGREGATIONS } from "@mixto/core";
import type { EditorDataset, EditorSlot } from "./model";

export type Aggregation = (typeof FIELD_AGGREGATIONS)[number];
export type EditorColumn = EditorDataset["columns"][number];

const NUMERIC: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
export const isNumeric = ({ type }: Pick<EditorColumn, "type">): boolean => NUMERIC.includes(type);
export const isDate = ({ type }: Pick<EditorColumn, "type">): boolean =>
  type === "date" || type === "datetime";

const counts = (agg: Aggregation): boolean => agg === "count" || agg === "count_distinct";

/**
 * The aggregations offered for a column in a slot; `null` is "group by it". What counts is what comes
 * out: a text has no place among figures, and how many there are of it does.
 */
export function aggregationsFor(
  slot: Pick<EditorSlot, "roles" | "types">,
  type: DatasetColumnType,
): readonly (Aggregation | null)[] {
  const out: (Aggregation | null)[] = [];
  const numeric = NUMERIC.includes(type);
  const fits = (agg: Aggregation | null) =>
    slot.types.includes(agg !== null && counts(agg) ? "integer" : type);
  if (slot.roles.includes("measure")) {
    out.push(...FIELD_AGGREGATIONS.filter((agg) => (numeric || counts(agg)) && fits(agg)));
  }
  if (slot.roles.includes("dimension") && fits(null)) {
    // A number is proposed summed first; the rest, as a grouping first.
    if (numeric) out.push(null);
    else out.unshift(null);
  }
  return out;
}

/**
 * Whether the dataset says the column can be added up (ADR 0326). A whole number with nothing
 * declared may just as well identify rows, so it is not taken for a measure: its role is `measure`
 * only because every number starts with it. A number shown without separators is a year or a code.
 */
export function isDeclaredMeasure(column: EditorColumn): boolean {
  if (!isNumeric(column)) return false;
  const { role, format = null, decimals = null, unit = null } = column;
  if (role === "dimension" || format === "plain") return false;
  return column.type !== "integer" || format !== null || decimals !== null || unit !== null;
}

/** What it is for: to be measured or to separate by it. A number shown as it is, is a year or a code. */
export const columnRole = (column: EditorColumn): "measure" | "dimension" =>
  isNumeric(column) && column.role !== "dimension" && column.format !== "plain"
    ? "measure"
    : "dimension";

/** A share, a temperature or so much for each: adding them up says nothing. */
const isRate = ({ format = null, unit = null }: EditorColumn): boolean =>
  format === "percent" || (unit !== null && /[%‰°/]/.test(unit));

/**
 * The calculation a figure starts with, if nobody said one: it is added up, except a rate, which is
 * averaged. Of what is not a number only how many there are is known.
 */
export const usualCalculation = (column: EditorColumn): Aggregation =>
  !isNumeric(column) ? "count_distinct" : isRate(column) ? "avg" : "sum";

/** What is told apart by its name starts with one, and with a date only if there is nothing else. */
export const namesFirst = <T>(
  slot: { readonly named?: boolean | undefined },
  fields: readonly T[],
  isDated: (field: T) => boolean,
): readonly T[] =>
  slot.named === true
    ? [...fields.filter((one) => !isDated(one)), ...fields.filter(isDated)]
    : fields;
