/**
 * Una tabla de hechos frente a una pregunta (ADR 0225, regla 3.1: cada una se agrega sola):
 * cómo se corta y se filtra, qué medidas se pueden dar y qué filas le tocan a quien pide.
 */
import { type CommonType, isCommonValue, toCommonValue } from "@mixto/connectors";
import { type FormulaSqlOptions, formulaSql, formulaSummarySql } from "@mixto/connectors/formula";
import {
  AppError,
  type DatasetColumn,
  type DatasetColumnFormat,
  type RowFilter,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAggregateMeasure,
  type DataModelDateKind,
  type DataModelErrorCode,
  type DataModelQuestion,
  dataModelPaths,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import {
  checkFormula,
  emptyOperands,
  type FormulaCallNode,
  type FormulaKind,
  type FormulaMagnitude,
  type FormulaNode,
  namesIn,
} from "@mixto/core/formula";
import { isCalendarDate } from "../dates";
import type { SourceMeasure } from "../pushdown";
import { shapeError } from "../shape";
import { type ComparedLevel, type ComparedPeriod, dropsUnpaired, keepsGrain } from "./compared";
import type { Engine } from "./engine-context";
import { modelError, questionError } from "./errors";
import { ownClass, type Prepared, type PreparedTable } from "./prepare";
import { allSimplePaths, modelSteps } from "./routes";
import { type DateRef, type Path, pathKey, type Spot } from "./source";
import { calendarLevels, canCut, isPeriodLevel, type PeriodLevel, periodStart } from "./time";

export type Filter = DataModelQuestion["filters"][number];

/** La fecha de una tabla de hechos para esta pregunta: la suya, o la otra que se pidió. */
export interface FactDate {
  readonly column: string;
  readonly kind: DataModelDateKind;
  readonly grain: string;
}

/** De dónde sale un corte (o lo que un filtro compara). */
export type Target =
  | {
      readonly kind: "column";
      readonly path: Path;
      readonly column: string;
      readonly dateKind: DataModelDateKind | null;
    }
  | {
      readonly kind: "bucket";
      readonly path: Path;
      readonly column: string;
      readonly dateKind: DataModelDateKind;
      readonly level: PeriodLevel;
    }
  | { readonly kind: "calendar"; readonly date: DateRef; readonly column: string };

export interface Cut {
  readonly name: string;
  /** `null`: la columna le llega vacía a quien pide, y no se agrupa por ella. */
  readonly target: Target | null;
  readonly type: CommonType;
  /** Sale de la fecha de la fila: en una foto, es la fecha de la foto. */
  readonly ofTime: boolean;
}

export interface Condition {
  readonly filter: Filter;
  readonly target: Target;
  readonly ofTime: boolean;
  /** En el otro período, mira el día con que se compara la fila y no el suyo. */
  readonly placed: boolean;
}

export interface Unavailable {
  readonly reason: DataModelErrorCode;
  readonly name: string | null;
}

export interface FactPlan {
  readonly table: PreparedTable;
  readonly date: FactDate | null;
  readonly cuts: readonly Cut[];
  readonly conditions: readonly Condition[];
  /** Sus filas son las del período con que se compara. `null`: las de la pregunta. */
  readonly compared: ComparedPeriod | null;
  /** Si algo de la pregunta no alcanza a la tabla: ninguna de sus medidas se entrega. */
  readonly unavailable: Unavailable | null;
}

/** Hasta dónde se junta un corte por la fecha de la fila: su período, o el día. */
export const levelOf = (target: Target): ComparedLevel =>
  target.kind === "bucket" ? target.level : null;

/** Una foto por día: su fecha es un día, aunque su columna sea un momento. */
const isDaily = ({ definition }: PreparedTable): boolean =>
  definition.kind === "snapshot" &&
  (definition.date.grain !== "hour" || definition.gaps === "carry");

/** Si en el otro período quedan fuera los días que no se comparan con ninguno. */
export function pairedOnly({ compared, cuts, conditions }: FactPlan): boolean {
  if (compared === null) return false;
  return (
    compared.onlyPaired ||
    conditions.some((one) => one.placed) ||
    cuts.some(({ ofTime, target }) => ofTime && target !== null && dropsUnpaired(levelOf(target)))
  );
}

// ── La fecha de la tabla ───────────────────────────────────────────────────────────────

export function factDate(engine: Engine, fact: string): FactDate | null {
  const { definition } = engine.table(fact);
  if (definition.kind === "rows") {
    for (const name of engine.prepared.question.relations) {
      const other = Object.hasOwn(definition.otherDates ?? {}, name)
        ? definition.otherDates?.[name]
        : undefined;
      if (other !== undefined) return other;
    }
  }
  return definition.date ?? null;
}

/** La primera y la última fecha del período de `grain` son bordes: un filtro no lo puede partir. */
function alignedWithGrain(engine: Engine, grain: string, filter: Filter): boolean {
  if (grain === "day" || grain === "hour" || !("value" in filter)) return true;
  // Un nivel propio no tiene un largo que se pueda calcular sin mirar el calendario.
  const time = engine.prepared.model.time;
  if (!isPeriodLevel(grain) || time === undefined) return false;
  const start = (value: unknown) =>
    isCalendarDate(value) && periodStart(value, grain, time) === value;
  const end = (value: unknown) => {
    if (!isCalendarDate(value)) return false;
    if (value === "9999-12-31") return true;
    const next = new Date(`${value}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return start(next.toISOString().slice(0, 10));
  };
  const list = Array.isArray(filter.value) ? filter.value : [filter.value];
  switch (filter.op) {
    case "gte":
    case "lt":
      return start(filter.value);
    case "lte":
    case "gt":
      return end(filter.value);
    case "between":
      return start(list[0]) && end(list[1]);
    case "eq":
    case "in":
      // Igual a un día es pedir un día: solo si el período es de un día, y no lo es.
      return false;
    case "ne":
    case "not_in":
      return false;
    default:
      return true;
  }
}

// ── Cortes y filtros ───────────────────────────────────────────────────────────────────

const RANGES: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte", "between"]);

/** Los valores de un filtro tienen que ser del tipo de su columna. */
function checkValues(filter: Filter, type: CommonType, name: string): void {
  if (!("value" in filter)) return;
  const bad = () => {
    throw shapeError("invalid_value", { field: name });
  };
  if (type === "json" || type === "binary") bad();
  if (type === "text" && RANGES.has(filter.op)) {
    throw questionError("filter_not_supported", { field: name, op: filter.op });
  }
  for (const value of Array.isArray(filter.value) ? filter.value : [filter.value]) {
    const fits = (() => {
      switch (type) {
        case "integer":
        case "decimal":
          if (typeof value === "number") return Number.isFinite(value);
          return typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
        case "float":
          return typeof value === "number" && Number.isFinite(value);
        case "datetime":
          return isCalendarDate(value) || isCommonValue("datetime", value);
        case "date":
          return isCalendarDate(value);
        default:
          return isCommonValue(type, value);
      }
    })();
    if (!fits) bad();
    if (type === "integer" || type === "decimal") toCommonValue("decimal", String(value));
  }
}

/** Si un filtro sobre una fecha compara días, y no momentos. */
const ofDays = (filter: Filter): boolean =>
  !("value" in filter) ||
  (Array.isArray(filter.value) ? filter.value : [filter.value]).every(isCalendarDate);

class Refused extends Error {
  constructor(readonly unavailable: Unavailable) {
    super(unavailable.reason);
  }
}
/** Quien pide no puede ver una de las columnas. */
class Restricted extends Error {}

/**
 * Si de una tabla con un dato cada `grain` se puede leer esa columna del calendario. El calendario no dice de
 * qué detalle es cada columna: un nivel, sí.
 */
function calendarFits(model: DataModel, grain: string, column: string): boolean {
  const level = model.time?.calendar?.levels.find((one) => one.column === column)?.name;
  return level === undefined ? grain === "day" || grain === "hour" : canCut(model, grain, level);
}

/**
 * Cómo llega una tabla de hechos a cada corte y filtro de la pregunta. `kept`: solo esos cortes, por su
 * posición (los que conserva un `TOTAL`). `moved`: en el período con que se compara la pregunta.
 */
export function planFact(
  engine: Engine,
  fact: string,
  kept: readonly number[],
  moved: boolean,
): FactPlan {
  const compared = moved ? engine.period : null;
  const { prepared } = engine;
  const { model, question } = prepared;
  const table = engine.table(fact);
  const date = factDate(engine, fact);
  const calendar = model.time?.calendar;
  const levels = calendarLevels(model);
  const refuse = (reason: DataModelErrorCode, name: string | null): never => {
    throw new Refused({ reason, name });
  };

  /** El camino a una tabla, con sus relaciones sanas. */
  const reach = (to: string, name: string): Path => {
    const found = prepared.route(fact, to);
    if (found.kind === "none") return refuse("grain_not_available", name);
    if (found.kind === "ambiguous") {
      throw modelError("ambiguous_path", {
        from: fact,
        to,
        paths: found.paths.map((steps) => steps.map((step) => step.relation)),
      });
    }
    for (const step of found.steps) {
      if (prepared.brokenRelations.has(step.relation)) {
        throw modelError("unknown_name", { name: step.relation });
      }
    }
    return found.steps;
  };

  const own = (name: string): FactDate => date ?? refuse("grain_not_available", name);

  /** La clase de la columna para quien pide: una oculta no existe. */
  const classOf = (at: string, column: string, name: string) => {
    const found = prepared.classOf(at, column);
    if (found === "hidden") throw modelError("unknown_name", { name });
    return found === "sensitive" ? "masked" : "normal";
  };

  type Found = { target: Target; behind: [string, string][]; type: CommonType; ofTime: boolean };

  /**
   * Si quien pide no puede ver alguna de las columnas que hay detrás. Lo que dice el calendario de un día
   * dice algo de la fecha por la que se llega a él, así que esa fecha también cuenta.
   */
  const masked = (behind: Found["behind"], name: string): boolean =>
    behind.map(([at, column]) => classOf(at, column, name)).includes("masked");

  /** Qué columna hay detrás de un nombre de dimensión, con su camino. */
  const resolve = (name: string, level: string | undefined): Found => {
    const common = model.time?.dimension === name;
    const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
    if (!common && (dimension === undefined || prepared.brokenDimensions.has(name))) {
      throw modelError("unknown_name", { name });
    }

    if (calendar !== undefined && dimension?.table === calendar.table) {
      const when = own(name);
      if (!calendarFits(model, when.grain, dimension.column)) refuse("grain_not_available", name);
      if (prepared.brokenCalendar) throw modelError("unknown_name", { name });
      const type = engine.columnType(calendar.table, dimension.column);
      const target: Target = {
        kind: "calendar",
        date: { path: [], column: when.column, kind: when.kind },
        column: dimension.column,
      };
      const behind: Found["behind"] = [
        [calendar.table, dimension.column],
        [fact, when.column],
      ];
      return { target, behind, type, ofTime: true };
    }

    const path = common || dimension === undefined ? [] : reach(dimension.table, name);
    const at = common || dimension === undefined ? fact : dimension.table;
    const column = common || dimension === undefined ? own(name).column : dimension.column;
    const ofTime = path.length === 0 && date !== null && column === date.column;
    const dateKind = ofTime ? date.kind : (dimension?.date ?? null);
    if (level !== undefined && dateKind !== null) {
      if (ofTime && !canCut(model, date.grain, level)) refuse("grain_not_available", name);
      if (levels.includes(level)) {
        const spec = calendar?.levels.find((one) => one.name === level);
        if (calendar === undefined || spec === undefined || prepared.brokenCalendar) {
          throw modelError("unknown_name", { name: level });
        }
        const target: Target = {
          kind: "calendar",
          date: { path, column, kind: dateKind },
          column: spec.column,
        };
        const type = engine.columnType(calendar.table, spec.column);
        const behind: Found["behind"] = [
          [at, column],
          [calendar.table, spec.column],
        ];
        return { target, behind, type, ofTime };
      }
      if (!isPeriodLevel(level)) return refuse("grain_not_available", name);
      const target: Target = { kind: "bucket", path, column, dateKind, level };
      return { target, behind: [[at, column]], type: "date", ofTime };
    }
    const target: Target = { kind: "column", path, column, dateKind };
    return { target, behind: [[at, column]], type: engine.columnType(at, column), ofTime };
  };

  let unavailable: Unavailable | null = null;
  const cuts: Cut[] = [];
  const conditions: Condition[] = [];
  for (const { dimension: name, level } of kept.flatMap((at) => question.by[at] ?? [])) {
    try {
      const found = resolve(name, level);
      // Un momento suelto no tiene con cuál compararse: solo su día.
      if (compared !== null && found.ofTime && found.type === "datetime" && !isDaily(table)) {
        refuse("grain_not_available", name);
      }
      const target = masked(found.behind, name) ? null : found.target;
      cuts.push({ name, target, type: found.type, ofTime: found.ofTime });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      unavailable ??= error.unavailable;
    }
  }
  const common = model.time?.dimension;
  const fetch = compared?.fetch ?? null;
  // Los días que se piden del otro período van en lugar de los de la pregunta.
  const filters: readonly Filter[] =
    fetch === null || common === undefined
      ? question.filters
      : [
          { field: common, op: "between", value: [fetch.from, fetch.to] },
          ...question.filters.filter((one) => one.field !== common),
        ];
  for (const filter of filters) {
    const name = filter.field;
    try {
      // Un filtro compara la columna, no su período.
      const found = resolve(name, undefined);
      if (masked(found.behind, name)) throw shapeError("field_masked", { field: name });
      checkValues(filter, found.type, name);
      if (found.ofTime && date !== null) {
        if (found.target.kind === "column" && !alignedWithGrain(engine, date.grain, filter)) {
          refuse("grain_not_available", name);
        }
        if (compared !== null && !keepsGrain(compared, date.grain, model.time ?? null)) {
          refuse("grain_not_available", name);
        }
      }
      const placed = compared !== null && found.ofTime && name !== common;
      if (placed && found.target.kind === "column" && !ofDays(filter)) {
        throw questionError("date_filter_not_comparable", { field: name });
      }
      conditions.push({ filter, target: found.target, ofTime: found.ofTime, placed });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      unavailable ??= error.unavailable;
    }
  }
  return { table, date, cuts, conditions, compared, unavailable };
}

// ── Medidas ────────────────────────────────────────────────────────────────────────────

export type CurrencySource =
  | { readonly kind: "fixed"; readonly currency: string }
  | {
      readonly kind: "columns";
      readonly columns: readonly Spot[];
      readonly fallback: string | null;
    };

/** Una columna que se agrega tal cual. */
export interface ColumnInput extends Spot {
  readonly kind: "column";
  readonly type: CommonType;
}

/** Una columna que nombra una fórmula, desde la tabla que se agrega. */
export interface FormulaColumnAt extends Spot {
  /** Solo de una `datetime`: cómo se declaró en el modelo. */
  readonly dateKind: DataModelDateKind | null;
}

/** Lo que se agrega es una fórmula por fila (ADR 0251). */
export interface FormulaInput {
  readonly kind: "formula";
  readonly summary: FormulaCallNode;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly type: CommonType;
  readonly columns: readonly FormulaColumnAt[];
  /** La fórmula que dice en qué filas faltaba una parte, o `null` si nunca. */
  readonly missing: {
    readonly formula: FormulaNode;
    readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  } | null;
  /** La moneda está abajo (kilos por dólar): al convertir se divide por la tasa. */
  readonly inverse: boolean;
}

/** Lo que la fuente resume: una medida que junta una columna, o un resumen de una fórmula. */
export interface MeasurePlan {
  /** Con qué nombre vuelve su resultado. */
  readonly name: string;
  readonly table: string;
  readonly agg: SourceMeasure["agg"];
  /** Cómo se junta en el tiempo, si es de fotos. */
  readonly overTime: DataModelAggregateMeasure["overTime"];
  /** `null` al contar filas. */
  readonly value: ColumnInput | FormulaInput | null;
  /**
   * De dónde sale la moneda de cada fila; `null` si no es un monto con moneda. Una cuenta que va con un monto
   * separado por moneda también la lleva, para separarse igual (`separate`).
   */
  readonly currency: CurrencySource | null;
  /** Hay que llevar cada fila a la moneda pedida. */
  readonly converts: boolean;
  /** La forma de la cifra, ya con lo que dice su columna (ADR 0223). */
  readonly format: DataModelAggregateMeasure["format"];
  /** Cómo se escribe: viaja en la columna de la respuesta. */
  readonly shown: ColumnShape;
}

/** Cómo se escribe una columna de la respuesta. */
export interface ColumnShape {
  readonly format?: DatasetColumnFormat;
  readonly decimals?: number;
}

export type MeasureOutcome =
  | { readonly kind: "ok"; readonly plan: MeasurePlan }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable }
  | { readonly kind: "restricted" };

type MeasureFormat = DataModelAggregateMeasure["format"];
/** De dónde sale una moneda, como lo dice el modelo. */
export type ModelCurrency = Extract<MeasureFormat, { kind: "currency" }>["currency"];

const MAGNITUDE_KEPT: ReadonlySet<string> = new Set(["sum", "avg", "min", "max"]);

/**
 * En qué va la cifra de una medida (ADR 0223): lo que dice el modelo y, si no dice moneda ni
 * unidad, lo que dice la columna del dataset que agrega. Contar no hereda nada. `conflict`: los dos
 * dicen y no es lo mismo, así que no hay cómo saber en qué están los números y no se entregan.
 */
function measureFormat(
  prepared: Prepared,
  measure: DataModelAggregateMeasure,
): { readonly format: MeasureFormat } | "conflict" {
  const { format, value } = measure;
  if (value.agg === "count_rows" || !MAGNITUDE_KEPT.has(value.agg)) return { format };
  const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
  const column = prepared.tables.get(table)?.columns.get(value.column);
  const money = column?.format === "currency";
  const named = money ? (column.currency ?? null) : null;
  const unit = column?.format === "number" ? (column.unit ?? null) : null;

  if (format === undefined || (format.kind === "number" && format.unit === undefined)) {
    if (money) {
      const currency =
        named === null
          ? { kind: "workspace" as const }
          : { kind: "fixed" as const, currency: named };
      return { format: { kind: "currency", currency } };
    }
    return { format: unit === null ? format : { ...format, kind: "number", unit } };
  }
  if (format.kind === "number") {
    return money || (unit !== null && unit !== format.unit) ? "conflict" : { format };
  }
  if (format.kind !== "currency") return { format };
  if (unit !== null) return "conflict";
  // Una columna de montos que no nombra su moneda no contradice a la que declara el modelo.
  if (named === null) return { format };
  const source = format.currency;
  const own = prepared.input.workspace.currency;
  const agrees =
    (source.kind === "fixed" && source.currency === named) ||
    (source.kind === "workspace" && (own === null || own === named));
  if (!agrees) return "conflict";
  return { format: { ...format, currency: { kind: "fixed", currency: named } } };
}

/**
 * Cómo se escribe la cifra de una medida: lo que dice el modelo (ya con su moneda y su unidad) y, en
 * lo que no dice, la columna que agrega. Contar no hereda nada.
 */
function shownShape(
  prepared: Prepared,
  measure: DataModelAggregateMeasure,
  said: MeasureFormat,
  converts: boolean,
): ColumnShape {
  const { value } = measure;
  let column: DatasetColumn | undefined;
  if (value.agg !== "count_rows" && MAGNITUDE_KEPT.has(value.agg)) {
    const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
    column = prepared.tables.get(table)?.columns.get(value.column);
  }
  // «Sin separador de miles» es un número: los decimales del modelo no le devuelven el separador.
  const kind = column?.format === "plain" ? "number" : column?.format;
  const format =
    said === undefined || (column?.format === "plain" && said.kind === "number")
      ? (column?.format ?? said?.kind)
      : said.kind;
  // Al convertir, los decimales de la columna eran los de otra moneda: mandan los de la nueva.
  const inherits = !converts && (said === undefined || said.kind === kind);
  const decimals = said?.decimals ?? (inherits ? column?.decimals : undefined);
  return {
    ...(format === undefined || format === null ? {} : { format }),
    ...(decimals === undefined || decimals === null ? {} : { decimals }),
  };
}

const refuse = (reason: DataModelErrorCode, name: string | null = null): never => {
  throw new Refused({ reason, name });
};

/** Lo que una medida necesita de su tabla de hechos: caminos, columnas que se ven, moneda. */
class MeasurePlanner {
  constructor(
    private readonly engine: Engine,
    private readonly fact: FactPlan,
  ) {}

  /** El camino a una tabla, con todo sano. */
  reach(to: string): Path {
    const { prepared } = this.engine;
    const from = this.fact.table.name;
    const found = prepared.route(from, to);
    if (found.kind === "none") return refuse("grain_not_available", to);
    if (found.kind === "ambiguous") {
      throw modelError("ambiguous_path", {
        from,
        to,
        paths: found.paths.map((steps) => steps.map((step) => step.relation)),
      });
    }
    const broken = found.steps.find((step) => prepared.brokenRelations.has(step.relation));
    if (broken !== undefined || prepared.tables.get(to)?.broken === true) {
      return refuse("unknown_name", broken?.relation ?? to);
    }
    return found.steps;
  }

  /** Quien pide tiene que ver la columna: si no, no hay medida. */
  see(table: string, column: string): void {
    if (ownClass(this.engine.prepared.tables.get(table), column) !== "normal") {
      throw new Restricted();
    }
  }

  /** La fecha por la que se llega a una columna del calendario. */
  day(calendar: string, column: string): DateRef {
    const { prepared } = this.engine;
    const { date, table } = this.fact;
    if (date === null || !calendarFits(prepared.model, date.grain, column)) {
      return refuse("grain_not_available", column);
    }
    if (prepared.brokenCalendar || prepared.tables.get(calendar)?.broken === true) {
      return refuse("unknown_name", calendar);
    }
    // Lo que dice el calendario de un día dice algo de la fecha.
    this.see(table.name, date.column);
    return { path: [], column: date.column, kind: date.kind };
  }

  column(table: string, column: string): ColumnInput {
    const calendar = this.engine.prepared.model.time?.calendar?.table;
    const byDay = table === calendar && table !== this.fact.table.name;
    const day = byDay ? this.day(table, column) : null;
    const path = byDay ? [] : this.reach(table);
    this.see(table, column);
    const type = this.engine.columnType(table, column);
    return { kind: "column", table, path, day, column, type };
  }

  /** De dónde sale la moneda de cada fila, o `null` si no hay cómo saberlo. */
  currency(source: ModelCurrency): CurrencySource | null {
    if (source.kind === "fixed") return source;
    if (source.kind === "workspace") {
      const own = this.engine.prepared.input.workspace.currency;
      return own === null ? null : { kind: "fixed", currency: own };
    }
    const columns = source.columns.map(({ table, column }) => this.column(table, column));
    return { kind: "columns", columns, fallback: source.fallback ?? null };
  }

  /** Si hay que convertir un monto que está en `currency`. */
  converts(currency: CurrencySource | null): boolean {
    const { prepared } = this.engine;
    const target = prepared.question.currency;
    if (target === null || (currency?.kind === "fixed" && currency.currency === target)) {
      return false;
    }
    const { rates } = prepared.model;
    if (rates === undefined) return true;
    // La tasa es la de la fecha propia de la tabla, se corte por la fecha que se corte.
    if (this.fact.table.definition.date === undefined) return refuse("grain_not_available");
    if (prepared.brokenRates || prepared.tables.get(rates.table)?.broken === true) {
      return refuse("unknown_name", rates.table);
    }
    for (const column of [rates.dateColumn, rates.currencyColumn, rates.valueColumn]) {
      this.see(rates.table, column);
    }
    // Sin moneda en el espacio, ninguna fila dice en cuál está: no hay qué convertir.
    return true;
  }

  /** De una foto, el menor o el mayor de cada fecha no siempre se puede promediar. */
  checkOverTime(agg: string, overTime: MeasurePlan["overTime"], type: CommonType): void {
    const orderless = ["date", "datetime", "text", "time", "boolean"].includes(type);
    if (overTime === "average" && orderless && (agg === "min" || agg === "max")) {
      refuse("not_additive_over_time");
    }
  }

  /** Corre `plan`, y lo que no se pueda dar sale dicho. */
  outcome(plan: () => MeasurePlan): MeasureOutcome {
    if (this.fact.table.broken) {
      const unavailable = { reason: "unknown_name" as const, name: this.fact.table.name };
      return { kind: "unavailable", unavailable };
    }
    if (this.fact.unavailable !== null) {
      return { kind: "unavailable", unavailable: this.fact.unavailable };
    }
    try {
      return { kind: "ok", plan: plan() };
    } catch (error) {
      if (error instanceof Restricted) return { kind: "restricted" };
      if (error instanceof Refused) return { kind: "unavailable", unavailable: error.unavailable };
      throw error;
    }
  }
}

/** Una medida que junta una columna. `as`: con qué nombre vuelve su resultado. */
export function planMeasure(
  engine: Engine,
  fact: FactPlan,
  name: string,
  as: string,
): MeasureOutcome {
  const { prepared } = engine;
  const measure = prepared.model.measures[name];
  if (measure === undefined || isFormulaMeasure(measure)) {
    throw modelError("unknown_name", { name });
  }
  if (prepared.brokenMeasures.has(name)) {
    return { kind: "unavailable", unavailable: { reason: "unknown_name", name: null } };
  }
  const planner = new MeasurePlanner(engine, fact);
  return planner.outcome(() => {
    const { value, overTime } = measure;
    let input: ColumnInput | null = null;
    if (value.agg !== "count_rows") {
      const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
      input = planner.column(table, value.column);
      planner.checkOverTime(value.agg, overTime, input.type);
    }
    // Después de ver que la columna no está oculta: un choque de unidades no delata la que no se ve.
    const said = measureFormat(prepared, measure);
    if (said === "conflict") {
      return refuse("mixed_units", "column" in value ? value.column : null);
    }
    const { format } = said;
    const money = format?.kind === "currency";
    const currency = money ? planner.currency(format.currency) : null;
    const converts = money && planner.converts(currency);
    const { table } = measure;
    return {
      name: as,
      table,
      agg: value.agg,
      overTime,
      value: input,
      currency,
      converts,
      format,
      shown: shownShape(prepared, measure, format, converts),
    };
  });
}

/** Un resumen de una fórmula del modelo, con lo que dice la medida donde está escrito. */
export interface ModelSummary {
  readonly node: FormulaCallNode;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  /** La moneda de los montos que no nombran la suya. */
  readonly currency: ModelCurrency | undefined;
  /** Cómo se junta en el tiempo, si su tabla es de fotos. */
  readonly overTime: MeasurePlan["overTime"];
}

/** Lo que resume, si su magnitud pasa al resultado: contar no hereda ninguna. */
export function summedMagnitude({ node, kinds }: ModelSummary): FormulaMagnitude | null {
  const [value] = node.args;
  if (!["sum", "average", "min", "max"].includes(node.fn) || value === undefined) return null;
  return kinds.get(value)?.magnitude ?? null;
}

/** Un resumen de una fórmula, como una medida más de su tabla. */
export function planSummary(
  engine: Engine,
  fact: FactPlan,
  summary: ModelSummary,
  as: string,
): MeasureOutcome {
  const planner = new MeasurePlanner(engine, fact);
  const { prepared } = engine;
  const { node, kinds, overTime } = summary;
  return planner.outcome(() => {
    const { definition, name: table } = fact.table;
    const columns = namesIn(node).columns.map((one): FormulaColumnAt => {
      const at = one.table ?? table;
      const { path, day, column, type } = planner.column(at, one.name);
      // Con `carry` la fecha de una fila es el día que se pide, no el momento de su último cambio.
      const moved = definition.kind === "snapshot" && definition.gaps === "carry" && at === table;
      if (moved && column === definition.date.column && type !== "date") {
        refuse("grain_not_available", column);
      }
      const dateKind = type === "datetime" ? (prepared.dateKind(at, column) ?? null) : null;
      return { table: at, column, path, day, dateKind };
    });

    const magnitude = summedMagnitude(summary);
    const inverse = magnitude?.per?.kind === "currency";
    const money = inverse || magnitude?.of?.kind === "currency";
    let currency: CurrencySource | null = null;
    if (money) {
      const named = (inverse ? magnitude?.per : magnitude?.of)?.name ?? "";
      if (magnitude?.varies) currency = planner.currency(summary.currency ?? { kind: "workspace" });
      else currency = named === "" ? null : { kind: "fixed", currency: named };
    }
    const converts = money && planner.converts(currency);

    // Se escribe una vez aquí para saber si la fuente puede; de verdad, al armar la consulta.
    engine.use(table);
    if (engine.dialect.formulas?.barrier === undefined) {
      refuse("formula_not_available", node.fn);
    }
    const empty = emptyOperands(node, (part) => kinds.get(part)?.level === "value");
    const missing = empty === null ? null : { formula: empty, kinds: rowKinds(kinds, empty) };
    const written = inSource(() => {
      const options = formulaOptions(engine, columns, () => "l.c");
      if (missing !== null) formulaSql(missing.formula, { ...options, kinds: missing.kinds });
      return formulaSummarySql(node, { ...options, kinds });
    });
    planner.checkOverTime(written.aggregate, overTime, written.type);
    const value: FormulaInput | null =
      written.value === null
        ? null
        : { kind: "formula", summary: node, kinds, type: written.type, columns, missing, inverse };
    return {
      name: as,
      table,
      agg: written.aggregate,
      overTime,
      value,
      currency,
      converts,
      format: undefined,
      // Cómo se escribe una fórmula lo dice su medida, no sus resúmenes.
      shown: {},
    };
  });
}

/**
 * Un total que no es plata (un conteo, unas unidades) y que una fórmula junta con un monto separado por moneda:
 * sale separado por la misma, para que las dos partes miren las mismas filas.
 */
export function separate(
  engine: Engine,
  fact: FactPlan,
  outcome: MeasureOutcome,
  source: ModelCurrency,
): MeasureOutcome {
  if (outcome.kind !== "ok") return outcome;
  const planner = new MeasurePlanner(engine, fact);
  const separated = planner.outcome(() => ({
    ...outcome.plan,
    currency: planner.currency(source),
  }));
  // Si su tabla no llega a la columna, no se sabe cuáles de sus filas van con cada moneda.
  return separated.kind === "unavailable" && separated.unavailable.reason === "grain_not_available"
    ? { kind: "unavailable", unavailable: { reason: "mixed_units", name: null } }
    : separated;
}

/** Los tipos de una fórmula por fila que se armó con las partes de otra ya revisada. */
function rowKinds(
  known: ReadonlyMap<FormulaNode, FormulaKind>,
  formula: FormulaNode,
): ReadonlyMap<FormulaNode, FormulaKind> {
  const types = new Map<string, FormulaKind>();
  const key = (table: string | undefined, name: string) => JSON.stringify([table ?? null, name]);
  for (const [node, kind] of known) {
    if (node.kind === "column") types.set(key(node.table, node.name), kind);
  }
  const checked = checkFormula(formula, {
    // Solo importa el tipo: en qué está cada cifra ya se revisó.
    column: (name, table) => {
      const kind = types.get(key(table, name));
      return kind ? { type: kind.type, magnitude: null } : null;
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) throw new AppError("internal", "The warning of a formula is not valid");
  return checked.kinds;
}

/** Lo que la fuente no sabe hacer deja a la medida sin cifra, no a la pregunta. */
function inSource<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (!(error instanceof AppError) || error.details.reason !== "formula_not_in_source") {
      throw error;
    }
    return refuse("formula_not_available", String(error.details.operation));
  }
}

/** Cómo escribe la fuente las fórmulas de esta pregunta. `read`: cómo se nombra cada columna. */
export function formulaOptions(
  engine: Engine,
  columns: readonly FormulaColumnAt[],
  read: (column: FormulaColumnAt) => string,
): Omit<FormulaSqlOptions, "kinds"> {
  const { settings, timezone } = engine.formulaClock;
  return {
    dialect: engine.dialect,
    settings,
    timezone,
    column: ({ name, table }) => {
      const found = columns.find((one) => one.column === name && one.table === table);
      if (found === undefined) throw modelError("unknown_name", { name });
      const { dateKind } = found;
      if (dateKind === null) return { sql: read(found) };
      return { sql: read(found), datetime: dateKind === "instant" ? "instant" : "clock" };
    },
  };
}

// ── Permisos ───────────────────────────────────────────────────────────────────────────

export interface Restrictions {
  /** Alguna política no deja pasar ninguna fila a quien pide. */
  readonly none: boolean;
  readonly paths: readonly { readonly path: Path; readonly filters: readonly RowFilter[] }[];
  readonly calendar: readonly { readonly date: DateRef; readonly filters: readonly RowFilter[] }[];
}

/** Los caminos que las medidas y la pregunta recorren desde la tabla de hechos. */
export function usedPaths(fact: FactPlan, measures: readonly MeasurePlan[]): Path[] {
  const paths: Path[] = [];
  const target = (one: Target | null) => {
    if (one === null) return;
    paths.push(one.kind === "calendar" ? one.date.path : one.path);
  };
  for (const cut of fact.cuts) target(cut.target);
  for (const condition of fact.conditions) target(condition.target);
  for (const { value } of measures) {
    if (value?.kind === "column") paths.push(value.path);
    if (value?.kind === "formula") paths.push(...value.columns.map((one) => one.path));
  }
  for (const measure of measures) {
    if (measure.currency?.kind === "columns") {
      for (const one of measure.currency.columns) paths.push(one.path);
    }
  }
  return paths;
}

/**
 * Qué filas de la tabla le tocan a quien pide, o `null` si no se puede saber y entonces nada se
 * entrega (ADR 0225, permisos 1 a 5). Las políticas siguen las relaciones: la de cada tabla a la
 * que se llega limita a la de hechos, por el camino que vale por defecto y además por el que la
 * pregunta use; sin uno por defecto, por todos.
 */
export function restrictionsFor(
  engine: Engine,
  fact: FactPlan,
  used: readonly Path[],
): Restrictions | null {
  const { prepared } = engine;
  const { model } = prepared;
  const { subject } = prepared.input;
  const root = fact.table.name;
  const paths: { path: Path; filters: readonly RowFilter[] }[] = [];
  const calendarAt: { date: DateRef; filters: readonly RowFilter[] }[] = [];
  let none = false;
  // Una tabla cerrada (un dataset que lee de otros que quien pide no ve enteros) limita como una
  // política que no deja pasar nada, aunque el dataset no tenga política propia.
  const closed = [...prepared.tables.values()].some((table) => table.dataset?.closed === true);
  if (prepared.attributes.length === 0 && !closed) return { none, paths, calendar: calendarAt };

  const reachable = new Set([root]);
  const steps = modelSteps(model);
  const queue = [root];
  for (let i = 0; i < queue.length; i += 1) {
    for (const step of steps) {
      if (step.from !== queue[i] || reachable.has(step.to)) continue;
      reachable.add(step.to);
      queue.push(step.to);
    }
  }
  const calendar = model.time?.calendar;
  const dates = [fact.table.definition.date, fact.date ?? undefined].flatMap((one) =>
    one === undefined ? [] : [one],
  );
  if (calendar !== undefined && dates.length > 0) reachable.add(calendar.table);

  /** Cada tabla por la que ya se pasó y su camino. */
  const passed = new Map<string, Path>();
  for (const path of used) {
    for (let length = 1; length <= path.length; length += 1) {
      const prefix = path.slice(0, length);
      passed.set(pathKey(prefix), prefix);
    }
  }
  const defaults = dataModelPaths(model);
  const covered = new Set<string>();

  for (const name of reachable) {
    const table = prepared.tables.get(name);
    // Sin su dataset no se sabe qué protege.
    if (table === undefined || table.dataset === null) return null;
    if (table.dataset.closed === true) {
      none = true;
      continue;
    }
    const rules = table.dataset.policy.rows;
    if (rules.length === 0) continue;
    for (const rule of rules) covered.add(rule.attribute);
    const access = table.decision?.rows;
    if (access === undefined || access.kind === "all") continue;
    if (table.broken || (calendar?.table === name && prepared.brokenCalendar)) return null;
    if (access.kind === "none") {
      none = true;
      continue;
    }
    const { filters } = access;
    if (name === root) paths.push({ path: [], filters });
    if (name === calendar?.table) {
      const seen = new Set<string>();
      for (const date of dates) {
        if (seen.has(date.column)) continue;
        seen.add(date.column);
        calendarAt.push({ date: { path: [], column: date.column, kind: date.kind }, filters });
      }
    }
    if (name === root || name === calendar?.table) continue;
    const usual = defaults(root, name);
    let required: Path[];
    if (usual.kind === "one") required = [usual.steps];
    else {
      const all = usual.kind === "ambiguous" ? allSimplePaths(model, root, name) : null;
      if (all === null) return null;
      required = all;
    }
    for (const path of passed.values()) if (path.at(-1)?.to === name) required.push(path);
    const seen = new Set<string>();
    for (const path of required) {
      const key = pathKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      const broken = path.some(
        (step) =>
          prepared.brokenRelations.has(step.relation) || prepared.tables.get(step.to)?.broken,
      );
      if (broken) return null;
      paths.push({ path, filters });
    }
  }

  for (const attribute of prepared.attributes) {
    if (subject.grants.get(attribute)?.all === true || covered.has(attribute)) continue;
    const open = model.openTables.some((one) => one.table === root && one.attribute === attribute);
    if (!open) return null;
  }
  return { none, paths, calendar: calendarAt };
}
