/**
 * Lo que las fórmulas de un widget le piden a la fuente cuando el resultado no cabe (ADR 0274): una
 * columna por fórmula de fila y un resumen más por cada uno que pide la cuenta final. La consulta se
 * envuelve con `sourceWithFormulas`, que aplica los permisos antes de calcular nada, y se agrupa,
 * filtra y corta por el mismo camino de siempre (`compilePushdown`).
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

/** Las fórmulas de una consulta. Es solo datos: entra en la llave de la caché tal como está. */
export interface PushdownFormulas {
  /** Una columna más por fila, después de `fields`: para ordenar por ella. */
  readonly calculated: readonly FormulaColumn[];
  /** Un resumen más por grupo, después de `measures`. Un `AVERAGE` trae su suma y su cuenta. */
  readonly summaries: readonly FormulaCallNode[];
  readonly datetimes: Readonly<Record<string, DatetimeKind>>;
  /** Las variables que nombran, con el valor elegido. */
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

/** Las columnas del dataset que la consulta usa tal cual, sin contar las de sus fórmulas. */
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
 * El SQL de una consulta de `shapeInSource`, tenga fórmulas o no. `columns` son todas las columnas que de
 * verdad entrega la consulta del dataset, también las ocultas, con el tipo que dijo la fuente: con ellas
 * se decide si la política de acceso se puede aplicar (`openAccessGate`).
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
    // Ya se revisó con las columnas de quien pide: solo falla si la fuente cambió entremedio.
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
