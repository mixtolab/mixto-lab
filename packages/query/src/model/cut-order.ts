/**
 * By what the values of a cut go, when the model says another column for it (ADR 0462): the days of the week
 * by their number. What a value goes by belongs to it, not to the rows that are looked at, so it is read once
 * from its table.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import { isAppError } from "@mixto/core";
import { compilePushdown, type SourceColumnRef, withTruths } from "../pushdown";
import { valueKey } from "../shape-values";
import type { Engine } from "./engine-context";

export interface CutOrder {
  /** With which type what they go by is compared. */
  readonly type: CommonType;
  /** What a value goes by, or `null` if its table says nothing of it. */
  of(value: CommonValue): CommonValue;
}

/** The cuts of the question that go by another column, by their place, with what is asked of their table. */
export function cutOrders(engine: Engine): readonly (() => Promise<[number, CutOrder] | null>)[] {
  const { model, question, unorderedDimensions, classOf } = engine.prepared;
  return question.by.flatMap(({ dimension }, at) => {
    const cut = Object.hasOwn(model.dimensions, dimension)
      ? model.dimensions[dimension]
      : undefined;
    const { table, column, orderBy } = cut ?? {};
    if (table === undefined || column === undefined || orderBy === undefined) return [];
    if (unorderedDimensions.has(dimension)) return [];
    // The order would tell something of a column that whoever asks cannot see; and of a cut they cannot see
    // there is nothing to put in order.
    if (classOf(table, orderBy) !== "normal" || classOf(table, column) !== "normal") return [];
    return [
      async (): Promise<[number, CutOrder] | null> => {
        const order = await readOrder(engine, table, column, orderBy);
        return order === null ? null : [at, order];
      },
    ];
  });
}

async function readOrder(
  engine: Engine,
  table: string,
  column: string,
  orderBy: string,
): Promise<CutOrder | null> {
  const { place } = engine.use(table);
  const refOf = (name: string): SourceColumnRef => ({ name, type: engine.columnType(table, name) });
  const [value, order] = [refOf(column), refOf(orderBy)];
  const query = compilePushdown(
    {
      filters: [],
      // A value with several goes by the first: the day that is 1 in one row and 8 in another is the 1.
      select: { kind: "groups", keys: [value], measures: [{ agg: "min", column: order }] },
      keepOrder: false,
    },
    place.compile(1, table, new Set([column, orderBy])),
    place.dialect,
    null,
  );
  try {
    const rows = withTruths(await engine.run(query, null, [table]), [value, order]);
    const known = new Map(
      rows.map((row) => [
        valueKey(value.type, (row[0] ?? null) as CommonValue),
        (row[1] ?? null) as CommonValue,
      ]),
    );
    return { type: order.type, of: (one) => known.get(valueKey(value.type, one)) ?? null };
  } catch (error) {
    // More values than a response holds: the figures of the question are still worth giving, in their own order.
    if (isAppError(error) && error.details.reason === "truncated_input") return null;
    throw error;
  }
}
