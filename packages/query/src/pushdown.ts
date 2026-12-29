/**
 * El SQL que agrupa, filtra, ordena y corta en la fuente (ADR 0226). Envuelve la consulta ya
 * armada de un dataset, sin leerla ni cambiarla:
 *
 *   select <claves>, <cuentas> from (select <columnas> from (<consulta>) as d where <filtros>)
 *
 * Lo que entra a la consulta escrita aquí:
 * - Nombres de columnas, siempre citados por el dialecto (`quoteIdentifier`). Por fuera de la capa
 *   que los nombra, todo lleva un nombre propio (`k0`, `v0`, `m0`), así ninguna columna choca.
 * - Valores, siempre como parámetros, después de los de la consulta.
 * - La decisión de acceso de quien pide (ADR 0032), antes de agrupar: las filas que no le tocan no
 *   entran en ninguna cuenta, una columna vacía no se lee y una oculta no se puede nombrar.
 *
 * Cada valor se lee como lo entregaría el conector: un `NaN`, un infinito, un `null` de JSON o una
 * fecha fuera de los años 0001 a 9999 es nulo, y el texto se compara letra por letra
 * (`dialect.grouping`).
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  columnValueSql,
  comparedSql,
  dateBoundsSql,
  parameterTypeKey,
  placeholder,
  type QueryParam,
  quoteIdentifier,
  type SqlDialect,
} from "@mixto/connectors";
import { type AccessDecision, AppError } from "@mixto/core";
import { COMPARABLE } from "./access";
import { assertParamCount, type CompiledQuery, maxParamsOf } from "./compile";
import { type SourceShapeCause, shapeError } from "./shape";
import type { PushdownFormulas } from "./source-formulas";
import { dialectProfile, lex } from "./template";

/** Una columna del resultado del dataset, como la recibe quien pide. */
export interface SourceColumnRef {
  readonly name: string;
  readonly type: CommonType;
  /**
   * La consulta de origen ya la entrega como el conector: se nombra tal cual. Leerla otra vez da lo
   * mismo, y en una fuente que copia la expresión en cada lugar que la nombra se paga por fila.
   */
  readonly clean?: true;
}

/** Un valor con el tipo con que viaja a la fuente. */
export interface SourceValue {
  readonly type: CommonType;
  readonly value: CommonValue;
}

/** Una condición sobre las columnas del resultado, con sus valores ya revisados. */
export type SourceCondition =
  | { readonly kind: "all" | "any"; readonly of: readonly SourceCondition[] }
  | { readonly kind: "not"; readonly of: SourceCondition }
  | { readonly kind: "null"; readonly column: SourceColumnRef; readonly negated: boolean }
  | {
      readonly kind: "compare";
      readonly column: SourceColumnRef;
      readonly op: "=" | "<" | "<=" | ">" | ">=";
      readonly to: SourceValue;
    }
  | {
      readonly kind: "in";
      readonly column: SourceColumnRef;
      readonly values: readonly SourceValue[];
    };

/** Una cuenta por grupo. `column` es `null` solo para contar filas. */
export interface SourceMeasure {
  readonly agg: "count_rows" | "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
  readonly column: SourceColumnRef | null;
}

/** Por qué salida se ordena: la posición de una clave o de una medida. */
export interface SourceOrder {
  readonly output: "key" | "measure" | "field";
  readonly index: number;
  readonly direction: "asc" | "desc";
}

/**
 * Lo que se le pide a la fuente sobre la consulta del dataset. Es solo datos: entra en la llave
 * de la caché tal como está.
 */
export interface PushdownQuery {
  readonly filters: readonly SourceCondition[];
  readonly select:
    | { readonly kind: "rows"; readonly fields: readonly SourceColumnRef[] }
    | {
        readonly kind: "groups";
        readonly keys: readonly SourceColumnRef[];
        readonly measures: readonly SourceMeasure[];
      };
  /** El orden, pedido solo cuando hay que cortar en la fuente. */
  readonly order?: readonly SourceOrder[] | undefined;
  /**
   * Los primeros `top` según `order`. Suma al final de cada fila cuántas había antes de cortar.
   */
  readonly top?: number | undefined;
  /**
   * `order` es todo el orden pedido: un empate se rompe por el orden de llegada, como en el motor
   * de forma, y salen exactamente `top`. Si no, salen además todos los que empaten con el último
   * y decide el motor.
   */
  readonly orderComplete?: boolean | undefined;
  /** Los grupos que quedan fuera de la cuenta (la fila del resto): sus claves y sus valores. */
  readonly exclude?:
    | {
        readonly keys: readonly SourceColumnRef[];
        readonly values: readonly (readonly SourceValue[])[];
      }
    | undefined;
  /**
   * Agrupando, cuántas filas tiene que haber detrás de lo que se entrega (`ShapeMinimum`, ADR 0271).
   * Se aplica antes de ordenar y de cortar, como en el motor de forma.
   */
  readonly minimum?:
    | {
        readonly rows: number;
        /** Las medidas que van en nulo si salen de menos valores, por su posición. */
        readonly values: readonly number[];
        /** Con una medida que no se puede dar, no sale el grupo entero. */
        readonly whole: boolean;
        /**
         * En vez de los grupos, una sola fila con lo que falta: cuántos no salen y, por cada una de
         * `values`, a cuántos de los que salen les falta esa medida.
         */
        readonly countsBelow?: true | undefined;
      }
    | undefined;
  /** Devolver en el orden en que la consulta entrega las filas. */
  readonly keepOrder: boolean;
  /**
   * Las columnas del resultado que son números aproximados. Las políticas de fila no traen tipo,
   * y una fuente que los redondea al escribirlos (`textRoundsFloats`) no las puede aplicar aquí.
   */
  readonly floats?: readonly string[] | undefined;
  /** Lo que piden las fórmulas de un widget: las escribe `compileShapeQuery`, no `compilePushdown`. */
  readonly formulas?: PushdownFormulas | undefined;
}

// ── El error ───────────────────────────────────────────────────────────────────────────

/** El resultado venía cortado y no se pudo calcular en la fuente. */
export function cannotShapeInSource(cause: SourceShapeCause): AppError {
  return shapeError("truncated_input", { cause });
}

// ── La consulta de origen ──────────────────────────────────────────────────────────────

/** El punto y coma final, con lo que lo siga, fuera: dentro de un paréntesis no puede ir. */
export function withoutSeparator(sql: string, dialect: SqlDialect): string {
  const { hidden } = lex(sql, dialect, dialectProfile(dialect));
  let end = sql.length;
  let range = hidden.length - 2;
  while (end > 0) {
    const start = hidden[range];
    const stop = hidden[range + 1];
    // Un comentario o un texto que termina aquí. Un texto no puede ir después del último `;`.
    if (start !== undefined && stop !== undefined && stop >= end) {
      const opening = sql.slice(start, start + 2);
      if (opening !== "--" && opening !== "/*" && !opening.startsWith("#")) return sql;
      end = Math.min(end, start);
      range -= 2;
      continue;
    }
    const last = sql[end - 1] ?? "";
    if (/\s/.test(last)) end -= 1;
    else if (last === ";") return withoutSeparator(sql.slice(0, end - 1), dialect);
    else return sql;
  }
  return sql;
}

/** El mismo texto sin los textos citados ni los comentarios, con cada cosa en su lugar. */
function visibleCode(
  sql: string,
  dialect: SqlDialect,
  reading?: { readonly executableComments: boolean },
): string {
  const { hidden } = lex(sql, dialect, { ...dialectProfile(dialect), ...reading });
  let code = "";
  let copied = 0;
  for (let at = 0; at + 1 < hidden.length; at += 2) {
    const start = hidden[at] ?? 0;
    const end = hidden[at + 1] ?? start;
    code += sql.slice(copied, start) + " ".repeat(end - start);
    copied = end;
  }
  return code + sql.slice(copied);
}

/** Con una de estas palabras abre un paréntesis que es una consulta, no una función. */
const OPENS_QUERY: ReadonlySet<string> = new Set(["select", "with", "values", "table"]);

/**
 * Si el texto de la consulta pide un orden para sus filas: un `order by` suyo o de una consulta
 * que lleva dentro. El de una ventana o el de una función que junta valores no ordena filas.
 */
export function asksForOrder(sql: string, dialect: SqlDialect): boolean {
  // Por cada paréntesis abierto, si es una consulta; `null` mientras no se lee su primera palabra.
  const open: (boolean | null)[] = [];
  let previous = "";
  // Un `/*! ... */` la fuente lo puede ejecutar: se lee como consulta.
  const code = visibleCode(sql, dialect, { executableComments: true });
  for (const [token] of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    if (token === ")") open.pop();
    const word = token === "(" || token === ")" ? "" : token.toLowerCase();
    if (open.at(-1) === null) open[open.length - 1] = token === "(" || OPENS_QUERY.has(word);
    if (token === "(") open.push(null);
    if (word === "by" && previous === "order" && open.at(-1) !== false) return true;
    previous = word;
  }
  return false;
}

/**
 * Cuántas consultas quedan una dentro de otra en el texto, sin contar la de afuera. Lo que un `with`
 * nombra se cuenta donde está escrito, no donde se usa: si por eso la fuente cuenta más, la rechaza ella.
 */
export function nestedSelectsIn(sql: string, dialect: SqlDialect): number {
  // Por cada paréntesis abierto, si es una consulta; `null` mientras no se lee su primera palabra.
  const open: (boolean | null)[] = [];
  let depth = 0;
  let deepest = 0;
  const code = visibleCode(sql, dialect, { executableComments: true });
  for (const [token] of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    if (token === ")") {
      if (open.pop() === true) depth -= 1;
      continue;
    }
    if (open.at(-1) === null) {
      const query = OPENS_QUERY.has(token.toLowerCase());
      open[open.length - 1] = query;
      if (query) {
        depth += 1;
        deepest = Math.max(deepest, depth);
      }
    }
    if (token === "(") open.push(null);
  }
  return deepest;
}

/** Con una de estas palabras fuera de paréntesis, el orden cambia qué filas salen. */
const ORDER_PICKS_ROWS: ReadonlySet<string> = new Set(["limit", "offset", "fetch", "top"]);

/**
 * La consulta sin su `order by` final, cuando quitarlo no cambia qué filas entrega: ordenar
 * millones de filas para después agruparlas cuesta varias veces lo que cuesta agruparlas. Ante la
 * duda (un tope, `distinct on`, un parámetro o un paréntesis en el orden) queda como está: una
 * función escrita en el orden puede multiplicar las filas (`unnest`).
 */
export function withoutOrder(sql: string, dialect: SqlDialect): string {
  const code = visibleCode(sql, dialect);
  let depth = 0;
  let previous: { word: string; at: number } | null = null;
  let cut = -1;
  for (const match of code.matchAll(/[()]|[\p{L}\p{N}_$]+/gu)) {
    const token = match[0];
    if (token === "(" || token === ")") {
      depth += token === "(" ? 1 : -1;
      previous = null;
      continue;
    }
    if (depth !== 0) continue;
    const word = token.toLowerCase();
    if (ORDER_PICKS_ROWS.has(word) || (word === "on" && previous?.word === "distinct")) return sql;
    if (word === "by" && previous?.word === "order") cut = previous.at;
    previous = { word, at: match.index };
  }
  const { parameters } = dialect;
  const mark =
    parameters.style === "positional" ? "?" : "prefix" in parameters ? parameters.prefix : "";
  if (cut === -1 || depth !== 0) return sql;
  const tail = code.slice(cut);
  if (tail.includes("(") || (mark !== "" && tail.includes(mark))) return sql;
  return sql.slice(0, cut);
}

/** Una consulta lista para ir dentro de otra, y lo suyo que tiene que quedar afuera. */
export interface Subquery {
  /** Va antes del `SELECT` de más afuera: el `with` de la consulta, donde no puede ir adentro. */
  readonly head: string;
  readonly body: string;
  /** Va al final de todo: su `option (…)`. */
  readonly tail: string;
}

/** Las palabras y los signos que no están dentro de ningún paréntesis, con su lugar. */
function topLevel(code: string): { readonly word: string; readonly at: number }[] {
  const found: { word: string; at: number }[] = [];
  let depth = 0;
  for (const match of code.matchAll(/[(),]|[\p{L}\p{N}_$#@]+/gu)) {
    const word = match[0].toLowerCase();
    if (word === ")") depth -= 1;
    if (depth === 0) found.push({ word, at: match.index });
    if (word === "(") depth += 1;
  }
  return found;
}

/** Dónde empieza lo que sigue a un `with`: después del último paréntesis que no lleva coma. */
function afterWith(words: ReturnType<typeof topLevel>): number {
  if (words[0]?.word !== "with") return 0;
  for (let i = 1; i < words.length; i += 1) {
    const next = words[i + 1];
    // `with a (x) as (…), b as (…) select`: un paréntesis que cierra y no le sigue nada de la lista.
    if (words[i]?.word === ")" && next !== undefined && next.word !== "," && next.word !== "as") {
      return next.at;
    }
  }
  return 0;
}

const JOINS_QUERIES: ReadonlySet<string> = new Set(["union", "except", "intersect"]);

/**
 * La consulta del autor para ir dentro de otra. Con `keepOrder`, su orden queda escrito; sin él, se quita
 * si quitarlo no cambia qué filas entrega (`withoutOrder`).
 */
export function asSubquery(sql: string, dialect: SqlDialect, keepOrder: boolean): Subquery {
  const separated = withoutSeparator(sql, dialect);
  if (dialect.grouping?.plainSubqueries !== true) {
    const body = keepOrder ? separated : withoutOrder(separated, dialect);
    return { head: "", body, tail: "" };
  }
  const words = topLevel(visibleCode(separated, dialect));
  const start = afterWith(words);
  // `option` es una palabra reservada: sin comillas y seguida de un paréntesis, es la cláusula.
  const hint = words.findLastIndex(
    ({ word }, i) => word === "option" && words[i + 1]?.word === "(",
  );
  const end = hint === -1 ? separated.length : (words[hint]?.at ?? separated.length);
  const main = separated.slice(start, end);
  const body = keepOrder ? main : withoutOrder(main, dialect);
  return {
    head: separated.slice(0, start),
    body: withOffset(body, dialect),
    // El salto: un comentario `--` al final de la consulta no se lo lleva.
    tail: hint === -1 ? "" : `\n${separated.slice(end)}`,
  };
}

/** Un `order by` que no corta filas, con un corte que las deja todas. */
function withOffset(sql: string, dialect: SqlDialect): string {
  const words = topLevel(visibleCode(sql, dialect));
  const order = words.findLastIndex(
    ({ word }, i) => word === "order" && words[i + 1]?.word === "by",
  );
  if (order === -1) return sql;
  const after = words.slice(order).map(({ word }) => word);
  const cuts = after.some(
    (word, i) => word === "offset" && after.slice(i + 1).some((one) => /^rows?$/.test(one)),
  );
  // Un `top` corta las filas de su `select`, no las de una unión.
  const before = words.slice(0, order).map(({ word }) => word);
  const joins = before.some((word) => JOINS_QUERIES.has(word));
  if (cuts || (!joins && before.includes("top"))) return sql;
  return `${sql}\nOFFSET 0 ROWS`;
}

// ── El texto ───────────────────────────────────────────────────────────────────────────

interface Access {
  readonly masked: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
}

class Writer {
  private readonly params: QueryParam[];

  constructor(
    readonly dialect: SqlDialect,
    private readonly access: Access,
    inner: readonly QueryParam[],
    /** Cómo se llama la consulta de la que salen las columnas. */
    private readonly source = "d",
  ) {
    this.params = [...inner];
  }

  get values(): readonly QueryParam[] {
    return this.params;
  }

  /** Si le llega vacía a quien pide: entonces no se lee. Una columna oculta no existe. */
  isMasked(column: SourceColumnRef): boolean {
    if (this.access.hidden.has(column.name)) {
      throw shapeError("unknown_field", { field: column.name });
    }
    return this.access.masked.has(column.name);
  }

  /** Si la fuente no escribe este número como el conector: no se compara ni se suma ahí. */
  rounds(column: SourceColumnRef): boolean {
    return column.type === "float" && this.dialect.grouping?.textRoundsFloats === true;
  }

  /** El valor de una columna que quien pide puede ver. */
  value(column: SourceColumnRef): string {
    // Una columna que llega vacía no se compara ni se cuenta: quien llama la aparta antes.
    if (this.isMasked(column)) throw shapeError("field_masked", { field: column.name });
    return this.read(column);
  }

  /**
   * El valor que una política de fila compara. Un número se lee por su texto, como en la puerta:
   * no toda columna que el conector entrega como número se puede restar o comparar con uno (un
   * `oid` no). `NaN` e infinito no son iguales a ningún valor permitido, que siempre es finito.
   */
  private compared(column: SourceColumnRef): string {
    if (column.type !== "decimal" || this.dialect.grouping?.plainValues === true) {
      return this.read(column);
    }
    const type = this.dialect.parameterTypes?.decimal ?? "decimal";
    return `CAST(${columnValueSql(this.dialect, "text", this.quoted(column))} AS ${type})`;
  }

  /** El valor de la columna como lo entregaría el conector. No mira permisos. */
  private read(column: SourceColumnRef): string {
    const quoted = this.quoted(column);
    return column.clean === true ? quoted : columnValueSql(this.dialect, column.type, quoted);
  }

  private quoted(column: SourceColumnRef): string {
    return `${this.source}.${quoteIdentifier(this.dialect, column.name)}`;
  }

  /** Una marca con su valor, escrita para compararla con una columna de su tipo (`comparedSql`). */
  comparedParam(value: SourceValue): string {
    return comparedSql(this.dialect, value.type, this.param(value));
  }

  /** Una marca con su valor, después de los de la consulta. */
  param({ type, value }: SourceValue): string {
    const position = this.params.length + 1;
    assertParamCount(this.dialect, position);
    const param: QueryParam = { name: `p${position}`, type, value } as QueryParam;
    this.params.push(param);
    const typed = parameterTypeKey(type, value) !== undefined;
    return placeholder(this.dialect, position, param, { typed });
  }

  /**
   * `policy` es una política de fila: la pone el espacio, no quien pide, y vale también sobre una
   * columna que a quien pide le llega vacía o no ve.
   *
   * Lo que devuelve va en un `WHERE`, donde nulo es lo mismo que falso: una comparación se escribe tal
   * cual, y la fuente sabe cuántas filas deja y qué índice sirve. Dentro de un `not` no es lo mismo: ahí
   * (`negated`) cada comparación se vuelve cierta o falsa antes de darla vuelta.
   */
  condition(
    node: SourceCondition,
    from: "request" | "policy" = "request",
    negated = false,
  ): string {
    const value = (column: SourceColumnRef) =>
      from === "policy" ? this.compared(column) : this.value(column);
    const test = (comparison: string) => (negated ? this.test(comparison) : `(${comparison})`);
    switch (node.kind) {
      case "all":
      case "any": {
        if (node.of.length === 0) return node.kind === "all" ? "1 = 1" : "1 = 0";
        const joined = node.of.map((one) => this.condition(one, from, negated));
        return `(${joined.join(node.kind === "all" ? " AND " : " OR ")})`;
      }
      case "not":
        return `NOT ${this.condition(node.of, from, true)}`;
      case "null":
        return `(${value(node.column)}) IS ${node.negated ? "NOT " : ""}NULL`;
      case "compare": {
        this.comparable(node.column, [node.to]);
        const { column, op, to } = node;
        const dated = from === "request" ? this.plainDate(column) : null;
        if (dated === null) {
          const written = comparedSql(this.dialect, column.type, `(${value(column)})`);
          return test(`${written} ${op} ${this.comparedParam(to)}`);
        }
        // Una fecha fuera de los años que el conector entrega es nula: no cumple ninguna.
        const compared = `${dated.quoted} ${op} ${this.param(to)}`;
        if (op === "=" || this.dialect.grouping?.plainValues === true) return test(compared);
        const bound = op.startsWith("<") ? `>= ${dated.first}` : `<= ${dated.last}`;
        return test(`${compared} AND ${dated.quoted} ${bound}`);
      }
      case "in": {
        if (node.values.length === 0) return "1 = 0";
        this.comparable(node.column, node.values);
        const dated = from === "request" ? this.plainDate(node.column) : null;
        const column =
          dated?.quoted ?? comparedSql(this.dialect, node.column.type, `(${value(node.column)})`);
        return test(`${column} IN (${node.values.map((v) => this.comparedParam(v)).join(", ")})`);
      }
    }
  }

  /**
   * Una columna de fecha para compararla sin envolverla, que es como la fuente usa su índice y lo que
   * sabe de sus valores. `null` si no es una fecha, o si ya viene limpia y no hay límites que mirar.
   */
  private plainDate(
    column: SourceColumnRef,
  ): { readonly quoted: string; readonly first: string; readonly last: string } | null {
    if (column.clean === true || (column.type !== "date" && column.type !== "datetime"))
      return null;
    if (this.isMasked(column)) throw shapeError("field_masked", { field: column.name });
    return { quoted: this.quoted(column), ...dateBoundsSql(this.dialect, column.type) };
  }

  private comparable(column: SourceColumnRef, values: readonly SourceValue[]): void {
    const fraction = ({ type, value }: SourceValue) =>
      type === "datetime" && typeof value === "string" && /\.\d*[1-9]/.test(value);
    const clock = this.dialect.grouping?.roundsClock === true && values.some(fraction);
    if (this.rounds(column) || clock) throw cannotShapeInSource("filter_not_in_source");
  }

  /**
   * Lo que deja fuera los grupos ya contados. Con una clave, una lista. Con más, o si la clave no se
   * compara tal cual (`distinctText`: con diez textos, seis veces más lento), un `left join` por
   * cada combinación de claves nulas y quedarse con lo que no calzó: la fuente lo resuelve con un hash,
   * y comparar cada fila contra cada grupo costaría filas × límite. No es un `not exists`: MariaDB
   * recuerda lo que dio una subconsulta para cada valor de la columna de afuera y lo busca con el orden
   * de esa columna, así que «ab» recibía la respuesta de «AB» (ADR 0267).
   *
   * Se escribe en dos tiempos porque los valores se numeran en el orden del texto: primero los
   * `joins`, y `conditions` se llama recién después de escribir las demás condiciones.
   */
  without({ keys, values }: NonNullable<PushdownQuery["exclude"]>): {
    readonly joins: readonly string[];
    readonly conditions: () => readonly string[];
  } {
    if (values.length === 0) return { joins: [], conditions: () => [] };
    // Una clave que llega vacía es la misma en todos los grupos: no distingue ninguno.
    const told = keys.flatMap((column, at) => (this.isMasked(column) ? [] : [{ column, at }]));
    const [only, ...more] = told;
    if (only === undefined) return { joins: [], conditions: () => ["1 = 0"] };
    // Donde comparar pide escribir algo más que la columna, una lista lo calcula una vez por cada valor.
    const plain = comparedSql(this.dialect, only.column.type, "") === "";
    if (more.length === 0 && plain) {
      const listed = values.flatMap((group) => group[only.at] ?? []);
      const of: SourceCondition[] = [
        { kind: "in", column: only.column, values: listed.filter((one) => one.value !== null) },
      ];
      if (listed.some((one) => one.value === null)) {
        of.push({ kind: "null", column: only.column, negated: false });
      }
      const outside: SourceCondition = { kind: "not", of: { kind: "any", of } };
      return { joins: [], conditions: () => [this.condition(outside)] };
    }
    const byNulls = new Map<string, (readonly SourceValue[])[]>();
    for (const group of values) {
      const nulls = told.map(({ at }) => (group[at]?.value === null ? "1" : "0")).join("");
      const same = byNulls.get(nulls);
      if (same === undefined) byNulls.set(nulls, [group]);
      else same.push(group);
    }
    const joins: string[] = [];
    const conditions: string[] = [];
    for (const [nulls, groups] of byNulls) {
      const empty = told
        .filter((_, i) => nulls[i] === "1")
        .map(({ column }) => `(${this.value(column)}) IS NULL`);
      const compared = told.filter((_, i) => nulls[i] === "0");
      for (const { column, at } of compared) {
        this.comparable(
          column,
          groups.flatMap((group) => group[at] ?? []),
        );
      }
      if (compared.length === 0) {
        conditions.push(`NOT (${empty.join(" AND ")})`);
        continue;
      }
      // Una tabla de valores escrita con `union all`: no todas las fuentes aceptan `values`
      // como subconsulta, ni nombrar sus columnas desde fuera.
      const rows = groups.map((group, row) => {
        const cells = compared.flatMap(({ at }) => group[at] ?? []);
        const named = cells.map((cell, i) => `${this.param(cell)}${row === 0 ? ` AS c${i}` : ""}`);
        return `SELECT ${named.join(", ")}`;
      });
      const name = `q${joins.length}`;
      const same = (type: CommonType, written: string) => comparedSql(this.dialect, type, written);
      const equal = compared.map(
        ({ column: { type }, column }, i) =>
          `${same(type, `${name}.c${i}`)} = ${same(type, this.value(column))}`,
      );
      joins.push(
        `LEFT JOIN (${rows.join(" UNION ALL ")}) AS ${name} ON ${[...equal, ...empty].join(" AND ")}`,
      );
      // Ningún valor comparado es nulo: si lo es, la fila no calzó con ningún grupo.
      conditions.push(`${name}.c0 IS NULL`);
    }
    return { joins, conditions: () => conditions };
  }

  /**
   * Falsa, y no nula, con un valor nulo: así `NOT` la da vuelta bien. El valor se escribe una sola
   * vez, que con millones de filas leer un texto letra por letra dos veces se nota.
   */
  private test(comparison: string): string {
    return `CASE WHEN ${comparison} THEN 1 ELSE 0 END = 1`;
  }
}

/** La condición de las políticas de fila de quien pide. */
function accessConditions(access: AccessDecision): SourceCondition[] {
  if (access.rows.kind === "all") return [];
  if (access.rows.kind === "none") return [{ kind: "any", of: [] }];
  return access.rows.filters.map((filter): SourceCondition => {
    const type: CommonType = filter.type === "text" ? "text" : "decimal";
    return {
      kind: "in",
      column: { name: filter.column, type },
      values: filter.values.map((value) => ({ type, value })),
    };
  });
}

/**
 * Las condiciones de `filters` sobre las columnas de `from`, para un `WHERE`, con sus valores después de
 * los que ya hay en `params`. No sabe de permisos: quien la llama compara solo columnas que puede leer.
 */
export function conditionsSql(
  filters: readonly SourceCondition[],
  from: string,
  params: QueryParam[],
  dialect: SqlDialect,
): string {
  const writer = new Writer(dialect, { masked: new Set(), hidden: new Set() }, params, from);
  const written = filters.map((node) => writer.condition(node)).join(" AND ");
  params.push(...writer.values.slice(params.length));
  return written;
}

/** La consulta del autor entera, con su orden y una condición: las filas salen como sin ella. */
const rowsWhere = (source: CompiledQuery, dialect: SqlDialect, condition: string): string => {
  const { head, body, tail } = asSubquery(source.sql, dialect, true);
  return `${head}SELECT d.*\nFROM (\n${body}\n) AS d\nWHERE ${condition}${tail}`;
};

/**
 * Las filas que le tocan a quien pide y que cumplen `filters`, sin nada más. Todas, si ninguna política
 * las limita y no hay filtros.
 */
export function accessibleRows(
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
  filters: readonly SourceCondition[] = [],
): CompiledQuery {
  const writer = new Writer(
    dialect,
    { masked: new Set(access?.masked ?? []), hidden: new Set(access?.hidden ?? []) },
    source.params,
  );
  const conditions = [
    ...(access === null ? [] : accessConditions(access)).map((node) =>
      writer.condition(node, "policy"),
    ),
    ...filters.map((node) => writer.condition(node)),
  ];
  if (conditions.length === 0) return source;
  return {
    sql: rowsWhere(source, dialect, conditions.join(" AND ")),
    params: writer.values,
  };
}

// ── La política de fila en la primera lectura ──────────────────────────────────────────

/** La consulta del dataset con las políticas de fila de quien pide puestas en la fuente. */
export interface RowPrefilter {
  /** La consulta del dataset sin ninguna fila: solo dice qué columnas trae. */
  readonly probe: CompiledQuery;
  /** La consulta filtrada, o `null` si con estas columnas no se puede escribir igual. */
  narrow(columns: readonly ColumnInfo[]): CompiledQuery | null;
}

/**
 * Para que no viajen a la app las filas que quien pide no recibe (ADR 0226). No reemplaza a la
 * puerta de acceso, que vuelve a mirar cada fila que llega: solo ahorra lo que la puerta iba a
 * descartar. `null` si no hay nada que filtrar o la fuente no lo sabe escribir.
 */
export function rowPrefilter(
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision,
): RowPrefilter | null {
  if (dialect.grouping === undefined || dialect.parameters.style === "inline") return null;
  if (access.rows.kind !== "filtered") return null;
  // Donde filtrar por fuera pierde el orden que pide la consulta, filtra la puerta.
  if (dialect.grouping.filteringLosesOrder && asksForOrder(source.sql, dialect)) return null;
  const { filters } = access.rows;
  const values = filters.reduce((sum, filter) => sum + filter.values.length, 0);
  if (source.params.length + values > maxParamsOf(dialect)) return null;
  return {
    probe: { sql: rowsWhere(source, dialect, "1 = 0"), params: source.params },
    narrow(columns) {
      // Una columna que falta, repetida o de otro tipo queda para la puerta, que la explica.
      const writable = filters.every((filter) => {
        const found = columns.filter((column) => column.name === filter.column);
        return found.length === 1 && COMPARABLE[filter.type].includes(found[0]?.type ?? "binary");
      });
      if (!writable) return null;
      return accessibleRows(source, dialect, access);
    },
  };
}

/**
 * Las columnas que trae cada fila de la respuesta, en este orden:
 * - `rows`: una por campo de `fields`.
 * - `groups`: una por clave; por cada medida, una, salvo `avg`, que trae su suma y su cuenta.
 * - Con `top`, al final, cuántas filas había antes de cortar.
 *
 * Una clave o un campo que le llega vacío a quien pide sale como nulo sin leerlo.
 */
export function compilePushdown(
  query: PushdownQuery,
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
): CompiledQuery {
  const compiled = writePushdown(query, source, dialect, access);
  // Con el texto terminado: lo que ponen la consulta del autor, las fórmulas y las capas de aquí.
  const { nestedSelects } = dialect;
  if (nestedSelects !== undefined && nestedSelectsIn(compiled.sql, dialect) > nestedSelects) {
    throw cannotShapeInSource("too_nested");
  }
  return compiled;
}

/** Una política sobre un número que la fuente redondea dejaría otras filas que el motor. */
export function assertPoliciesFit(
  { floats }: Pick<PushdownQuery, "floats">,
  dialect: SqlDialect,
  access: AccessDecision | null,
): void {
  const policies = access?.rows.kind === "filtered" ? access.rows.filters : [];
  if (dialect.grouping?.textRoundsFloats && policies.some((p) => floats?.includes(p.column))) {
    throw cannotShapeInSource("filter_not_in_source");
  }
}

function writePushdown(
  query: PushdownQuery,
  source: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
): CompiledQuery {
  if (dialect.grouping === undefined || dialect.parameters.style === "inline") {
    throw cannotShapeInSource("source_cannot_group");
  }
  if (query.formulas !== undefined) {
    throw new AppError("internal", "The formulas of this query were not written");
  }
  assertPoliciesFit(query, dialect, access);
  const writer = new Writer(
    dialect,
    { masked: new Set(access?.masked ?? []), hidden: new Set(access?.hidden ?? []) },
    source.params,
  );
  const { select, keepOrder } = query;
  // Numerar las filas no sigue el orden de la consulta en todas las fuentes: ahí, una respuesta
  // que depende de ese orden no se puede dar. Sin orden pedido, cualquiera vale.
  if (keepOrder && dialect.grouping.losesQueryOrder && asksForOrder(source.sql, dialect)) {
    throw cannotShapeInSource("query_order_not_kept");
  }
  // El orden de la consulta solo importa cuando la respuesta lo tiene que respetar.
  const { head, body: inner, tail } = asSubquery(source.sql, dialect, keepOrder);
  const { countFunction: count = "COUNT", rowNumberOrder, integerTotals } = dialect.grouping;
  const ordering = rowNumberOrder === undefined ? "" : `ORDER BY ${rowNumberOrder}`;

  // La capa que nombra las columnas del autor. Los valores de sus marcas van después de `FROM`,
  // en el `WHERE`: también en un dialecto de marcas `?`, el orden de la lista es el del texto.
  const keys = select.kind === "rows" ? select.fields : select.keys;
  const emptyKey = keys.map((column) => writer.isMasked(column));
  const measures = select.kind === "groups" ? select.measures : [];
  const emptyMeasure = measures.map(
    (measure) => measure.column !== null && writer.isMasked(measure.column),
  );
  const inside: string[] = [];
  keys.forEach((column, at) => {
    if (!emptyKey[at]) inside.push(`${writer.value(column)} AS k${at}`);
    // Al agrupar, una clave vacía se escribe recién afuera: no separa ningún grupo.
    else if (select.kind === "rows") inside.push(`NULL AS k${at}`);
  });
  measures.forEach((measure, at) => {
    // Sumar sería sobre el valor sin redondear; y el menor o el mayor, MySQL los devuelve con
    // más cifras que la columna, que no son las que ve el motor.
    const computes = ["sum", "avg", "min", "max"].includes(measure.agg);
    if (computes && measure.column !== null && !emptyMeasure[at] && writer.rounds(measure.column)) {
      throw cannotShapeInSource("measure_not_in_source");
    }
    if (measure.column !== null && !emptyMeasure[at]) {
      inside.push(`${writer.value(measure.column)} AS v${at}`);
    }
  });
  if (keepOrder) inside.push(`ROW_NUMBER() OVER (${ordering}) AS n`);
  // Sin columnas que leer (solo se cuentan filas), la capa igual necesita una.
  const bare = keys.length === 0 && measures.length === 0;
  if (inside.length === 0 || (bare && select.kind === "rows")) inside.push("1 AS one");

  // Los valores van en el orden del texto: en un dialecto de marcas `?` se reconocen por su lugar.
  const outside = query.exclude === undefined ? null : writer.without(query.exclude);
  const conditions = [
    ...(access === null ? [] : accessConditions(access)).map((node) =>
      writer.condition(node, "policy"),
    ),
    ...query.filters.map((node) => writer.condition(node)),
    ...(outside?.conditions() ?? []),
  ];
  const where = conditions.length === 0 ? "" : `\nWHERE ${conditions.join(" AND ")}`;
  const joined = (outside?.joins ?? []).map((join) => `\n${join}`).join("");
  // El salto antes de cerrar el paréntesis: un comentario `--` al final no se lo lleva.
  const projected = `SELECT ${inside.join(", ")}\nFROM (\n${inner}\n) AS d${joined}${where}`;

  const outputs: string[] = bare ? ["one"] : keys.map((_, at) => `k${at}`);
  const { minimum } = query;
  // Con un mínimo, el orden de llegada podría seguir un valor que no se entrega (ADR 0282).
  if (
    minimum !== undefined &&
    (select.kind !== "groups" || !Number.isSafeInteger(minimum.rows) || keepOrder)
  ) {
    throw new AppError("internal", "The minimum of the grouped query is not valid");
  }
  // Una columna que llega vacía no tiene valores que esconder.
  const guarded = new Set((minimum?.values ?? []).filter((at) => emptyMeasure[at] === false));
  const enough = (at: number) => `${count}(v${at}) >= ${minimum?.rows}`;
  /** Cero no esconde nada: no hay ningún valor detrás. */
  const tooFew = (at: number) => `NOT (${count}(v${at}) = 0 OR ${enough(at)})`;
  const missing = [...guarded].map(tooFew);
  let body = projected;
  if (select.kind === "groups") {
    const chosen = keys.map((_, at) => (emptyKey[at] ? `NULL AS k${at}` : `k${at}`));
    measures.forEach((measure, at) => {
      const value = `v${at}`;
      const type = measure.column?.type ?? "integer";
      const total =
        type === "integer" && integerTotals !== undefined
          ? `CAST(${value} AS ${integerTotals})`
          : value;
      const single = {
        count_rows: () => `${count}(*)`,
        count: () => `${count}(${value})`,
        count_distinct: () => `${count}(DISTINCT ${comparedSql(dialect, type, value)})`,
        sum: () => `SUM(${total})`,
        min: () => `MIN(${value})`,
        max: () => `MAX(${value})`,
      };
      // La suma y la cuenta: el promedio lo divide el motor, con sus mismos decimales.
      const parts =
        measure.agg === "avg"
          ? [
              ["m", single.sum()],
              ["c", single.count()],
              ["a", `AVG(${total})`],
            ]
          : [["m", single[measure.agg]()]];
      for (const [prefix, whole] of parts) {
        const expression =
          guarded.has(at) && prefix !== "c" ? `CASE WHEN ${enough(at)} THEN ${whole} END` : whole;
        chosen.push(`${emptyMeasure[at] ? "NULL" : expression} AS ${prefix}${at}`);
        // El promedio de la fuente (`a`) solo sirve para ordenar.
        if (prefix !== "a") outputs.push(`${prefix}${at}`);
      }
    });
    // Sin nada que entregar, la respuesta igual es una fila.
    if (bare) chosen.push(`${count}(*) AS one`);
    if (keepOrder) chosen.push("MIN(n) AS n");
    const groupBy = keys.flatMap(({ type }, at) => {
      if (emptyKey[at]) return [];
      const name = `k${at}`;
      // Donde la fuente junta textos distintos, lo que los separa va además del texto, que es el que sale.
      return [...new Set([name, comparedSql(dialect, type, name)])];
    });
    // Sin claves hay siempre una fila; con claves que llegan todas vacías, ninguna si no hay filas.
    const having = groupBy.length === 0 && keys.length > 0 ? [`${count}(*) > 0`] : [];
    const below = [`${count}(*) < ${minimum?.rows}`, ...(minimum?.whole ? missing : [])].join(
      " OR ",
    );
    const counts = minimum?.countsBelow === true;
    if (minimum !== undefined && !counts) having.push(`NOT (${below})`);
    const closing =
      (groupBy.length > 0 ? `\nGROUP BY ${groupBy.join(", ")}` : "") +
      (having.length > 0 ? `\nHAVING ${having.join(" AND ")}` : "");
    if (counts) {
      const flags = [
        `CASE WHEN ${below} THEN 1 ELSE 0 END AS b`,
        ...minimum.values.map((at) => {
          const lone = guarded.has(at) ? `NOT (${below}) AND ${tooFew(at)}` : "1 = 0";
          return `CASE WHEN ${lone} THEN 1 ELSE 0 END AS b${at}`;
        }),
      ];
      const sums = ["SUM(b) AS t", ...minimum.values.map((at) => `SUM(b${at}) AS t${at}`)];
      const flagged = `SELECT ${flags.join(", ")}\nFROM (\n${projected}\n) AS p${closing}`;
      return {
        sql: `${head}SELECT ${sums.join(", ")}\nFROM (\n${flagged}\n) AS g${tail}`,
        params: writer.values,
      };
    }
    body = `SELECT ${chosen.join(", ")}\nFROM (\n${projected}\n) AS p${closing}`;
  }

  const order = (query.order ?? []).flatMap(({ output, index, direction }) => {
    const measure = output === "measure" ? measures[index] : undefined;
    const name =
      output === "measure" ? `${measure?.agg === "avg" ? "a" : "m"}${index}` : `k${index}`;
    // El nulo va al final en los dos sentidos, como en el motor de forma.
    return [`CASE WHEN ${name} IS NULL THEN 1 ELSE 0 END`, `${name} ${direction.toUpperCase()}`];
  });
  // El orden de llegada solo entra en el corte si no queda nada más por desempatar.
  const ranking = keepOrder && (query.orderComplete === true || order.length === 0);
  const ranked = [...order, ...(ranking ? ["n"] : [])];
  if (keepOrder) order.push("n");

  const picked = outputs.join(", ");
  if (query.top !== undefined) {
    if (!Number.isSafeInteger(query.top) || query.top < 1 || ranked.length === 0) {
      throw new AppError("internal", "The limit of the grouped query is not valid");
    }
    const sql =
      `${head}SELECT ${picked}, t\nFROM (\nSELECT h.*, RANK() OVER (ORDER BY ${ranked.join(", ")}) AS r\n` +
      `FROM (\nSELECT g.*, ${count}(*) OVER () AS t\nFROM (\n${body}\n) AS g\n) AS h\n) AS i\n` +
      `WHERE r <= ${query.top}\nORDER BY r${keepOrder ? ", n" : ""}${tail}`;
    return { sql, params: writer.values };
  }
  // Sin cortar, agrupado solo importa el orden en que venían las filas: ordena el motor.
  const sorting = select.kind === "rows" ? order : order.filter((one) => one === "n");
  const sorted = sorting.length === 0 ? "" : `\nORDER BY ${sorting.join(", ")}`;
  const sql = `${head}SELECT ${picked}\nFROM (\n${body}\n) AS g${sorted}${tail}`;
  return { sql, params: writer.values };
}
