/**
 * Las fórmulas de una pregunta, como columnas de la consulta de origen (ADR 0228, puntos 3 y 10). Sale
 * otra consulta de origen, y con ella se agrupa por el mismo camino de siempre (`compilePushdown`, ADR
 * 0226): una columna calculada es una columna más, y un resumen junta la columna que le toca.
 *
 *   select <columnas>, <fórmulas> from (select <columnas leídas> from (<filas que le tocan>) as d) as f
 *
 * Los permisos van primero y desde la estructura:
 * - Antes que nada se comprueba que la política se pueda aplicar a estas columnas, con la misma puerta
 *   de siempre (`openAccessGate`). Si no, no se entrega nada, a nadie: comparar con un tipo que no es
 *   haría fallar la consulta, y ese error muestra el valor de una fila escondida.
 * - La política de fila va en la consulta de más adentro, detrás de la barrera del dialecto: ninguna
 *   fórmula se calcula sobre una fila escondida, ni para fallar.
 * - Una fórmula que nombra una columna sensible llega vacía sin calcularse. Una oculta no existe:
 *   ni su nombre se confirma, tampoco si una calculada se llama igual.
 */
import {
  columnValueSql,
  parameterTypeKey,
  placeholder,
  type QueryParam,
  quoteIdentifier,
  type SqlDialect,
} from "@mixto/connectors";
import {
  type FormulaDatetime,
  type FormulaParameter,
  formulaNotInSource,
  formulaSql,
  formulaSummarySql,
  type SqlFragment,
  writeFragment,
} from "@mixto/connectors/formula";
import { type AccessDecision, AppError } from "@mixto/core";
import {
  type FormulaCallNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaValue,
  namesIn,
} from "@mixto/core/formula";
import { openAccessGate } from "./access";
import { COMPILED_MAX_PARAMS, type CompiledQuery } from "./compile";
import {
  accessibleRows,
  type SourceColumnRef,
  type SourceMeasure,
  withoutOrder,
  withoutSeparator,
} from "./pushdown";

/**
 * Los valores que una fórmula pone en una consulta que ya trae los suyos en `inner`, y que envuelve: sus
 * marcas van después. `params` da la lista entera, cuando ya se escribió todo.
 */
export function formulaValues(
  dialect: SqlDialect,
  inner: readonly QueryParam[],
): {
  readonly write: (parameter: FormulaParameter) => string;
  readonly params: () => readonly QueryParam[];
} {
  const own: QueryParam[] = [];
  return {
    write: ({ type, value }) => {
      const position = inner.length + own.length + 1;
      if (position > COMPILED_MAX_PARAMS) {
        throw new AppError("validation_failed", "The query has too many values", {
          details: { reason: "too_many_values", max: COMPILED_MAX_PARAMS },
        });
      }
      const param: QueryParam = { name: `p${position}`, type, value } as QueryParam;
      own.push(param);
      const typed = parameterTypeKey(type, value) !== undefined;
      return placeholder(dialect, position, param, { typed });
    },
    // Con marcas `?`, el orden de la lista es el del texto: los de las fórmulas van antes.
    params: () =>
      dialect.parameters.style === "positional" ? [...own, ...inner] : [...inner, ...own],
  };
}

/** Una columna calculada: una fórmula por fila, ya desplegada. */
export interface FormulaColumn {
  readonly name: string;
  readonly formula: FormulaNode;
}

export interface FormulaSourceRequest {
  /**
   * Todas las columnas que de verdad entrega la consulta de origen, también las ocultas, con el tipo que
   * dijo la fuente al leerla. No las que declara el dataset: con ellas se decide si la política de acceso
   * se puede aplicar, y un tipo que no es dejaría pasar una que no.
   */
  readonly columns: readonly SourceColumnRef[];
  /** Las que la pregunta usa tal cual: claves, filtros y campos. */
  readonly keep: readonly string[];
  readonly calculated: readonly FormulaColumn[];
  /** Los resúmenes de una agrupación del plan (`planFormulas`). */
  readonly summaries: readonly FormulaCallNode[];
  /** Lo que entregó la revisión, de todas estas fórmulas. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  /** Qué trae cada columna `datetime`. La que falta no se puede usar en una cuenta. */
  readonly datetimes: Readonly<Record<string, FormulaDatetime>>;
  readonly settings: FormulaSettings;
  readonly timezone: string;
  readonly variable?: (name: string) => FormulaValue;
  /** Si la respuesta tiene que respetar el orden de la consulta. */
  readonly keepOrder: boolean;
}

export interface FormulaSource {
  readonly source: CompiledQuery;
  /** Lo que falta aplicar sobre `source`: la política de fila ya se revisó y ya está adentro. */
  readonly access: AccessDecision | null;
  /** Las columnas calculadas, en su orden. */
  readonly calculated: readonly SourceColumnRef[];
  /** Los resúmenes, en su orden. */
  readonly measures: readonly SourceMeasure[];
}

export function sourceWithFormulas(
  source: CompiledQuery,
  request: FormulaSourceRequest,
  dialect: SqlDialect,
  access: AccessDecision | null,
): FormulaSource {
  const barrier = dialect.formulas?.barrier;
  if (barrier === undefined || dialect.parameters.style === "inline") {
    throw formulaNotInSource("barrier");
  }
  // De aquí en adelante la política solo se escribe: esta es la única vez que se revisa.
  if (access !== null) openAccessGate(access, request.columns);
  const hidden = new Set(access?.hidden ?? []);
  const masked = new Set(access?.masked ?? []);
  const known = new Map(
    request.columns.filter(({ name }) => !hidden.has(name)).map((column) => [column.name, column]),
  );
  const columnOf = (name: string): SourceColumnRef => {
    const column = known.get(name);
    // Una oculta se trata igual que una que no está: ni su nombre se confirma.
    if (column === undefined) {
      throw new AppError("validation_failed", "The formula names a column that does not exist", {
        details: { reason: "unknown_name", name },
      });
    }
    return column;
  };
  /** Si una fórmula nombra una columna sensible, en cualquier parte. */
  const touchesMasked = (formula: FormulaNode) =>
    namesIn(formula).columns.filter(({ name }) => masked.has(columnOf(name).name)).length > 0;

  // Las columnas que se leen, con un nombre propio: `c3`, ya como las entregaría el conector, para
  // calcular; `p2`, tal cual, para la capa de afuera, que las lee por su cuenta.
  const inside = new Map<string, string>();
  const read = (prefix: "c" | "p", column: SourceColumnRef): string => {
    const quoted = `d.${quoteIdentifier(dialect, column.name)}`;
    const text = prefix === "p" ? quoted : columnValueSql(dialect, column.type, quoted);
    const name = inside.get(text) ?? `${prefix}${inside.size}`;
    inside.set(text, name);
    return `f.${name}`;
  };
  const options = {
    dialect,
    kinds: request.kinds,
    settings: request.settings,
    timezone: request.timezone,
    ...(request.variable ? { variable: request.variable } : {}),
    column: ({ name }: { readonly name: string }) => ({
      sql: read("c", columnOf(name)),
      datetime: request.datetimes[name],
    }),
  };

  const outputs: { readonly name: string; readonly value: SqlFragment }[] = [];
  const kept = new Set(request.keep);
  for (const name of kept) {
    const column = columnOf(name);
    if (!masked.has(name)) outputs.push({ name, value: [read("p", column)] });
  }

  const nowMasked = new Set(masked);
  const visible = new Set(known.keys());
  const calculated = request.calculated.map(({ name, formula }): SourceColumnRef => {
    if (visible.has(name)) {
      throw new AppError("internal", "A calculated column has the name of another column");
    }
    visible.add(name);
    // Si se llama como una oculta, desde aquí ese nombre es el suyo: la oculta no sale de esta consulta.
    nowMasked.delete(name);
    const kind = request.kinds.get(formula);
    if (!kind) throw new AppError("internal", "The formula was not checked before writing it");
    if (touchesMasked(formula)) nowMasked.add(name);
    else outputs.push({ name, value: formulaSql(formula, options) });
    // Una cuenta entera se hace en decimal: puede no caber en el entero de la fuente.
    return { name, type: kind.type === "integer" ? "decimal" : kind.type };
  });

  // Un nombre que nadie más usa.
  let prefix = "s";
  while ([...visible].some((name) => name.startsWith(prefix))) prefix = `_${prefix}`;
  const measures = request.summaries.map((node, at): SourceMeasure => {
    const name = `${prefix}${at}`;
    nowMasked.delete(name);
    visible.add(name);
    if (touchesMasked(node)) {
      nowMasked.add(name);
      return { agg: "count", column: { name, type: "decimal" } };
    }
    const { aggregate, type, value } = formulaSummarySql(node, options);
    if (value === null || aggregate === "count_rows") return { agg: "count_rows", column: null };
    outputs.push({ name, value });
    return { agg: aggregate, column: { name, type } };
  });

  // ── El texto ──

  const rows = access === null ? source : accessibleRows(source, dialect, access);
  const limited = rows !== source;
  const separated = withoutSeparator(source.sql, dialect);
  const inner = limited
    ? barrier.replaceAll("{0}", () => rows.sql)
    : request.keepOrder
      ? separated
      : withoutOrder(separated, dialect);

  const { write, params } = formulaValues(dialect, rows.params);
  const selected = outputs.map(
    ({ name, value }) => `${writeFragment(value, write)} AS ${quoteIdentifier(dialect, name)}`,
  );
  // Sin columnas que leer (solo se cuentan filas), cada capa igual necesita una.
  const columns = [...inside].map(([text, name]) => `${text} AS ${name}`);
  if (columns.length === 0) columns.push("1 AS c0");
  if (selected.length === 0) selected.push("1 AS one");
  return {
    source: {
      sql:
        `SELECT ${selected.join(", ")}\nFROM (\nSELECT ${columns.join(", ")}\n` +
        `FROM (\n${inner}\n) AS d\n) AS f`,
      params: params(),
    },
    access:
      access === null
        ? null
        : {
            rows: { kind: "all" },
            masked: [...nowMasked].sort(),
            hidden: access.hidden.filter((name) => !visible.has(name)),
            required: [],
            compared: [],
          },
    calculated,
    measures,
  };
}
