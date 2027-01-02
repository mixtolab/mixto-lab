/**
 * The formulas of a question, as columns of the source query (ADR 0228, points 3 and 10). Another
 * source query comes out, and with it grouping goes through the same path as always (`compilePushdown`,
 * ADR 0226): a calculated column is one more column, and a summary gathers the column that corresponds
 * to it.
 *
 * select <columns>, <formulas> from (select <columns read> from (<rows that are theirs>) as d) as f
 *
 * The permissions go first and from the structure:
 * - Before anything it is checked that the policy can be applied to these columns, with the same gate
 *   as always (`openAccessGate`). If not, nothing is delivered, to anyone: comparing with a type that
 *   it is not would make the query fail, and that error shows the value of a hidden row.
 * - The row policy goes in the innermost query, behind the dialect's barrier: no formula is calculated
 *   over a hidden row, not even to fail.
 * - A formula that names a sensitive column arrives empty without being calculated. A hidden one does
 *   not exist: not even its name is confirmed, not even if a calculated one is called the same.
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
import { assertParamCount, type CompiledQuery } from "./compile";
import { accessibleRows, asSubquery, type SourceColumnRef, type SourceMeasure } from "./pushdown";

/**
 * The values a formula puts into a query that already brings its own in `inner`, and that it wraps: its
 * placeholders go after. `params` gives the whole list, when everything has been written.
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
      assertParamCount(dialect, position);
      const param: QueryParam = { name: `p${position}`, type, value } as QueryParam;
      own.push(param);
      const typed = parameterTypeKey(type, value) !== undefined;
      return placeholder(dialect, position, param, { typed });
    },
    // With `?` placeholders, the order of the list is that of the text: those of the formulas go
    // first.
    params: () =>
      dialect.parameters.style === "positional" ? [...own, ...inner] : [...inner, ...own],
  };
}

/** A calculated column: one formula per row, already expanded. */
export interface FormulaColumn {
  readonly name: string;
  readonly formula: FormulaNode;
}

export interface FormulaSourceRequest {
  /** Remove repeated inputs after access checks, before evaluating date profile formulas. */
  readonly distinctInputs?: true | undefined;
  /**
   * All the columns the source query really delivers, also the hidden ones, with the type the source said
   * on reading it. Not those the dataset declares: with them it is decided whether the access policy can
   * be applied, and a type that it is not would let through one that cannot.
   */
  readonly columns: readonly SourceColumnRef[];
  /** Those the question uses as is: keys, filters and fields. */
  readonly keep: readonly string[];
  readonly calculated: readonly FormulaColumn[];
  /** The summaries of a grouping of the plan (`planFormulas`). */
  readonly summaries: readonly FormulaCallNode[];
  /** What the check delivered, of all these formulas. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  /** What each `datetime` column brings. One that is missing cannot be used in a calculation. */
  readonly datetimes: Readonly<Record<string, FormulaDatetime>>;
  readonly settings: FormulaSettings;
  readonly timezone: string;
  readonly variable?: (name: string) => FormulaValue;
  /** Whether the response has to respect the order of the query. */
  readonly keepOrder: boolean;
}

export interface FormulaSource {
  readonly source: CompiledQuery;
  /**
   * What is left to apply over `source`: the row policy has already been checked and is already
   * inside.
   */
  readonly access: AccessDecision | null;
  /** The calculated columns, in their order. */
  readonly calculated: readonly SourceColumnRef[];
  /** The summaries, in their order. */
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
  // From here on the policy is only written: this is the only time it is checked.
  if (access !== null) openAccessGate(access, request.columns);
  const hidden = new Set(access?.hidden ?? []);
  const masked = new Set(access?.masked ?? []);
  const known = new Map(
    request.columns.filter(({ name }) => !hidden.has(name)).map((column) => [column.name, column]),
  );
  const columnOf = (name: string): SourceColumnRef => {
    const column = known.get(name);
    // A hidden one is treated the same as one that is not there: not even its name is confirmed.
    if (column === undefined) {
      throw new AppError("validation_failed", "The formula names a column that does not exist", {
        details: { reason: "unknown_name", name },
      });
    }
    return column;
  };
  /** Whether a formula names a sensitive column, anywhere. */
  const touchesMasked = (formula: FormulaNode) =>
    namesIn(formula).columns.filter(({ name }) => masked.has(columnOf(name).name)).length > 0;

  // The columns being read, with a name of their own: `c3`, already as the connector would deliver
  // them, to calculate; `p2`, as is, for the outer layer, which reads them on its own.
  const inside = new Map<string, string>();
  const read = (prefix: "c" | "p", column: SourceColumnRef): string => {
    const quoted = `d.${quoteIdentifier(dialect, column.name)}`;
    const asItIs = prefix === "p" || source.clean?.has(column.name) === true;
    const text = asItIs ? quoted : columnValueSql(dialect, column.type, quoted);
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
  const clean = new Set<string>();
  /** What a formula gives over clean values is clean too. */
  const made = (name: string, value: SqlFragment) => {
    outputs.push({ name, value });
    clean.add(name);
  };
  const kept = new Set(request.keep);
  for (const name of kept) {
    const column = columnOf(name);
    if (masked.has(name)) continue;
    outputs.push({ name, value: [read("p", column)] });
    if (source.clean?.has(name)) clean.add(name);
  }

  const nowMasked = new Set(masked);
  const visible = new Set(known.keys());
  const calculated = request.calculated.map(({ name, formula }): SourceColumnRef => {
    if (visible.has(name)) {
      throw new AppError("internal", "A calculated column has the name of another column");
    }
    visible.add(name);
    // If it is called like a hidden one, from here that name is its own: the hidden one does not come
    // out of this query.
    nowMasked.delete(name);
    const kind = request.kinds.get(formula);
    if (!kind) throw new AppError("internal", "The formula was not checked before writing it");
    if (touchesMasked(formula)) nowMasked.add(name);
    else made(name, formulaSql(formula, options));
    // A whole calculation is done in decimal: it may not fit in the source's integer.
    return { name, type: kind.type === "integer" ? "decimal" : kind.type };
  });

  // A name no one else uses.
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
    made(name, value);
    return { agg: aggregate, column: { name, type } };
  });

  // ── The text ──

  const rows = access === null ? source : accessibleRows(source, dialect, access);
  const limited = rows !== source;
  const { head, body, tail } = asSubquery(rows.sql, dialect, limited || request.keepOrder);
  const inner = limited ? barrier.replaceAll("{0}", () => body) : body;

  const { write, params } = formulaValues(dialect, rows.params);
  const selected = outputs.map(
    ({ name, value }) => `${writeFragment(value, write)} AS ${quoteIdentifier(dialect, name)}`,
  );
  // Without columns to read (only rows are counted), each layer still needs one.
  const columns = [...inside].map(([text, name]) => `${text} AS ${name}`);
  if (columns.length === 0) columns.push("1 AS c0");
  if (selected.length === 0) selected.push("1 AS one");
  return {
    source: {
      sql:
        `${head}SELECT ${selected.join(", ")}\nFROM (\nSELECT ${request.distinctInputs ? "DISTINCT " : ""}${columns.join(", ")}\n` +
        `FROM (\n${inner}\n) AS d\n) AS f${tail}`,
      params: params(),
      clean,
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
