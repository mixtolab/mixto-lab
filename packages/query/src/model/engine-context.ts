/**
 * Lo que comparten las sentencias de una pregunta (ADR 0237 y 0272): en qué lugar se leen, cómo se mete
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
import type { SummaryPick } from "./summary";
import { bucketExpression, dateLiteral, dayStartLiteral, daysBetween, localDayOf } from "./time";
import type { ModelPlace } from "./types";

/** El día de un valor, escrito para la fuente. `outside`: la condición de que no se supo ponerlo. */
export type DayOf = (ref: string) => { readonly value: string; readonly outside: string | null };

/** Los datos cambiaron entre que se miró el rango de una fecha y que se sumó. */
export class StaleRange extends Error {}

/**
 * Una tabla no está en el lugar donde se venía leyendo, pero sí en otro que tienen todas las de
 * antes: la pregunta se responde de nuevo ahí, entera, para no juntar cifras de dos lugares.
 */
export class OtherPlace extends Error {
  constructor(readonly locations: ReadonlySet<string>) {
    super("The question has to be answered in another place");
  }
}

/**
 * Si el motor puede calcular en un lugar. Una fuente cuyo texto redondea los números aproximados
 * (`textRoundsFloats`) no calcula: las monedas y las cuentas saldrían de valores que no son los que
 * entrega el conector.
 */
const computes = ({ dialect: { grouping, parameters } }: ModelPlace): boolean =>
  grouping !== undefined && grouping.textRoundsFloats !== true && parameters.style !== "inline";

export class Engine {
  private readonly ranges = new Map<string, Promise<readonly [string, string] | null>>();
  /** El lugar donde se lee la pregunta: el que prefiere la primera tabla que entra. */
  private source: ModelPlace | null = null;
  /** Las tablas que la pregunta lee o va a leer. */
  private readonly reading = new Set<string>();
  private clock: { readonly settings: FormulaSettings; readonly timezone: string } | null = null;
  private readonly answers = new Map<string, Promise<unknown>>();
  private compared: ComparedPeriod | null = null;

  private constructor(
    readonly prepared: Prepared,
    /** Los lugares que tienen todas las tablas que ya entraron. `null`: todavía no entra ninguna. */
    private locations: ReadonlySet<string> | null,
  ) {}

  static async open(prepared: Prepared): Promise<Engine> {
    const engine = new Engine(prepared, null);
    engine.compared = await comparedPeriod(prepared, engine.formulaClock.settings.today);
    return engine;
  }

  /** La misma pregunta desde cero, solo en esos lugares. */
  within(locations: ReadonlySet<string>): Engine {
    const engine = new Engine(this.prepared, locations);
    engine.compared = this.compared;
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

  /** Los lugares de una tabla donde todavía se puede responder la pregunta. */
  private placesOf({ dataset }: PreparedTable): readonly ModelPlace[] {
    const { locations } = this;
    return (dataset?.places ?? []).filter(
      (place) => computes(place) && (locations === null || locations.has(place.location)),
    );
  }

  /** La primera tabla de la pregunta que no se puede leer de una copia: la que hay que guardar. */
  private withoutCopy(): string | undefined {
    return [...this.reading].find((name) => {
      const { dataset, broken } = this.table(name);
      if (dataset === null || broken) return false;
      return !dataset.places.some((place) => place.saved && computes(place));
    });
  }

  /** Deja solo los lugares que tiene esta tabla, y si ya se leía en otro, la pregunta se muda. */
  private narrow(places: readonly ModelPlace[]): void {
    this.locations = new Set(places.map((place) => place.location));
    if (this.source !== null && !this.locations.has(this.source.location)) {
      throw new OtherPlace(this.locations);
    }
  }

  /**
   * Las tablas que la pregunta va a leer, antes de la primera sentencia: así una que no está en el
   * lugar elegido lo cambia sin haber leído nada. No falla: si a una le falta un lugar, lo dice `use`
   * al leerla.
   */
  expect(names: Iterable<string>): void {
    for (const name of names) {
      const table = this.table(name);
      this.reading.add(name);
      const places = table.broken ? [] : this.placesOf(table);
      if (places.length > 0) this.narrow(places);
    }
  }

  /** Una tabla que entra a una sentencia: en el mismo lugar que las demás, con su política sana. */
  use(name: string): { readonly table: PreparedTable; readonly place: ModelPlace } {
    const table = this.table(name);
    if (table.dataset === null || table.broken) throw modelError("unknown_name", { name });
    this.reading.add(name);
    const places = this.placesOf(table);
    const [preferred] = places;
    if (preferred === undefined) {
      throw modelError("needs_saved_copy", { table: this.withoutCopy() ?? name });
    }
    this.narrow(places);
    this.source ??= preferred;
    const { location } = this.source;
    const place = places.find((one) => one.location === location) ?? preferred;
    checkPolicy(table);
    return { table, place };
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
    const { place } = this.use(name);
    const compiled = place.compile(params.length + 1, name);
    params.push(...compiled.params);
    const inner = withoutOrder(withoutSeparator(compiled.sql, place.dialect), place.dialect);
    return `(\n${inner}\n)`;
  }

  /**
   * La consulta de un resumen entre paréntesis, en lugar de la de su detalle (ADR 0286). Se lee en el
   * mismo lugar que el detalle: `chooseSummary` ya lo miró.
   */
  embedSummary(pick: SummaryPick, detail: string, params: QueryParam[]): string {
    const { place } = pick.summary;
    if (this.source === null || place.location !== this.source.location) {
      throw modelError("needs_saved_copy", { table: detail });
    }
    const compiled = place.compile(params.length + 1, detail);
    params.push(...compiled.params);
    const inner = withoutOrder(withoutSeparator(compiled.sql, place.dialect), place.dialect);
    return `(\n${inner}\n)`;
  }

  /**
   * Corre una sentencia, que lee esas tablas y, en lugar de alguna, ese resumen. Un resultado cortado no
   * sirve para calcular nada.
   */
  async run(
    query: CompiledQuery,
    access: AccessDecision | null,
    tables: Iterable<string>,
    summary: SummaryPick | null = null,
  ): Promise<readonly Row[]> {
    if (this.source === null) throw modelError("needs_saved_copy");
    const datasets = [...tables].map((name) => this.table(name).definition.datasetId);
    if (summary !== null) datasets.push(summary.summary.datasetId);
    const { rows, truncated } = await this.prepared.input.run({
      location: this.source.location,
      datasets: [...new Set(datasets)],
      query,
      access,
      governed: this.prepared.governed || summary?.governed === true,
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
    const { place } = this.use(table);
    const type = this.columnType(table, column);
    return this.rangeIn(place, place.compile(1, table), column, type, (query) =>
      this.run(query, null, [table]),
    );
  }

  /** El primer y el último valor de una columna de esa consulta, leída con `run`. */
  private async rangeIn(
    place: ModelPlace,
    source: CompiledQuery,
    column: string,
    type: CommonType,
    run: (query: CompiledQuery) => Promise<readonly Row[]>,
  ): Promise<readonly [string, string] | null> {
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
      source,
      place.dialect,
      null,
    );
    const [row] = await run(query);
    const min = (row?.[0] ?? null) as CommonValue;
    const max = (row?.[1] ?? null) as CommonValue;
    return typeof min === "string" && typeof max === "string" ? [min, max] : null;
  }

  /**
   * El primer y el último valor de una columna de un resumen, o `null` sin ninguno. Si agrupa tal cual
   * por una fecha del detalle, tiene sus mismos valores: se revisa igual que en el detalle que traiga
   * zona solo si se declaró `instant`, y se dan sus días en la zona del modelo. Si agrupa por período,
   * son los primeros días de sus períodos.
   */
  async summaryRange(
    pick: SummaryPick,
    detail: string,
    column: string,
    kind: DataModelDateKind | null,
  ): Promise<readonly [string, string] | null> {
    const own = pick.columns.get(column);
    if (own === undefined) throw modelError("unknown_name", { name: column });
    const type = own.kind === "same" ? own.type : "date";
    const key = JSON.stringify(["summary", pick.summary.datasetId, own.column]);
    let known = this.ranges.get(key);
    if (known === undefined) {
      const { place } = pick.summary;
      const source = place.compile(1, detail);
      known = this.rangeIn(place, source, own.column, type, (query) =>
        this.run(query, null, [], pick),
      );
      this.ranges.set(key, known);
    }
    const range = await known;
    if (range === null || type !== "datetime") return range;
    if (range[0].endsWith("Z") !== (kind === "instant")) {
      throw modelError("date_type_mismatch", { table: detail, column });
    }
    if (kind === null) return range;
    return [localDayOf(range[0], kind, this.zone), localDayOf(range[1], kind, this.zone)];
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
