/**
 * How Postgres gives back a value as the connector delivers it (ADR 0226, 0479). Here and not in its connector
 * because the store of copies also uses it, as with its formulas (`formula-postgres.ts`).
 *
 * Both run once per row read: each one is the cheapest found that gives the same.
 */
import type { SourceGrouping } from "./manifest";

export const POSTGRES_GROUPING = {
  // The text as the server writes it (that of a `char(n)` with its spaces) and compared by its bytes, whatever
  // collation the column has. A `text` or a `varchar` is already its own text. The rest is written by `format`:
  // turning a `char(n)` into text loses its spaces, and of a composite value only `num_nulls` says if it is null.
  exactText:
    `(CASE WHEN pg_typeof({x}) IN ('text', 'character varying') THEN CAST({x} AS text) ` +
    `WHEN num_nulls({x}) = 0 THEN format('%s', {x}) END COLLATE "C")`,
  // Only a finite number has a scale, and it is written in its header: nothing is calculated. The conversion does
  // nothing to a `numeric`, and takes in what an older server gives as an approximate (`extract`).
  finiteNumber: "CASE WHEN scale(CAST({x} AS numeric)) >= 0 THEN {x} END",
  // `count(distinct …)` orders the rows, and no other process helps it.
  ordersToCountDistinct: true,
  repeatsExpressions: true,
  // `any_value` only exists from version 16 on.
  anyInGroup: "(ARRAY_AGG({x}))[1]",
} as const satisfies SourceGrouping;
