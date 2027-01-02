/**
 * The engine's data access gate (ADR 0032). It applies to each row the source delivers the decision
 * `@mixto/core` took for whoever asks: it leaves out the rows that are not theirs, empties the
 * sensitive columns and removes the hidden ones.
 *
 * It is applied on reading, inside `executeQuery`, before counting rows and size: what the engine
 * returns is already filtered. Nothing that comes after (the cache, an export, the history) gets to
 * see a row or a value the person does not receive, and whether a result comes out cut does not
 * depend on rows they do not see.
 *
 * It does not touch the query text or depend on the dialect: it compares the result values, already
 * in their common form, with the rules of `@mixto/core`. That is why it holds the same for any
 * source.
 *
 * Closed by default: if the result does not bring a column the policy names, or brings it with a
 * type that cannot be compared, nothing is delivered, to anyone. A column renamed in a new version
 * does not stay silently unprotected.
 */
import type { ColumnInfo, CommonType, Row } from "@mixto/connectors";
import {
  type AccessDecision,
  AppError,
  rowFilterTest,
  storedColumnName,
  type UserAttributeType,
} from "@mixto/core";

/** A column of the result. `masked` goes only on those that arrive empty because of their class. */
export interface ResultColumn extends ColumnInfo {
  readonly masked?: true;
}

/** Why a policy cannot be applied to the result. */
export type AccessPolicyProblem =
  /** The result does not bring a column the policy names. */
  | "column_missing"
  /** The column of a row policy has a type that is not compared with its attribute. */
  | "column_type"
  /** A column named by its place, in a result nobody has confirmed it for. */
  | "column_unconfirmed";

/**
 * The dataset policy does not match its result. It is not an error of whoever asks: whoever writes
 * the query or whoever administers access fixes it. `columns` names the columns with the problem;
 * whoever answers decides whether the one asking can see them.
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

/** The common types compared with each attribute type. The others do not pass. */
export const COMPARABLE: Readonly<Record<UserAttributeType, readonly CommonType[]>> = {
  text: ["text"],
  number: ["integer", "decimal"],
};

/**
 * Cuts if the policy names a column by its place and nobody has confirmed it for what is published
 * today (ADR 0349). Without `columns` only that is looked at; with them, also that the result
 * brings the same columns it was confirmed with. In another result another column may be in that
 * place, and the protected one would come out without its rule.
 */
export function assertConfirmedColumns(
  decision: Pick<AccessDecision, "positional">,
  columns?: readonly ColumnInfo[],
): void {
  const places = decision.positional ?? [];
  if (places.length === 0) return;
  const stored =
    columns === undefined
      ? null
      : JSON.stringify(columns.map(({ name }, index) => storedColumnName(name, index)));
  const unconfirmed = places.filter(
    ({ among }) => among === null || (stored !== null && JSON.stringify(among) !== stored),
  );
  if (unconfirmed.length === 0) return;
  throw accessPolicyError(
    "column_unconfirmed",
    unconfirmed.map(({ column }) => column),
  );
}

export interface AccessGate {
  /** The columns that come out: without the hidden ones, and with the empty ones marked. */
  readonly columns: readonly ResultColumn[];
  /** False if the person receives no row: there is no need to read. */
  readonly readsRows: boolean;
  /** True if it leaves rows out. Then the connector's row cap is no use. */
  readonly filtersRows: boolean;
  /** The row as the person receives it, or `null` if they do not receive it. */
  admit(row: Row): Row | null;
}

/**
 * Builds the gate for a result with these columns. Throws `access_policy_not_applicable` if the
 * policy cannot be applied whole.
 *
 * A column is looked up by its exact name and by the name its dataset stores it under
 * (`storedColumnName`), which differs for a column without a name or with a very long one. If two
 * columns answer to a name, the rule holds for both: a row passes only if it passes in both, and
 * both are emptied or removed.
 *
 * A name that says a place (`column_3`) holds only for the result someone confirmed it for
 * (`decision.positional`): with other columns, nothing is delivered.
 *
 * A column without a name that comes out after a removed one takes its stored name: that name says
 * its place in the source, and whoever reads the result could not work it out any more.
 */
export function openAccessGate(
  decision: AccessDecision,
  columns: readonly ColumnInfo[],
): AccessGate {
  const positions = new Map<string, number[]>();
  columns.forEach((column, index) => {
    for (const name of new Set([column.name, storedColumnName(column.name, index)])) {
      const found = positions.get(name);
      if (found === undefined) positions.set(name, [index]);
      else found.push(index);
    }
  });

  // What the decision uses has to be there, whether `required` declares it or not. The decision
  // always comes from `decideAccess`, which demands each column it names, but the gate does not
  // trust it: a filter, an emptying or a hiding over a column that is not there cannot be left
  // unapplied.
  const filters = decision.rows.kind === "filtered" ? decision.rows.filters : [];
  const named = new Set([
    ...decision.required,
    ...filters.map((filter) => filter.column),
    ...decision.masked,
    ...decision.hidden,
  ]);
  const derived = new Set(decision.derived);
  const missing = [...named].filter((name) => !positions.has(name) && !derived.has(name)).sort();
  if (missing.length > 0) throw accessPolicyError("column_missing", missing);

  assertConfirmedColumns(decision, columns);

  // The type is checked with all the row policies, not only with those that limit this person: a
  // policy that cannot be applied fails the same for whoever has the wildcard.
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
    columns: kept.map((index, place): ResultColumn => {
      const source = columns[index] ?? { name: "", type: "text" };
      const moved = place !== index && source.name.trim() === "";
      const column = moved ? { ...source, name: storedColumnName(source.name, index) } : source;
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
