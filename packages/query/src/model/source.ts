/**
 * La consulta de origen de una tabla de hechos: sus filas con lo que encuentran por las
 * relaciones, una columna por cada dato que la pregunta o los permisos necesitan (ADR 0237).
 * `compilePushdown` la filtra, la agrupa y le aplica la política, como a cualquier dataset: no
 * hay un segundo camino que agrupe en la fuente.
 *
 *   select <columnas de l1>, <períodos>, <montos convertidos>
 *   from (<tabla de hechos>) left join (<cada tabla a la que se llega>) ... left join (<tasas>)
 *
 * Si alguna medida es una fórmula por fila (ADR 0251), los permisos y los filtros van adentro y su cuenta
 * afuera, detrás de la barrera del dialecto: ninguna fórmula se calcula sobre una fila que a quien pide no
 * le toca, ni sobre una que la pregunta no pidió.
 *
 * Toda unión es `left`: lo que no encuentra pareja queda «sin dato» y no pasa un permiso. Cada
 * unión trae además una marca que dice si la llave de destino se repite, mirada en la misma
 * sentencia: con filas repetidas la suma saldría inflada, y entonces no se entrega.
 *
 * Los nombres de las columnas salen de aquí (`c0`, `w0`, ...) o citados por el dialecto. Los
 * textos que se escriben en la sentencia son fechas y monedas revisadas, nunca un valor de la
 * pregunta: esos viajan como parámetros en `compilePushdown`.
 */
import { type CommonType, type QueryParam, quoteIdentifier } from "@mixto/connectors";
import { formulaNotInSource, type SqlFragment, writeFragment } from "@mixto/connectors/formula";
import type { AccessDecision, RowFilter } from "@mixto/core";
import type { DataModelDateKind, DataModelStep } from "@mixto/core/data-model";
import type { CompiledQuery } from "../compile";
import { addDays } from "../dates";
import { formulaValues } from "../formula-source";
import {
  accessibleRows,
  compilePushdown,
  conditionsSql,
  type SourceColumnRef,
  type SourceCondition,
} from "../pushdown";
import type { DayOf, Engine } from "./engine-context";
import { modelError } from "./errors";
import { SummaryMiss, type SummaryPick } from "./summary";
import { dateLiteral, datetimeLiteral, dayStartLiteral, daysBetween } from "./time";

export type Path = readonly DataModelStep[];

export interface Cell {
  readonly alias: string;
  readonly type: CommonType;
  /** Ya viene como la entregaría el conector: quien la use no la vuelve a leer. */
  readonly clean?: true;
}

/** Una columna de `compilePushdown`, desde una celda. */
export const cellRef = ({ alias, type, clean }: Cell): SourceColumnRef => ({
  name: alias,
  type,
  ...(clean === undefined ? {} : { clean }),
});

/** De dónde sale una fecha: una columna al final de un camino, o la fecha de la foto. */
export interface DateRef {
  readonly path: Path;
  readonly column: string;
  readonly kind: DataModelDateKind;
}

/** Una columna que lee una medida, vista desde la tabla de hechos. */
export interface Spot {
  readonly table: string;
  readonly column: string;
  readonly path: Path;
  /** Al calendario no se llega por una relación, sino por esta fecha de la tabla de hechos. */
  readonly day: DateRef | null;
}

/** Una marca de la sentencia: 1 si la llave de `name` se repite, 2 si los datos cambiaron. */
export interface Flag {
  readonly alias: string;
  readonly name: string;
}

export type Root =
  /**
   * Las filas de una tabla o, con `summary`, las de un resumen suyo (ADR 0286): cada columna del
   * detalle que el resumen trae va con su nombre, y lo que no trae no se puede leer.
   */
  | { readonly kind: "table"; readonly table: string; readonly summary?: SummaryPick | null }
  /**
   * Una tabla de fotos. `photo` es la columna de su fecha: cada foto es un día, o un momento si
   * su detalle es por hora. `carry`: los días en que se pide el saldo que valía.
   */
  | {
      readonly kind: "snapshot";
      readonly table: string;
      readonly date: string;
      readonly dateKind: DataModelDateKind;
      readonly byHour: boolean;
      readonly key: readonly string[];
      readonly carry: readonly string[] | null;
      /** Sin `carry`: solo estas fotos, o todas con `null`. */
      readonly photos: readonly string[] | null;
    }
  /** Ninguna tabla: solo una lista de días, para saber en qué período cae cada uno. */
  | {
      readonly kind: "days";
      readonly table: string;
      readonly date: string;
      readonly days: readonly string[];
    };

export const pathKey = (path: Path): string =>
  path.map((step) => (step.reverse ? `<${step.relation}` : step.relation)).join(">");

/** Dos columnas son la misma si tienen el mismo nombre y se llega a ellas igual. */
export const spotKey = ({ path, day, column }: Spot): string =>
  JSON.stringify([pathKey(path), day === null ? null : [pathKey(day.path), day.column], column]);

interface Join {
  readonly alias: string;
  readonly table: string;
  readonly step: DataModelStep;
  readonly parent: string;
  /** Columna de la tabla → nombre con que la entrega la unión. */
  readonly columns: Map<string, string>;
}

interface Calendar {
  readonly alias: string;
  readonly date: DateRef;
  /** El día que se busca, si no es el de la fecha. */
  readonly placed: DayOf | null;
  readonly columns: Map<string, string>;
}

export interface Conversion {
  /** La fecha de la tasa, como `date` de la fuente. */
  readonly day: Cell;
  /** La moneda de la fila. */
  readonly currency: Cell;
  readonly target: string;
  /** El primer y el último día que pueden aparecer en `day`, o `null` si no hay filas. */
  readonly range: readonly [string, string] | null;
}

export interface BuiltSource {
  readonly query: CompiledQuery;
  /** Las tablas del modelo que `query` lee. */
  readonly tables: ReadonlySet<string>;
  /** El resumen que lee en lugar de la tabla de hechos, si lee uno. */
  readonly summary: SummaryPick | null;
  /** Lo que falta aplicar sobre `query`. */
  readonly access: AccessDecision | null;
  readonly filters: readonly SourceCondition[];
  /** Lo que queda aplicado al final: lo que ya está en el texto y lo que falta. */
  readonly applied: AccessDecision | null;
  readonly flags: readonly Flag[];
}

/** `node` con otras columnas, o `null` si alguna de las suyas no tiene cuál. */
function withColumns(
  node: SourceCondition,
  other: (name: string) => SourceColumnRef | undefined,
): SourceCondition | null {
  switch (node.kind) {
    case "all":
    case "any": {
      const of = node.of.map((one) => withColumns(one, other));
      const kept = of.filter((one) => one !== null);
      return kept.length < of.length ? null : { kind: node.kind, of: kept };
    }
    case "not": {
      const of = withColumns(node.of, other);
      return of === null ? null : { kind: "not", of };
    }
    default: {
      const column = other(node.column.name);
      return column === undefined ? null : { ...node, column };
    }
  }
}

/** Las columnas de fecha que en toda fila que pasa `node` tienen una que el conector entrega. */
function presentIn(node: SourceCondition): string[] {
  switch (node.kind) {
    case "all":
      return node.of.flatMap(presentIn);
    case "null":
      return node.negated ? [node.column.name] : [];
    case "compare":
    case "in":
      return [node.column.name];
    default:
      return [];
  }
}

export class SourceBuilder {
  private readonly joins = new Map<string, Join>();
  private readonly calendars = new Map<string, Calendar>();
  private readonly cells = new Map<string, { cell: Cell; sql: () => string }>();
  private readonly computedCells: { alias: string; sql: string }[] = [];
  private readonly formulaCells: { cell: Cell; raw: string; value: SqlFragment }[] = [];
  private readonly outerCells: { alias: string; sql: string }[] = [];
  /** Las celdas que son una columna de fecha de la tabla de hechos: lo que se les compara va en la columna. */
  private readonly ownDates = new Map<string, SourceColumnRef>();
  /** Las que, por lo que se les pide, ya tienen una fecha que el conector entrega. */
  private readonly bounded = new Set<string>();
  private readonly flags: Flag[] = [];
  private readonly flagged = new Set<string>();
  private readonly filters: RowFilter[] = [];
  private readonly masked: string[] = [];
  private none = false;
  private conversion: Conversion | null = null;
  private count = 0;
  /** Las tablas que la sentencia lee. */
  private readonly tables = new Set<string>();
  /** El prefijo de las columnas propias: ninguna columna de la tabla de hechos empieza así. */
  private readonly own: string;
  /** Las cuentas del resumen que se leen, por su columna, con el nombre con que salen de él. */
  private readonly counts = new Map<string, string>();

  constructor(
    private readonly engine: Engine,
    readonly root: Root,
  ) {
    let own = "mx";
    const names = [...engine.use(root.table).table.columns.keys()];
    while (names.some((name) => name.toLowerCase().startsWith(`${own}_`))) own += "x";
    this.own = own;
  }

  /** La consulta de una tabla dentro de la sentencia. */
  private embed(table: string, params: QueryParam[]): string {
    this.tables.add(table);
    return this.engine.embed(table, params);
  }

  private next(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }

  private quoted(column: string): string {
    return quoteIdentifier(this.engine.dialect, column);
  }

  private read(type: CommonType, ref: string): string {
    return this.engine.columnValue(type, ref);
  }

  /** El resumen que se lee en lugar de la tabla de hechos, o `null`. */
  get summary(): SummaryPick | null {
    return this.root.kind === "table" ? (this.root.summary ?? null) : null;
  }

  /** El tipo de una columna de la tabla de hechos, como llega: de un período, una fecha. */
  private ownType(column: string): CommonType {
    const own = this.summary?.columns.get(column);
    if (own === undefined) return this.engine.columnType(this.root.table, column);
    return own.kind === "same" ? own.type : "date";
  }

  /** Una columna de la tabla de hechos. */
  private readOwn(column: string, alias: string): string {
    const quoted = `${alias}.${this.quoted(column)}`;
    if (this.bounded.has(column)) return quoted;
    return this.read(this.ownType(column), quoted);
  }

  /**
   * Lo que se lee de una columna de la tabla de hechos, si sale de un resumen. Tiene que agrupar por
   * ella tal cual; por su período, solo si quien la pide ya miró que sirve (`periods`).
   */
  private fromSummary(column: string, periods: boolean): void {
    const { summary } = this;
    if (summary === null) return;
    const own = summary.columns.get(column);
    if (own === undefined || (own.kind === "periods" && !periods)) throw new SummaryMiss();
  }

  /** Una cuenta que trae el resumen, por el nombre de su columna en él. */
  summaryCount(column: string): Cell {
    const { summary } = this;
    const type = summary?.summary.columns.find((one) => one.name === column)?.type;
    if (summary === null || type === undefined) throw new SummaryMiss();
    let name = this.counts.get(column);
    if (name === undefined) {
      name = `${this.own}_s${this.counts.size}`;
      this.counts.set(column, name);
    }
    const inside = name;
    return this.cell(JSON.stringify(["summary", column]), type, () =>
      this.read(type, `t0.${inside}`),
    );
  }

  /** La tabla al final de un camino. */
  tableAt(path: Path): string {
    return path.at(-1)?.to ?? this.root.table;
  }

  // ── Uniones ──────────────────────────────────────────────────────────────────────────

  /** Deja registrada la unión de cada paso del camino. */
  join(path: Path): void {
    for (let length = 1; length <= path.length; length += 1) {
      const prefix = path.slice(0, length);
      const key = pathKey(prefix);
      if (this.joins.has(key)) continue;
      const step = prefix[length - 1] as DataModelStep;
      const parent = prefix.slice(0, -1);
      this.engine.use(step.to);
      this.joins.set(key, {
        alias: this.next("t"),
        table: step.to,
        step,
        parent: pathKey(parent),
        columns: new Map(),
      });
      const relation = this.engine.prepared.model.relations[step.relation];
      if (relation === undefined) throw modelError("unknown_name", { name: step.relation });
      // Lo que la unión compara del lado del que viene tiene que salir de él.
      for (const pair of relation.on) this.reference(parent, step.reverse ? pair.to : pair.from);
      const { validity } = relation;
      if (validity !== undefined) {
        if (!step.reverse) this.reference(parent, validity.at.column);
        else {
          this.reference(parent, validity.since);
          this.reference(parent, validity.until);
        }
      }
    }
  }

  /** Cómo se nombra una columna desde la unión que la usa. */
  private reference(path: Path, column: string): () => string {
    if (path.length === 0) {
      const { root } = this;
      if (root.kind === "days") {
        if (column !== root.date) throw modelError("unknown_name", { name: column });
        return () => `t0.${this.own}_day`;
      }
      // Con `carry`, la fecha de la fila es el día que se pide, no el de su último cambio.
      if (root.kind === "snapshot" && root.carry !== null && column === root.date) {
        return () => `t0.${this.own}_asof`;
      }
      this.fromSummary(column, false);
      return () => this.readOwn(column, "t0");
    }
    this.join(path);
    const join = this.joins.get(pathKey(path)) as Join;
    let name = join.columns.get(column);
    if (name === undefined) {
      name = this.next("j");
      join.columns.set(column, name);
    }
    const found = name;
    return () => `${join.alias}.${found}`;
  }

  private cell(key: string, type: CommonType, sql: () => string): Cell {
    let known = this.cells.get(key);
    if (known === undefined) {
      known = { cell: { alias: this.next("c"), type, clean: true }, sql };
      this.cells.set(key, known);
    }
    return known.cell;
  }

  /**
   * Una columna de la tabla al final del camino, leída como la entregaría el conector. `periods`: si
   * sale de un resumen, puede ser el período en que cae (quien la pide ya miró que sirve).
   */
  column(path: Path, column: string, periods = false): Cell {
    const table = this.tableAt(path);
    const { root } = this;
    if (
      path.length === 0 &&
      root.kind === "snapshot" &&
      root.carry !== null &&
      column === root.date
    ) {
      return this.photo();
    }
    let sql: () => string;
    if (path.length === 0 && this.summary !== null) {
      this.fromSummary(column, periods);
      sql = () => this.readOwn(column, "t0");
    } else sql = this.reference(path, column);
    // Con `days`, la única columna es el día: una fecha, sea cual sea la de la tabla.
    const type =
      path.length === 0 && root.kind === "days"
        ? "date"
        : path.length === 0
          ? this.ownType(column)
          : this.engine.columnType(table, column);
    const cell = this.cell(JSON.stringify([pathKey(path), column]), type, sql);
    // De una foto, solo su fecha: por cualquier otra, buscar llaves repetidas miraría menos filas.
    const own = root.kind === "table" || (this.photoIsColumn() && column === root.date);
    if (path.length === 0 && own && (type === "date" || type === "datetime")) {
      this.ownDates.set(cell.alias, { name: column, type });
    }
    return cell;
  }

  /** La columna que lee una medida. */
  at({ path, day, column }: Spot): Cell {
    return day === null ? this.column(path, column) : this.calendar(day).column(column);
  }

  /** La fecha de la foto de la fila: su día, o su momento si la foto es por hora. */
  photo(): Cell {
    const { root } = this;
    if (root.kind !== "snapshot") throw modelError("unknown_name", { name: root.table });
    const name = root.carry === null ? `${this.own}_photo` : `${this.own}_asof`;
    const type = this.photoType();
    const cell = this.cell("photo", type, () => `t0.${name}`);
    if (this.photoIsColumn()) this.ownDates.set(cell.alias, { name: root.date, type });
    return cell;
  }

  /** Si la fecha de la foto es la columna tal cual, y no el día en que cae su momento. */
  private photoIsColumn(): boolean {
    const { root } = this;
    return (
      root.kind === "snapshot" &&
      root.carry === null &&
      this.photoType() === this.engine.columnType(root.table, root.date)
    );
  }

  private photoType(): CommonType {
    const { root } = this;
    return root.kind === "snapshot" && root.byHour && root.carry === null
      ? this.engine.columnType(root.table, root.date)
      : "date";
  }

  /**
   * El día de una fecha en el calendario del modelo, y las columnas de ese día. `placed`: en el otro período
   * de una comparación, el día con que se compara y no el suyo.
   */
  calendar(date: DateRef, placed: DayOf | null = null): { column: (column: string) => Cell } {
    const spec = this.engine.prepared.model.time?.calendar;
    if (spec === undefined) throw modelError("unknown_name", { name: "calendar" });
    const key = JSON.stringify([pathKey(date.path), date.column, placed !== null]);
    let found = this.calendars.get(key);
    if (found === undefined) {
      this.engine.use(spec.table);
      found = { alias: this.next("k"), date, placed, columns: new Map() };
      this.calendars.set(key, found);
      this.reference(date.path, date.column);
    }
    const calendar = found;
    return {
      column: (column) => {
        let name = calendar.columns.get(column);
        if (name === undefined) {
          name = this.next("j");
          calendar.columns.set(column, name);
        }
        const inside = name;
        return this.cell(
          JSON.stringify(["calendar", key, column]),
          this.engine.columnType(spec.table, column),
          () => `${calendar.alias}.${inside}`,
        );
      },
    };
  }

  // ── Permisos ─────────────────────────────────────────────────────────────────────────

  /** Las filas de la tabla al final del camino que le tocan a quien pide. */
  restrict(path: Path, filters: readonly RowFilter[]): void {
    for (const filter of filters) {
      const { alias } = this.column(path, filter.column);
      this.filters.push({ ...filter, column: alias });
    }
  }

  restrictCalendar(
    date: DateRef,
    filters: readonly RowFilter[],
    placed: DayOf | null = null,
  ): void {
    const calendar = this.calendar(date, placed);
    for (const filter of filters) {
      const { alias } = calendar.column(filter.column);
      this.filters.push({ ...filter, column: alias });
    }
  }

  restrictAll(): void {
    this.none = true;
  }

  /** Una columna que a quien pide le llega vacía: no se lee. */
  empty(type: CommonType): Cell {
    const alias = this.next("x");
    this.masked.push(alias);
    return { alias, type };
  }

  // ── Columnas calculadas ──────────────────────────────────────────────────────────────

  /** Una cuenta sobre las columnas ya leídas (un período, una moneda). */
  compute(type: CommonType, sql: string): Cell {
    const alias = this.next("e");
    this.computedCells.push({ alias, sql });
    // Sale de columnas ya leídas y de fechas escritas aquí. Un texto todavía hay que compararlo exacto.
    return type === "text" ? { alias, type } : { alias, type, clean: true };
  }

  flag(name: string, condition: string, value: 1 | 2): void {
    const key = JSON.stringify([name, condition, value]);
    if (this.flagged.has(key)) return;
    this.flagged.add(key);
    const { alias } = this.compute("integer", `CASE WHEN ${condition} THEN ${value} ELSE 0 END`);
    this.flags.push({ alias, name });
  }

  /** Cómo nombra una fórmula por fila una columna ya leída. */
  inFormula(cell: Cell): string {
    return `l3.${cell.alias}`;
  }

  /** Una fórmula por fila: solo sobre las filas que quedan. Nombra sus columnas con `inFormula`. */
  formula(type: CommonType, value: SqlFragment): Cell {
    const cell: Cell = { alias: this.next("f"), type, clean: true };
    this.formulaCells.push({ cell, raw: this.next("w"), value });
    return cell;
  }

  /** Una cuenta por fila que mira las tasas o el resultado de una fórmula: va en la última capa. */
  outer(type: CommonType, sql: string): Cell {
    const alias = this.next("r");
    this.outerCells.push({ alias, sql });
    return { alias, type };
  }

  // ── Conversión de moneda ─────────────────────────────────────────────────────────────

  /**
   * La tasa de cada fila: la de su fecha, o la anterior dentro del plazo del modelo. Devuelve
   * cómo se escribe el monto convertido, si falta la tasa y si se usó una anterior.
   */
  convert(conversion: Conversion): {
    readonly amount: (input: Cell) => string;
    readonly missing: string;
    readonly fallback: string;
  } {
    const rates = this.engine.prepared.model.rates;
    this.conversion = conversion;
    const { day, currency, target } = conversion;
    const code = (value: string) => {
      if (!/^[A-Z]{3}$/.test(value)) throw modelError("unknown_name", { name: "currency" });
      return `'${value}'`;
    };
    const wanted = code(target);
    // Sin tasas en el modelo, solo vale lo que ya está en la moneda pedida.
    if (rates === undefined) {
      const own = currency.alias;
      return {
        amount: (input) => `CASE WHEN ${own} = ${wanted} THEN ${input.alias} END`,
        missing: `(${own} IS NOT NULL AND ${own} <> ${wanted})`,
        fallback: "(1 = 0)",
      };
    }
    const base = code(rates.baseCurrency);
    const exact = this.engine.dialect.parameterTypes?.decimal ?? "decimal";
    const own = currency.alias;
    const needsSource = `${own} <> ${base}`;
    const needsTarget = target !== rates.baseCurrency;
    const hasRates = conversion.range !== null;
    const from = hasRates ? "rf.v" : "NULL";
    const to = hasRates ? "rt.v" : "NULL";
    const missing =
      `(${own} IS NOT NULL AND ${own} <> ${wanted} AND ` +
      `((${needsSource} AND ${from} IS NULL)${needsTarget ? ` OR ${to} IS NULL` : ""}))`;
    const older = hasRates
      ? [
          `(${needsSource} AND rf.rd <> ${day.alias})`,
          ...(needsTarget ? [`rt.rd <> ${day.alias}`] : []),
        ]
      : [];
    const fallback =
      older.length === 0
        ? "(1 = 0)"
        : `(${own} IS NOT NULL AND ${own} <> ${wanted} AND NOT ${missing} AND (${older.join(" OR ")}))`;
    return {
      amount: (input) => {
        const value = `CAST(${input.alias} AS ${exact})`;
        const up = `CASE WHEN ${own} = ${base} THEN 1 ELSE CAST(${from} AS ${exact}) END`;
        const down = needsTarget ? ` / CAST(${to} AS ${exact})` : "";
        return (
          `CASE WHEN ${own} IS NULL THEN NULL WHEN ${own} = ${wanted} THEN ${value} ` +
          `WHEN ${missing} THEN NULL ELSE ${value} * (${up})${down} END`
        );
      },
      missing,
      fallback,
    };
  }

  /** Las tasas que valen para cada día: una por moneda, y si ese día está repetida. */
  private async ratesTable(params: QueryParam[], conversion: Conversion): Promise<string> {
    const rates = this.engine.prepared.model.rates;
    if (rates === undefined || conversion.range === null) {
      throw modelError("unknown_name", { name: "rates" });
    }
    const { dialect } = this.engine;
    const { table, place } = this.engine.use(rates.table);
    this.tables.add(rates.table);
    const [first, last] = conversion.range;
    const oldest = addDays(first, -rates.maxAgeDays);
    const dateType = this.engine.columnType(rates.table, rates.dateColumn);
    if (dateType === "datetime") {
      await this.engine.dateRange(rates.table, rates.dateColumn, rates.dateKind);
    }
    const fields: SourceColumnRef[] = [
      rates.dateColumn,
      rates.currencyColumn,
      rates.valueColumn,
    ].map((name) => ({ name, type: this.engine.columnType(rates.table, name) }));
    const names = fields.map((field) => this.quoted(field.name));
    let source: string;
    // La política del dataset de tasas vale también aquí: sus filas vedadas no convierten.
    if (table.decision !== null) {
      const compiled = place.compile(params.length + 1, rates.table);
      const wrapped = compilePushdown(
        { filters: [], select: { kind: "rows", fields }, keepOrder: false },
        { sql: compiled.sql, params: [...params, ...compiled.params] },
        dialect,
        table.decision,
      );
      params.splice(0, params.length, ...wrapped.params);
      names.splice(0, names.length, "k0", "k1", "k2");
      source = `(\n${wrapped.sql}\n)`;
    } else source = this.embed(rates.table, params);
    const [dateRef = "", currencyRef = "", valueRef = ""] = names.map((name) => `x.${name}`);
    const rowDate = this.read(dateType, dateRef);
    let day = rowDate;
    let among = "";
    if (dateType === "datetime" && rates.dateKind === "local") {
      day = `CAST(${rowDate} AS ${dialect.parameterTypes?.date ?? "date"})`;
    } else if (dateType === "datetime") {
      // Sin árbol: cada día con su principio y su fin en la zona del modelo.
      const rows = daysBetween(oldest, last).map((one) => {
        const start = dayStartLiteral(dialect, one, "instant", this.engine.zone);
        const end = dayStartLiteral(dialect, addDays(one, 1), "instant", this.engine.zone);
        return `(${dateLiteral(dialect, one)}, ${start}, ${end})`;
      });
      day = "q.d";
      among = `\nJOIN (VALUES ${rows.join(", ")}) AS q(d, f, u) ON ${rowDate} >= q.f AND ${rowDate} < q.u`;
    }
    const read =
      `SELECT ${day} AS rd, ${this.read(fields[1]?.type ?? "text", currencyRef)} AS c, ` +
      `${this.read(fields[2]?.type ?? "decimal", valueRef)} AS v\nFROM ${source} AS x${among}`;
    const counted =
      `SELECT rd, c, v, CASE WHEN COUNT(*) OVER (PARTITION BY rd, c) > 1 THEN 1 ELSE 0 END AS p\n` +
      `FROM (\n${read}\n) AS y`;
    const wanted = daysBetween(first, last).map(
      (one) =>
        `(${dateLiteral(dialect, one)}, ${dateLiteral(dialect, addDays(one, -rates.maxAgeDays))})`,
    );
    const ranked =
      `SELECT q.d, r.c, r.v, r.p, r.rd, ` +
      `ROW_NUMBER() OVER (PARTITION BY q.d, r.c ORDER BY r.rd DESC) AS n\n` +
      `FROM (VALUES ${wanted.join(", ")}) AS q(d, o)\n` +
      // Una tasa que no es positiva no convierte nada: cuenta como que falta.
      `JOIN (\n${counted}\n) AS r ON r.rd <= q.d AND r.rd >= q.o AND r.v > 0 AND r.c IS NOT NULL`;
    return `(\nSELECT d, c, v, p, rd\nFROM (\n${ranked}\n) AS z WHERE n = 1\n)`;
  }

  // ── El texto ─────────────────────────────────────────────────────────────────────────

  /** `compared`: lo que se compara a las columnas de fecha de la tabla, donde la fuente puede usar su índice. */
  private rootSql(
    params: QueryParam[],
    days: DayOf | null,
    compared: readonly SourceCondition[],
  ): string {
    const { root, engine, own } = this;
    const { dialect } = engine;
    const list = (all: readonly string[]) =>
      all.map((day) => `(${dateLiteral(dialect, day)})`).join(", ");
    if (root.kind === "days") {
      return `(VALUES ${list(root.days)}) AS t0(${own}_day)`;
    }
    const source =
      root.kind === "table" && root.summary
        ? this.summarySql(root.table, root.summary, params)
        : this.embed(root.table, params);
    const where = compared.length === 0 ? [] : [conditionsSql(compared, "x", params, dialect)];
    if (root.kind === "table") {
      if (where.length === 0) return `${source} AS t0`;
      return `(\nSELECT x.*\nFROM ${source} AS x\nWHERE ${where.join(" AND ")}\n) AS t0`;
    }

    // Todas las fotos elegidas, y solo ellas: buscar repetidos mira cada foto por su lado.
    const picked = root.carry === null && this.photoIsColumn() ? root.photos : null;
    if (picked !== null) {
      where.push(this.amongPhotos(`x.${this.quoted(root.date)}`, picked));
      if (picked.length > 0) this.bounded.add(root.date);
    }
    const kept = where.length === 0 ? "" : `\nWHERE ${where.join(" AND ")}`;
    const read = (column: string, alias: string) => this.readOwn(column, alias);
    const moment = read(root.date, "x");
    const hourly = root.byHour && root.carry === null;
    const placed = hourly || days === null ? { value: moment, outside: null } : days(moment);
    const key = root.key.map((column) => read(column, "y")).join(", ");
    const photo = `y.${own}_day`;
    const stale = `y.${own}_out = 1`;
    const inner =
      `SELECT x.*, ${placed.value} AS ${own}_day, ` +
      `CASE WHEN ${placed.outside ?? "1 = 0"} THEN 1 ELSE 0 END AS ${own}_out\nFROM ${source} AS x${kept}`;
    const repeated = `COUNT(*) OVER (PARTITION BY ${key}, ${photo}) > 1`;
    if (root.carry === null) {
      let dated =
        `SELECT y.*, ${photo} AS ${own}_photo, ` +
        `CASE WHEN ${stale} THEN 2 WHEN ${repeated} THEN 1 ELSE 0 END AS ${own}_dup\n` +
        `FROM (\n${inner}\n) AS y`;
      // Después de buscar repetidos, que miran todas las filas.
      if (root.photos !== null && picked === null) {
        const among = this.amongPhotos(`f.${own}_photo`, root.photos);
        dated = `SELECT f.*\nFROM (\n${dated}\n) AS f WHERE ${among}`;
      }
      return `(\n${dated}\n) AS t0`;
    }
    // Cada fila vale desde su día hasta el siguiente cambio de su llave.
    const changes =
      `SELECT y.*, LEAD(${photo}) OVER (PARTITION BY ${key} ORDER BY ${photo}) AS ${own}_next, ` +
      `CASE WHEN ${repeated} THEN 1 ELSE 0 END AS ${own}_dup\n` +
      `FROM (\n${inner}\n) AS y WHERE y.${own}_day IS NOT NULL`;
    return (
      `(\nSELECT z.*, s.d AS ${own}_asof\nFROM (\n${changes}\n) AS z\n` +
      `JOIN (VALUES ${list(root.carry)}) AS s(d) ON z.${own}_day <= s.d AND ` +
      `(z.${own}_next IS NULL OR z.${own}_next > s.d)\n) AS t0`
    );
  }

  /**
   * Las filas del resumen con los nombres del detalle: cada columna por la que agrupa con el de la
   * columna del detalle que trae, y cada cuenta que se lee con uno propio. Lo demás no sale.
   */
  private summarySql(table: string, pick: SummaryPick, params: QueryParam[]): string {
    const read = (column: string) => `s.${this.quoted(column)}`;
    const columns = [...pick.columns].map(
      ([detail, own]) => `${read(own.column)} AS ${this.quoted(detail)}`,
    );
    const counts = [...this.counts].map(([column, name]) => `${read(column)} AS ${name}`);
    const source = this.engine.embedSummary(pick, table, params);
    return `(\nSELECT ${[...columns, ...counts].join(", ")}\nFROM ${source} AS s\n)`;
  }

  private amongPhotos(photo: string, photos: readonly string[]): string {
    if (photos.length === 0) return "1 = 0";
    const { dialect } = this.engine;
    const type = this.photoType();
    const chosen = photos.map((one) =>
      type === "date" ? dateLiteral(dialect, one) : datetimeLiteral(dialect, one),
    );
    return `${photo} IN (${chosen.join(", ")})`;
  }

  private async joinSql(
    join: Join,
    params: QueryParam[],
  ): Promise<{ sql: string; flag: string; outside: readonly string[] }> {
    const { engine } = this;
    const relation = engine.prepared.model.relations[join.step.relation];
    if (relation === undefined) throw modelError("unknown_name", { name: join.step.relation });
    const { reverse } = join.step;
    const parent = join.parent === "" ? [] : this.pathOf(join.parent);
    const read = (column: string) =>
      this.read(engine.columnType(join.table, column), `x.${this.quoted(column)}`);
    const keys = relation.on.map((pair) => (reverse ? pair.from : pair.to));
    // Las columnas de la llave salen de la unión aunque nadie más las pida.
    for (const column of keys) {
      if (!join.columns.has(column)) join.columns.set(column, this.next("j"));
    }
    const on = relation.on.map((pair) => {
      const near = this.reference(parent, reverse ? pair.to : pair.from)();
      return `${near} = ${join.alias}.${join.columns.get(reverse ? pair.from : pair.to)}`;
    });

    const { validity } = relation;
    const bounds: string[] = [];
    /** Condiciones de «los datos cambiaron» que se miran fuera de la unión. */
    const outside: string[] = [];
    let kept = "";
    let overlap: ((keyList: string) => string) | null = null;
    if (validity !== undefined) {
      const owner = reverse ? this.tableAt(parent) : join.table;
      const moving = reverse ? join.table : this.tableAt(parent);
      const instants = validity.kind === "instant" && validity.at.kind === "instant";
      const dayFor = async (
        table: string,
        column: string,
        kind: DataModelDateKind,
      ): Promise<DayOf> => {
        // Dos instantes se comparan tal cual: no hace falta poner cada uno en su día.
        if (!instants) return engine.dayOf(table, column, kind);
        await engine.checkKind(table, column, kind);
        return (ref) => ({ value: ref, outside: null });
      };
      const since = await dayFor(owner, validity.since, validity.kind);
      const until = await dayFor(owner, validity.until, validity.kind);
      const at = await dayFor(moving, validity.at.column, validity.at.kind);
      if (!reverse) {
        const from = since(read(validity.since));
        const to = until(read(validity.until));
        bounds.push(`${from.value} AS s`, `${to.value} AS u`);
        bounds.push(
          `CASE WHEN ${[from.outside, to.outside].filter(Boolean).join(" OR ") || "1 = 0"} THEN 1 ELSE 0 END AS o`,
        );
        const placed = at(this.reference(parent, validity.at.column)());
        if (placed.outside !== null) outside.push(placed.outside);
        const moment = placed.value;
        on.push(
          `${join.alias}.s <= ${moment}`,
          `(${join.alias}.u IS NULL OR ${join.alias}.u >= ${moment})`,
        );
        kept = "\nWHERE o = 1 OR (s IS NOT NULL AND (u IS NULL OR u >= s))";
        overlap = (keyList) => {
          const open = engine.dialect.parameterTypes?.date ?? "date";
          const far = instants
            ? `CAST('9999-12-31T23:59:59Z' AS ${engine.dialect.parameterTypes?.instant ?? "timestamp with time zone"})`
            : `CAST('9999-12-31' AS ${open})`;
          const end = `COALESCE(u, ${far})`;
          const window = `OVER (PARTITION BY ${keyList} ORDER BY s ROWS BETWEEN`;
          return (
            `CASE WHEN MAX(o) OVER () = 1 THEN 2 ` +
            `WHEN MAX(${end}) ${window} UNBOUNDED PRECEDING AND 1 PRECEDING) >= s ` +
            `OR MIN(s) ${window} 1 FOLLOWING AND UNBOUNDED FOLLOWING) <= ${end} THEN 1 ELSE 0 END`
          );
        };
      } else {
        const from = since(this.reference(parent, validity.since)());
        const to = until(this.reference(parent, validity.until)());
        for (const one of [from, to]) if (one.outside !== null) outside.push(one.outside);
        const moment = at(read(validity.at.column));
        bounds.push(
          `${moment.value} AS a`,
          `CASE WHEN ${moment.outside ?? "1 = 0"} THEN 1 ELSE 0 END AS o`,
        );
        // Una fila que quedó fuera del rango une igual, para que su marca se vea.
        on.push(
          `(${join.alias}.o = 1 OR (${from.value} <= ${join.alias}.a AND ` +
            `(${to.value} IS NULL OR ${to.value} >= ${join.alias}.a)))`,
        );
        overlap = (keyList) =>
          `CASE WHEN o = 1 THEN 2 ` +
          `WHEN COUNT(*) OVER (PARTITION BY ${keyList}) > 1 THEN 1 ELSE 0 END`;
      }
    }

    const selected = [...join.columns].map(([column, name]) => `${read(column)} AS ${name}`);
    const source = this.embed(join.table, params);
    const inner = `SELECT ${[...selected, ...bounds].join(", ")}\nFROM ${source} AS x`;
    const keyList = keys.map((column) => join.columns.get(column)).join(", ");
    const repeated =
      overlap?.(keyList) ??
      `CASE WHEN COUNT(*) OVER (PARTITION BY ${keyList}) > 1 THEN 1 ELSE 0 END`;
    const flag = this.next("p");
    const names = [...join.columns.values()];
    const dates = bounds.length === 0 ? [] : reverse ? ["a", "o"] : ["s", "u"];
    const table =
      `(\nSELECT ${[...names, ...dates].join(", ")}, ${repeated} AS p\n` +
      `FROM (\n${inner}\n) AS y${kept}\n)`;
    return { sql: `\nLEFT JOIN ${table} AS ${join.alias} ON ${on.join(" AND ")}`, flag, outside };
  }

  private pathOf(key: string): Path {
    const steps: DataModelStep[] = [];
    let at = this.joins.get(key);
    while (at !== undefined) {
      steps.unshift(at.step);
      at = this.joins.get(at.parent);
    }
    return steps;
  }

  private async calendarSql(calendar: Calendar, params: QueryParam[]) {
    const { engine } = this;
    const spec = engine.prepared.model.time?.calendar;
    if (spec === undefined) throw modelError("unknown_name", { name: "calendar" });
    const { date } = calendar;
    const table = this.tableAt(date.path);
    let moment = this.reference(date.path, date.column)();
    let day: DayOf;
    const { root } = this;
    const own = date.path.length === 0 && root.kind === "snapshot" && date.column === root.date;
    if (own && !(root.byHour && root.carry === null)) {
      moment = `t0.${this.own}_${root.carry === null ? "photo" : "asof"}`;
      day = (ref) => ({ value: ref, outside: null });
    } else if (root.kind === "days" && date.path.length === 0) {
      day = (ref) => ({ value: ref, outside: null });
    } else day = await engine.dayOf(table, date.column, date.kind);
    const placed = (calendar.placed ?? day)(moment);
    const read = (column: string) =>
      this.read(engine.columnType(spec.table, column), `x.${this.quoted(column)}`);
    const selected = [...calendar.columns].map(([column, name]) => `${read(column)} AS ${name}`);
    const source = this.embed(spec.table, params);
    const keyed = read(spec.dayColumn);
    const table2 =
      `(\nSELECT ${[`${keyed} AS d`, ...selected].join(", ")}, ` +
      `CASE WHEN COUNT(*) OVER (PARTITION BY ${keyed}) > 1 THEN 1 ELSE 0 END AS p\n` +
      `FROM ${source} AS x\n)`;
    const sql = `\nLEFT JOIN ${table2} AS ${calendar.alias} ON ${calendar.alias}.d = ${placed.value}`;
    return { sql, outside: placed.outside };
  }

  /** `asked`: lo que la pregunta deja fuera. */
  async build(asked: readonly SourceCondition[] = []): Promise<BuiltSource> {
    const { engine, root } = this;
    // Lo que se compara a una fecha de la tabla va junto a la tabla. Lo demás, donde siempre.
    const own: SourceCondition[] = [];
    const filters: SourceCondition[] = [];
    for (const one of asked) {
      const moved = withColumns(one, (name) => this.ownDates.get(name));
      if (moved === null) filters.push(one);
      else own.push(moved);
    }
    for (const column of own.flatMap(presentIn)) this.bounded.add(column);
    const params: QueryParam[] = [];
    const flags: Flag[] = [...this.flags];
    let rootDays: DayOf | null = null;
    if (root.kind === "snapshot" && !(root.byHour && root.carry === null)) {
      rootDays = await engine.dayOf(root.table, root.date, root.dateKind);
    }
    let from = this.rootSql(params, rootDays, own);
    const marks: string[] = [];
    if (root.kind === "snapshot") {
      const alias = this.next("p");
      marks.push(`t0.${this.own}_dup AS ${alias}`);
      flags.push({ alias, name: root.table });
    }
    // En el orden en que se registraron: cada una nombra solo a las anteriores.
    for (const join of this.joins.values()) {
      const { sql, flag, outside } = await this.joinSql(join, params);
      from += sql;
      marks.push(`${join.alias}.p AS ${flag}`);
      flags.push({ alias: flag, name: join.step.relation });
      for (const condition of outside) {
        const stale = this.next("p");
        marks.push(`CASE WHEN ${condition} THEN 2 ELSE 0 END AS ${stale}`);
        flags.push({ alias: stale, name: join.step.relation });
      }
    }
    for (const calendar of this.calendars.values()) {
      const { sql, outside } = await this.calendarSql(calendar, params);
      from += sql;
      const flag = this.next("p");
      marks.push(`${calendar.alias}.p AS ${flag}`);
      flags.push({ alias: flag, name: engine.prepared.model.time?.calendar?.table ?? "calendar" });
      if (outside !== null) {
        const stale = this.next("p");
        marks.push(`CASE WHEN ${outside} THEN 2 ELSE 0 END AS ${stale}`);
        flags.push({ alias: stale, name: "calendar" });
      }
    }
    const columns = [...this.cells.values()].map(({ cell, sql }) => `${sql()} AS ${cell.alias}`);
    const first = [...columns, ...marks];
    let sql = `SELECT ${first.length === 0 ? "1 AS one" : first.join(", ")}\nFROM ${from}`;
    if (this.computedCells.length > 0) {
      const computed = this.computedCells.map(({ alias, sql: one }) => `${one} AS ${alias}`);
      sql = `SELECT l1.*, ${computed.join(", ")}\nFROM (\n${sql}\n) AS l1`;
    }
    const access: AccessDecision | null =
      !this.none && this.filters.length === 0 && this.masked.length === 0
        ? null
        : {
            rows: this.none
              ? { kind: "none" }
              : this.filters.length === 0
                ? { kind: "all" }
                : { kind: "filtered", filters: this.filters },
            masked: this.masked,
            hidden: [],
            required: [],
            compared: [],
          };
    const formulas = this.formulaCells.length > 0;
    if (formulas) {
      const { dialect } = engine;
      const barrier = dialect.formulas?.barrier;
      if (barrier === undefined) throw formulaNotInSource("barrier");
      // La política de cada tabla ya pasó por la puerta (`Engine.use`): aquí solo se escribe.
      const rows = accessibleRows({ sql, params }, dialect, access, filters);
      const { write, params: all } = formulaValues(dialect, rows.params);
      const calculated: string[] = [];
      const read: string[] = [];
      for (const { cell, raw, value } of this.formulaCells) {
        const written = writeFragment(value, write);
        const float = dialect.parameterTypes?.float ?? "double precision";
        const quoted = `l4.${raw}`;
        if (cell.type === "float") {
          // Ya es de precisión doble: escribirlo y volver a leerlo daría el mismo número.
          calculated.push(`CAST(${written} AS ${float}) AS ${raw}`);
          read.push(`CASE WHEN ${quoted} - ${quoted} = 0 THEN ${quoted} END AS ${cell.alias}`);
        } else {
          calculated.push(`${written} AS ${raw}`);
          read.push(`${this.read(cell.type, quoted)} AS ${cell.alias}`);
        }
      }
      const closed = (inner: string) => barrier.replaceAll("{0}", () => inner);
      const once = `SELECT l3.*, ${calculated.join(", ")}\nFROM (\n${closed(rows.sql)}\n) AS l3`;
      // La segunda barrera es para que cada fórmula se calcule una vez por fila, y no en cada lugar que
      // usa su resultado.
      sql = `SELECT l4.*, ${read.join(", ")}\nFROM (\n${closed(once)}\n) AS l4`;
      params.splice(0, params.length, ...all());
    }
    if (this.outerCells.length > 0) {
      const outer = this.outerCells.map(({ alias, sql: one }) => `${one} AS ${alias}`);
      let joins = "";
      const { conversion } = this;
      const rates = engine.prepared.model.rates;
      if (rates !== undefined && conversion !== null && conversion.range !== null) {
        const one = `l2.${conversion.day.alias}`;
        const source = await this.ratesTable(params, conversion);
        joins += `\nLEFT JOIN ${source} AS rf ON rf.d = ${one} AND rf.c = l2.${conversion.currency.alias}`;
        flags.push(this.ratesFlag(outer, "rf", rates.table));
        if (conversion.target !== rates.baseCurrency) {
          const again = await this.ratesTable(params, conversion);
          joins += `\nLEFT JOIN ${again} AS rt ON rt.d = ${one} AND rt.c = '${conversion.target}'`;
          flags.push(this.ratesFlag(outer, "rt", rates.table));
        }
      }
      sql = `SELECT l2.*, ${outer.join(", ")}\nFROM (\n${sql}\n) AS l2${joins}`;
    }
    return {
      query: { sql, params },
      tables: this.tables,
      summary: this.summary,
      access: formulas && access !== null ? { ...access, rows: { kind: "all" } } : access,
      filters: formulas ? [] : filters,
      applied: access,
      flags,
    };
  }

  private ratesFlag(outer: string[], alias: string, table: string): Flag {
    const flag = this.next("p");
    outer.push(`COALESCE(${alias}.p, 0) AS ${flag}`);
    return { alias: flag, name: table };
  }
}
