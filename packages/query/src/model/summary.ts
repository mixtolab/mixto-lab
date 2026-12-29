/**
 * Responder una sentencia con un resumen en lugar de su detalle (F5a tarea 7, ADR 0286).
 *
 * Un resumen declara de qué dataset sale, por qué columnas agrupa y qué cuenta trae cada columna
 * (ADR 0275, punto 7). Quien llama solo lo ofrece si está al día: si salió de la misma copia del
 * detalle que la pregunta lee. Aquí se decide si responde una sentencia, y la respuesta tiene que
 * ser la misma que daría el detalle:
 *
 * - Cada columna del detalle que la sentencia lee sale igual del resumen: una por la que agrupa tal
 *   cual. Una fecha cortada por período sirve solo para cortar por un período que se compone de los
 *   suyos, en la misma zona y el mismo calendario, o para filtrar entre bordes de esos períodos.
 * - Cada cuenta sale de otra: una suma, de la suma de sus sumas; un conteo, de la suma de sus
 *   conteos; el menor y el mayor, del menor y el mayor; el promedio, de su suma y su conteo. Lo que
 *   no se suma (los distintos de una columna que no agrupa) no sale de un resumen.
 * - A quien pide el resumen no le quita nada: su política le deja todas las filas y columnas.
 *
 * Lo que no calza deja la sentencia en el detalle. Si algo que no se miró antes aparece al armarla,
 * el armado lo dice con `SummaryMiss` y la sentencia se arma de nuevo con el detalle, antes de
 * correr nada con el resumen.
 */
import type { CommonType } from "@mixto/connectors";
import { type DatasetSummaryCut, decideAccess } from "@mixto/core";
import { isCalendarDate } from "../dates";
import type { SourceMeasure } from "../pushdown";
import type { Engine } from "./engine-context";
import type { Filter, MeasurePlan, Target } from "./fact";
import type { GroupRequest } from "./fact-query";
import { type ModelCalendarRules, type PeriodLevel, periodStart } from "./time";
import type { ModelSummary } from "./types";

/** La sentencia pidió algo que el resumen no tiene: se arma con el detalle. */
export class SummaryMiss extends Error {
  constructor() {
    super("The summary does not answer this statement");
  }
}

/** Cómo sale del resumen una columna del detalle. */
export type SummaryColumn =
  /** Agrupa por ella tal cual: en cada fila del resumen vale lo mismo que en las del detalle. */
  | { readonly kind: "same"; readonly column: string; readonly type: CommonType }
  /** Agrupa por el período en que cae: vale el primer día del período. */
  | {
      readonly kind: "periods";
      readonly column: string;
      readonly cut: Exclude<DatasetSummaryCut, { grain: "hour" }>;
    };

/** Una cuenta del detalle, escrita con columnas del resumen. */
export interface SummaryMeasure {
  /** Lo que se pide al resumen: una o dos cuentas (el promedio). */
  readonly over: readonly { readonly agg: SourceMeasure["agg"]; readonly column: string }[];
}

/** Un resumen que responde una sentencia, y cómo sale de él cada cosa. */
export interface SummaryPick {
  readonly summary: ModelSummary;
  /** Por nombre de columna del detalle. */
  readonly columns: ReadonlyMap<string, SummaryColumn>;
  /** Qué cuenta del resumen trae cada `agg` sobre una columna del detalle (`count_rows`, sin columna). */
  readonly counts: ReadonlyMap<string, string>;
  /** La política del resumen no le quita nada a quien pide, pero existe. */
  readonly governed: boolean;
}

const countKey = (agg: string, source: string | null) => JSON.stringify([agg, source]);

/** La columna del resumen que cuenta las filas del detalle de cada grupo. */
export const rowsColumn = (pick: Pick<SummaryPick, "counts">): string | undefined =>
  pick.counts.get(countKey("count", null));

const EXACT: ReadonlySet<CommonType> = new Set(["integer", "decimal"]);

/** Lo que el resumen declara, leído contra sus propias columnas. `null` si no se puede usar. */
function readSummary(summary: ModelSummary): Omit<SummaryPick, "governed"> | null {
  const types = new Map<string, CommonType>();
  for (const column of summary.columns) {
    if (types.has(column.name)) return null;
    types.set(column.name, column.type);
  }
  const columns = new Map<string, SummaryColumn>();
  const counts = new Map<string, string>();
  for (const rule of summary.summaryOf.columns) {
    const type = types.get(rule.column);
    if (type === undefined) return null;
    if (rule.kind === "group") {
      if (columns.has(rule.source)) return null;
      if (rule.cut === null) columns.set(rule.source, { kind: "same", column: rule.column, type });
      // El primer día de un período es una fecha. Uno por hora no dice en qué zona está su hora.
      else if (rule.cut.grain !== "hour" && type === "date") {
        columns.set(rule.source, { kind: "periods", column: rule.column, cut: rule.cut });
      }
      continue;
    }
    const key = countKey(rule.kind, rule.source);
    if (!counts.has(key)) counts.set(key, rule.column);
  }
  return { summary, columns, counts };
}

/** Las mismas columnas, con los tipos del resumen: así se sabe si la cuenta sale igual. */
function countFits(
  agg: SourceMeasure["agg"],
  detail: CommonType,
  own: CommonType | undefined,
): boolean {
  if (own === undefined) return false;
  switch (agg) {
    case "sum":
      // Una suma exacta sale de sumas exactas; una aproximada, de aproximadas.
      return detail === "float" ? own === "float" : EXACT.has(detail) && EXACT.has(own);
    case "count":
    case "count_rows":
      return own === "integer";
    default:
      return own === detail;
  }
}

/** Si los períodos de `level` del modelo se componen de los del corte. */
export function fitsLevel(
  cut: SummaryColumn & { kind: "periods" },
  level: PeriodLevel,
  rules: ModelCalendarRules,
): boolean {
  const { cut: by } = cut;
  const quarters = (start: number) => (((start - rules.yearStartMonth) % 3) + 3) % 3 === 0;
  switch (by.grain) {
    case "day":
      return true;
    case "week":
      return level === "week" && by.weekStart === rules.weekStart;
    case "month":
      return level === "month" || level === "quarter" || level === "year";
    case "quarter":
      return (level === "quarter" || level === "year") && quarters(by.yearStartMonth);
    case "year":
      return level === "year" && by.yearStartMonth === rules.yearStartMonth;
  }
}

/** El calendario con que se cortó: el del corte, no el del modelo. */
function cutRules(cut: SummaryColumn & { kind: "periods" }): ModelCalendarRules {
  const { cut: by } = cut;
  return {
    weekStart: by.grain === "week" ? by.weekStart : 1,
    yearStartMonth: by.grain === "quarter" || by.grain === "year" ? by.yearStartMonth : 1,
  };
}

/**
 * Si un filtro sobre la fecha del detalle deja pasar las mismas filas si mira el período: sus
 * bordes son bordes de los períodos del corte. Un período de un día admite cualquier día.
 */
export function fitsFilter(cut: SummaryColumn & { kind: "periods" }, filter: Filter): boolean {
  if (!("value" in filter)) return true;
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  if (!values.every(isCalendarDate)) return false;
  const { grain } = cut.cut;
  if (grain === "day") return true;
  const rules = cutRules(cut);
  const start = (value: unknown) =>
    isCalendarDate(value) && periodStart(value, grain, rules) === value;
  const end = (value: unknown) => {
    if (!isCalendarDate(value)) return false;
    if (value === "9999-12-31") return true;
    const next = new Date(`${value}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return start(next.toISOString().slice(0, 10));
  };
  switch (filter.op) {
    case "gte":
    case "lt":
      return start(filter.value);
    case "lte":
    case "gt":
      return end(filter.value);
    case "between":
      return start(values[0]) && end(values[1]);
    default:
      return false;
  }
}

/**
 * Si el corte se hizo con la zona con que el modelo lee esa fecha: una fecha o una hora de reloj, sin
 * convertir; un momento, con la zona del modelo.
 */
function sameZone(engine: Engine, table: string, column: string, cut: SummaryColumn): boolean {
  if (cut.kind !== "periods") return true;
  const { zone } = cut.cut;
  if (engine.columnType(table, column) === "date") return zone === null;
  const kind = engine.prepared.dateKind(table, column);
  if (kind === undefined) return false;
  return kind === "instant" ? zone === engine.zone : zone === null;
}

/** Cómo sale del resumen la cuenta de una medida, o `null` si no sale. */
export function summaryMeasure(
  engine: Engine,
  pick: Pick<SummaryPick, "columns" | "counts" | "summary">,
  plan: MeasurePlan,
): SummaryMeasure | null {
  const { agg, value } = plan;
  if (plan.converts || plan.overTime !== undefined) return null;
  const typeOf = (column: string) => pick.summary.columns.find((one) => one.name === column)?.type;
  if (value === null) {
    if (agg !== "count_rows") return null;
    const column = pick.counts.get(countKey("count", null));
    if (column === undefined || !countFits("count_rows", "integer", typeOf(column))) return null;
    return { over: [{ agg: "sum", column }] };
  }
  if (value.kind !== "column" || value.day !== null) return null;
  // Lo de otra tabla se lee de ella por la unión, que el armado revisa.
  if (value.path.length > 0) {
    return agg === "min" || agg === "max" || agg === "count_distinct" ? { over: [] } : null;
  }
  const detail = engine.columnType(plan.table, value.column);
  const own = pick.columns.get(value.column);
  // El menor, el mayor y los distintos de una columna por la que agrupa son los mismos.
  if (own?.kind === "same" && (agg === "min" || agg === "max" || agg === "count_distinct")) {
    return { over: [] };
  }
  const from = (kind: "sum" | "count" | "min" | "max", as: SourceMeasure["agg"]) => {
    const column = pick.counts.get(countKey(kind, value.column));
    if (column === undefined || !countFits(kind, detail, typeOf(column))) return null;
    return { agg: as, column };
  };
  switch (agg) {
    case "sum": {
      const sum = from("sum", "sum");
      return sum === null ? null : { over: [sum] };
    }
    case "count": {
      const count = from("count", "sum");
      return count === null ? null : { over: [count] };
    }
    case "min":
    case "max": {
      const found = from(agg, agg);
      return found === null ? null : { over: [found] };
    }
    case "avg": {
      const sum = from("sum", "sum");
      const count = from("count", "sum");
      return sum === null || count === null ? null : { over: [sum, count] };
    }
    default:
      return null;
  }
}

/**
 * Si un corte (`filter` nulo) o un filtro de la sentencia sale igual del resumen. Lo que va por una
 * relación lo revisa el armado: la llave de la unión tiene que estar tal cual.
 */
export function fitsTarget(
  engine: Engine,
  pick: Pick<SummaryPick, "columns">,
  table: string,
  target: Target | null,
  filter: Filter | null,
): boolean {
  if (target === null) return true;
  if (target.kind === "calendar") {
    if (target.date.path.length > 0) return true;
    // Al calendario se llega por el día de la fila: tiene que estar tal cual.
    const own = pick.columns.get(target.date.column);
    return own?.kind === "same" && own.type === "date";
  }
  if (target.path.length > 0) return true;
  const own = pick.columns.get(target.column);
  if (own === undefined) return false;
  if (own.kind === "same") return true;
  if (!sameZone(engine, table, target.column, own)) return false;
  // Un filtro mira la fecha de la fila: deja pasar lo mismo si sus bordes son bordes de los períodos.
  if (filter !== null) return fitsFilter(own, filter);
  // Como corte, solo por un período que se compone de los suyos: tal cual daría el primer día.
  const rules = engine.prepared.model.time;
  return target.kind === "bucket" && rules !== undefined && fitsLevel(own, target.level, rules);
}

/** Si el resumen responde la sentencia entera, sin mirar los datos. */
function answers(
  engine: Engine,
  pick: Omit<SummaryPick, "governed">,
  request: GroupRequest,
): boolean {
  const { fact, plans } = request;
  const table = fact.table.name;
  if (plans.length === 0 || fact.table.definition.kind !== "rows" || fact.compared !== null) {
    return false;
  }
  // Cuántas filas tiene cada grupo: lo dicen los avisos de «sin dato».
  if (!pick.counts.has(countKey("count", null))) return false;
  if (plans.some((plan) => plan.table !== table || summaryMeasure(engine, pick, plan) === null)) {
    return false;
  }
  for (const cut of fact.cuts) {
    if (!fitsTarget(engine, pick, table, cut.target, null)) return false;
  }
  for (const condition of fact.conditions) {
    if (condition.placed) return false;
    if (!fitsTarget(engine, pick, table, condition.target, condition.filter)) return false;
  }
  return true;
}

/** Si la política del resumen le deja a quien pide todas sus filas y columnas. */
function seesWhole(engine: Engine, summary: ModelSummary): boolean | "governed" {
  const { policy } = summary;
  const decision = decideAccess(policy, engine.prepared.input.subject);
  if (decision === null) return true;
  const whole =
    decision.rows.kind === "all" && decision.masked.length === 0 && decision.hidden.length === 0;
  return whole ? "governed" : false;
}

/**
 * El resumen con que se responde la sentencia, o `null` si va con el detalle. Entre los que
 * responden, el de menos filas.
 */
export function chooseSummary(engine: Engine, request: GroupRequest): SummaryPick | null {
  const { table } = request.fact;
  const offered = table.dataset?.summaries ?? [];
  if (offered.length === 0 || table.broken || request.plans.length === 0) return null;
  // El resumen salió de la copia del detalle: solo responde donde se lee esa copia.
  const { place } = engine.use(table.name);
  if (!place.saved) return null;
  const { location } = place;
  const fitting: SummaryPick[] = [];
  for (const summary of offered) {
    if (summary.place.location !== location) continue;
    const sight = seesWhole(engine, summary);
    if (sight === false) continue;
    const read = readSummary(summary);
    if (read === null || !answers(engine, read, request)) continue;
    fitting.push({ ...read, governed: sight === "governed" });
  }
  const byId = (a: SummaryPick, b: SummaryPick) =>
    a.summary.datasetId < b.summary.datasetId
      ? -1
      : a.summary.datasetId > b.summary.datasetId
        ? 1
        : 0;
  fitting.sort((a, b) => a.summary.rows - b.summary.rows || byId(a, b));
  return fitting[0] ?? null;
}
