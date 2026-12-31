/**
 * What the formulas of a widget ask of the source when the result does not fit (ADR 0274): one
 * column per row formula and one more summary for each one the final calculation asks for. The query
 * is wrapped with `sourceWithFormulas`, which applies the permissions before calculating anything,
 * and it is grouped, filtered and cut through the usual path (`compilePushdown`).
 */
import type { CommonValue, SqlDialect } from "@mixto/connectors";
import { type AccessDecision, AppError, isAppError, zoneClock } from "@mixto/core";
import {
  checkFormula,
  type FormulaCallNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaType,
  readValue,
} from "@mixto/core/formula";
import type { CompiledQuery } from "./compile";
import { type FormulaColumn, sourceWithFormulas } from "./formula-source";
import {
  assertPoliciesFit,
  cannotShapeInSource,
  compilePushdown,
  type PushdownQuery,
  type SourceColumnRef,
  type SourceCondition,
} from "./pushdown";
import type { DatetimeKind } from "./source-shape";

/** The formulas of a query. It is only data: it goes into the cache key as is. */
export interface PushdownFormulas {
  /** Date profiles only need to know which tuples occur, including nulls (ADR 0335). */
  readonly distinctInputs?: true | undefined;
  /** One more column per row, after `fields`: to order by it. */
  readonly calculated: readonly FormulaColumn[];
  /** One more summary per group, after `measures`. An `AVERAGE` brings its sum and its count. */
  readonly summaries: readonly FormulaCallNode[];
  readonly datetimes: Readonly<Record<string, DatetimeKind>>;
  /** The variables they name, with the chosen value. */
  readonly variables: Readonly<
    Record<string, { readonly type: FormulaType; readonly value: CommonValue }>
  >;
  readonly today: string;
  readonly weekStart: number;
  readonly timezone: string;
}

const columnsIn = (condition: SourceCondition): readonly string[] => {
  switch (condition.kind) {
    case "all":
    case "any":
      return condition.of.flatMap(columnsIn);
    case "not":
      return columnsIn(condition.of);
    default:
      return [condition.column.name];
  }
};

/** The dataset columns the query uses as is, not counting those of its formulas. */
function plainColumns({ filters, select, exclude }: PushdownQuery): readonly string[] {
  const outputs =
    select.kind === "rows"
      ? select.fields
      : [...select.keys, ...select.measures.flatMap(({ column }) => column ?? [])];
  return [
    ...new Set([
      ...filters.flatMap(columnsIn),
      ...[...outputs, ...(exclude?.keys ?? [])].map(({ name }) => name),
    ]),
  ];
}

/**
 * The SQL of a `shapeInSource` query, with or without formulas. `columns` are all the columns the dataset
 * query really delivers, also the hidden ones, with the type the source said: with them it is decided
 * whether the access policy can be applied (`openAccessGate`).
 */
export function compileShapeQuery(
  query: PushdownQuery,
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
  columns: readonly SourceColumnRef[],
): CompiledQuery {
  const { formulas, ...plain } = query;
  if (formulas === undefined) return compilePushdown(plain, source, dialect, access);
  if (dialect.grouping === undefined) throw cannotShapeInSource("source_cannot_group");
  assertPoliciesFit(query, dialect, access);

  const hidden = new Set(access?.hidden ?? []);
  const types = new Map(
    columns.filter(({ name }) => !hidden.has(name)).map(({ name, type }) => [name, type]),
  );
  const kinds = new Map<FormulaNode, FormulaKind>();
  const { calculated, summaries, variables } = formulas;
  for (const node of [...calculated.map((one) => one.formula), ...summaries]) {
    const checked = checkFormula(node, {
      column: (name) => {
        const type = types.get(name);
        return type === undefined ? null : { type, magnitude: null };
      },
      measure: () => null,
      table: () => false,
      variable: (name) => (Object.hasOwn(variables, name) ? (variables[name] ?? null) : null),
    });
    // It was already checked with the columns of whoever asks: it only fails if the source changed
    // in between.
    if (!checked.ok) {
      throw new AppError("validation_failed", "A formula does not fit the columns of the source", {
        details: { reason: checked.problems[0]?.reason ?? "syntax" },
      });
    }
    for (const [part, kind] of checked.kinds) kinds.set(part, kind);
  }

  try {
    const made = sourceWithFormulas(
      source,
      {
        columns,
        keep: plainColumns(plain),
        calculated,
        summaries,
        distinctInputs: formulas.distinctInputs,
        kinds,
        datetimes: Object.fromEntries(
          Object.entries(formulas.datetimes).map(([name, kind]) => [
            name,
            kind === "wall" ? ("clock" as const) : kind,
          ]),
        ),
        settings: {
          zone: zoneClock(formulas.timezone),
          weekStart: formulas.weekStart,
          today: formulas.today,
        },
        timezone: formulas.timezone,
        variable: (name) => {
          const chosen = Object.hasOwn(variables, name) ? variables[name] : undefined;
          return chosen === undefined ? null : readValue(chosen.value, chosen.type);
        },
        keepOrder: query.keepOrder,
      },
      dialect,
      access,
    );
    const select: PushdownQuery["select"] =
      plain.select.kind === "rows"
        ? { ...plain.select, fields: [...plain.select.fields, ...made.calculated] }
        : { ...plain.select, measures: [...plain.select.measures, ...made.measures] };
    return compilePushdown({ ...plain, select }, made.source, dialect, made.access);
  } catch (error) {
    if (isAppError(error) && error.details.reason === "formula_not_in_source") {
      throw cannotShapeInSource("formula_not_in_source");
    }
    throw error;
  }
}
