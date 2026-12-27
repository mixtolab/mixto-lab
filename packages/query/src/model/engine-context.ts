/**
 * Lo que comparten las sentencias de una pregunta (ADR 0237): en qué fuente se leen, cómo se mete
 * la consulta de un dataset dentro de otra, y lo que hay que mirar en los datos antes de escribir
 * (entre qué días está una columna de fecha, para poner sus períodos en el texto).
 */
import {
  type CommonType,
  type CommonValue,
  columnValueSql,
  type QueryParam,
  type Row,
  type SqlDialect,
} from "@mixto/connectors";
import { type AccessDecision, zoneClock } from "@mixto/core";
import type { DataModelDateKind } from "@mixto/core/data-model";
import type { FormulaSettings } from "@mixto/core/formula";
import type { CompiledQuery } from "../compile";
import { addDays } from "../dates";
import {
  compilePushdown,
  type SourceColumnRef,
  type SourceCondition,
  withoutOrder,
  withoutSeparator,
} from "../pushdown";
import { shapeError } from "../shape";
import { type ComparedPeriod, comparedPeriod } from "./compared";
import { modelError } from "./errors";
import { checkPolicy, type Prepared, type PreparedTable } from "./prepare";
import { bucketExpression, dateLiteral, dayStartLiteral, daysBetween, localDayOf } from "./time";
import type { ModelDataset } from "./types";

/** El día de un valor, escrito para la fuente. `outside`: la condición de que no se supo ponerlo. */
export type DayOf = (ref: string) => { readonly value: string; readonly outside: string | null };

/** Los datos cambiaron entre que se miró el rango de una fecha y que se sumó. */
export class StaleRange extends Error {}

export class Engine {
  private readonly ranges = new Map<string, Promise<readonly [string, string] | null>>();
  private source: { readonly location: string; readonly dialect: SqlDialect } | null = null;
  private clock: { readonly settings: FormulaSettings; readonly timezone: string } | null = null;
  private readonly answers = new Map<string, Promise<unknown>>();
  private compared: ComparedPeriod | null = null;

  private constructor(readonly prepared: Prepared) {}

  static async open(prepared: Prepared): Promise<Engine> {
    const engine = new Engine(prepared);
    engine.compared = await comparedPeriod(prepared, engine.formulaClock.settings.today);
    return engine;
  }

  /** Contra qué período se compara la pregunta, o `null` si contra ninguno. */
  get period(): ComparedPeriod | null {
    return this.compared;
  }

  /** Lo que se mira una sola vez por pregunta: todos los que pregunten reciben lo mismo. */
  once<T>(key: string, read: () => Promise<T>): Promise<T> {
    let known = this.answers.get(key) as Promise<T> | undefined;
    if (known === undefined) {
      known = read();
      this.answers.set(key, known);
    }
    return known;
  }

  get zone(): string {
    // Sin `time` no hay instantes (lo revisa el modelo): la zona no se usa.
    return this.prepared.model.time?.zone ?? "UTC";
  }

  /** La zona, la semana y el día de hoy con que se calculan las fórmulas. */
  get formulaClock(): { readonly settings: FormulaSettings; readonly timezone: string } {
    if (this.clock === null) {
      const { model, input } = this.prepared;
      const timezone = model.time?.zone ?? input.workspace.timezone;
      const zone = zoneClock(timezone);
      const settings: FormulaSettings = {
        zone,
        weekStart: model.time?.weekStart ?? input.workspace.weekStart,
        today: zone.dateAt(input.now.getTime()),
      };
      this.clock = { settings, timezone };
    }
    return this.clock;
  }

  table(name: string): PreparedTable {
    const table = this.prepared.tables.get(name);
    if (table === undefined) throw modelError("unknown_name", { name });
    return table;
  }

  /** El dataset de una tabla que entra a una sentencia: en la misma fuente, con su política sana. */
  use(name: string): { readonly table: PreparedTable; readonly dataset: ModelDataset } {
    const table = this.table(name);
    const { dataset } = table;
    if (dataset === null || table.broken) throw modelError("unknown_name", { name });
    const { dialect, location } = dataset;
    // Una fuente cuyo texto redondea los números aproximados (`textRoundsFloats`) no calcula
    // aquí: las monedas y las cuentas saldrían de valores que no son los que entrega el conector.
    const { grouping } = dialect;
    if (
      grouping === undefined ||
      grouping.textRoundsFloats === true ||
      dialect.parameters.style === "inline"
    ) {
      throw modelError("needs_saved_copy", { table: name });
    }
    this.source ??= { location, dialect };
    if (this.source.location !== location) throw modelError("needs_saved_copy", { table: name });
    checkPolicy(table);
    return { table, dataset };
  }

  get dialect(): SqlDialect {
    if (this.source === null) throw modelError("needs_saved_copy");
    return this.source.dialect;
  }

  /** Una columna ya citada, como la entregaría el conector. */
  columnValue(type: CommonType, quoted: string): string {
    if (this.dialect.grouping === undefined) throw modelError("needs_saved_copy");
    return columnValueSql(this.dialect, type, quoted);
  }

  columnType(table: string, column: string): CommonType {
    const found = this.table(table).columns.get(column);
    if (found === undefined) throw modelError("unknown_name", { name: column });
    return found.type;
  }

  /** La consulta del dataset entre paréntesis, con sus valores después de los que ya hay. */
  embed(name: string, params: QueryParam[]): string {
    const { dataset } = this.use(name);
    const compiled = dataset.compile(params.length + 1, name);
    params.push(...compiled.params);
    const inner = withoutOrder(withoutSeparator(compiled.sql, dataset.dialect), dataset.dialect);
    return `(\n${inner}\n)`;
  }

  /** Corre una sentencia. Un resultado cortado no sirve para calcular nada. */
  async run(query: CompiledQuery, access: AccessDecision | null): Promise<readonly Row[]> {
    if (this.source === null) throw modelError("needs_saved_copy");
    const { rows, truncated } = await this.prepared.input.run({
      location: this.source.location,
      query,
      access,
      governed: this.prepared.governed,
    });
    if (truncated) throw shapeError("truncated_input", { cause: "too_many_groups" });
    return rows;
  }

  /**
   * El primer y el último valor de una columna de fecha, o `null` sin ninguno. De paso revisa que
   * sus valores traigan zona solo si se declaró `instant`. Se mira sin permisos: solo pone los
   * bordes en el texto, y nada de esto se entrega.
   */
  async checkKind(
    table: string,
    column: string,
    kind: DataModelDateKind,
  ): Promise<readonly [string, string] | null> {
    const key = JSON.stringify([table, column]);
    let known = this.ranges.get(key);
    if (known === undefined) {
      known = this.readRange(table, column);
      this.ranges.set(key, known);
    }
    const range = await known;
    if (
      range !== null &&
      this.columnType(table, column) === "datetime" &&
      range[0].endsWith("Z") !== (kind === "instant")
    ) {
      throw modelError("date_type_mismatch", { table, column });
    }
    return range;
  }

  /** El primer y el último día, en la zona del modelo. */
  async dateRange(
    table: string,
    column: string,
    kind: DataModelDateKind,
  ): Promise<readonly [string, string] | null> {
    const range = await this.checkKind(table, column, kind);
    if (range === null) return null;
    return [localDayOf(range[0], kind, this.zone), localDayOf(range[1], kind, this.zone)];
  }

  private async readRange(
    table: string,
    column: string,
  ): Promise<readonly [string, string] | null> {
    const { dataset } = this.use(table);
    const type = this.columnType(table, column);
    // Con los límites puestos como filtro, la columna va tal cual: el primero y el último los da su
    // índice, si lo tiene, sin recorrer la tabla.
    const ref: SourceColumnRef = { name: column, type, clean: true };
    const [first, last] =
      type === "date"
        ? ["0001-01-01", "9999-12-31"]
        : ["0001-01-01T00:00:00", "9999-12-31T23:59:59.999999"];
    const bound = (op: ">=" | "<=", value: string): SourceCondition => ({
      kind: "compare",
      column: ref,
      op,
      to: { type, value },
    });
    const query = compilePushdown(
      {
        filters: [bound(">=", first), bound("<=", last)],
        select: {
          kind: "groups",
          keys: [],
          measures: [
            { agg: "min", column: ref },
            { agg: "max", column: ref },
          ],
        },
        keepOrder: false,
      },
      dataset.compile(1, table),
      dataset.dialect,
      null,
    );
    const [row] = await this.run(query, null);
    const min = (row?.[0] ?? null) as CommonValue;
    const max = (row?.[1] ?? null) as CommonValue;
    return typeof min === "string" && typeof max === "string" ? [min, max] : null;
  }

  /** Cómo se escribe el día en que cae un valor de esa columna. */
  async dayOf(table: string, column: string, kind: DataModelDateKind): Promise<DayOf> {
    if (this.columnType(table, column) === "date") return (ref) => ({ value: ref, outside: null });
    const range = await this.dateRange(table, column, kind);
    const { dialect } = this;
    if (kind === "local") {
      // `CAST(... AS date)` es del estándar: no hace falta una función de cada motor.
      const named = dialect.parameterTypes?.date ?? "date";
      return (ref) => ({ value: `CAST(${ref} AS ${named})`, outside: null });
    }
    const days = range === null ? [] : daysBetween(range[0], range[1]);
    const after = range === null ? [] : [addDays(range[1], 1)];
    const bounds = [...days, ...after].map((day) =>
      dayStartLiteral(dialect, day, "instant", this.zone),
    );
    const labels = days.map((day) => dateLiteral(dialect, day));
    return (ref) => bucketExpression(ref, bounds, labels);
  }
}
