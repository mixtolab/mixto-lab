/**
 * Las sentencias de un grupo de medidas de una tabla de hechos (las que se pueden sumar juntas:
 * mismo tiempo de foto y misma moneda). La fuente filtra y agrupa con `compilePushdown`; aquí solo
 * se arma lo que se le pide y se lee lo que vuelve.
 */
import type { CommonType, CommonValue, Row, SqlDialect } from "@mixto/connectors";
import { formulaSql, formulaSummarySql } from "@mixto/connectors/formula";
import type { DataModelDateKind, DataModelNotice } from "@mixto/core/data-model";
import {
  add,
  divide,
  exactOf,
  type FormulaValue,
  isExact,
  readValue,
  toFloat,
  writeValue,
} from "@mixto/core/formula";
import { dayNumber, isCalendarDate } from "../dates";
import {
  compilePushdown,
  type PushdownQuery,
  type SourceColumnRef,
  type SourceCondition,
  type SourceMeasure,
  type SourceValue,
} from "../pushdown";
import { addExact, type Exact, finite, formatExact, parseExact, valueKey } from "../shape-values";
import { filterCondition, sourceMeasureValue } from "../source-shape";
import { type ComparedLevel, comparedDay, hasPair, type RawDate } from "./compared";
import { type DayOf, type Engine, StaleRange } from "./engine-context";
import { modelError } from "./errors";
import {
  type Condition,
  type Cut,
  type FactPlan,
  type FormulaColumnAt,
  type FormulaInput,
  formulaOptions,
  levelOf,
  type MeasurePlan,
  pairedOnly,
  type Restrictions,
} from "./fact";
import { ownClass } from "./prepare";
import {
  type BuiltSource,
  type Cell,
  cellRef,
  type Path,
  pathKey,
  type Root,
  SourceBuilder,
} from "./source";
import {
  chooseSummary,
  fitsTarget,
  rowsColumn,
  SummaryMiss,
  type SummaryPick,
  summaryMeasure,
} from "./summary";
import {
  bucketExpression,
  dateLiteral,
  datetimeLiteral,
  dayStartLiteral,
  daysBetween,
  MODEL_MAX_PERIODS,
  nextPeriod,
  type PeriodLevel,
  periodStart,
  tooLongError,
} from "./time";

/** Cómo se junta una foto en el tiempo. `sum`: se promedia la suma; `dates`: fecha por fecha. */
export type PhotoMode = "none" | "last" | "first" | "average-sum" | "average-dates";

export function photoMode(plan: MeasurePlan): PhotoMode {
  const { overTime, agg } = plan;
  if (overTime === undefined) return "none";
  if (overTime !== "average") return overTime;
  return agg === "sum" || agg === "count" || agg === "count_rows" ? "average-sum" : "average-dates";
}

export interface MeasureRow {
  /** Un valor por cada corte de la pregunta. */
  readonly by: readonly CommonValue[];
  /** La moneda de la cifra, si la medida sale separada por moneda. */
  readonly currency: string | null;
  readonly value: CommonValue;
  /** Lo mismo, sin redondear: con esto sigue la cuenta de una fórmula. */
  readonly total: FormulaValue;
}

export interface MeasureResult {
  readonly type: CommonType;
  /** Con qué tipo vuelve cada corte. */
  readonly cuts: readonly CommonType[];
  readonly rows: readonly MeasureRow[];
  /** La medida sale separada según la moneda de cada fila. */
  readonly split: boolean;
  readonly notices: readonly DataModelNotice[];
}

export interface GroupRequest {
  readonly fact: FactPlan;
  readonly plans: readonly MeasurePlan[];
  readonly restrictions: Restrictions;
  /** La fila del resto: sin cortes, dejando fuera los que ya se contaron. */
  readonly rest?: readonly (readonly CommonValue[])[] | undefined;
}

// ── Los días que se escriben ─────────────────────────────────────────────────────────────

/** Cuántos tramos se escriben sin mirar antes cuáles tienen filas: los de más cuestan menos que mirar. */
const UNSEEN_MAX = 400;

/**
 * Más cerca de los bordes del calendario, un período puede empezar o terminar en un día que no se escribe
 * (el año comercial del 1 de enero del año 1), y una tasa se busca días antes. Ahí se mira qué hay.
 */
const UNSEEN_FROM = "0100-01-01";
const UNSEEN_UNTIL = "9900-01-01";

/** Los días que tiene, a lo menos, cada período. */
const LEVEL_DAYS: Readonly<Record<PeriodLevel, number>> = {
  day: 1,
  week: 7,
  month: 28,
  quarter: 89,
  year: 365,
};

/** Los días entre los que la pregunta deja una columna, o `null` si le falta un lado. */
function askedDays(
  { conditions }: FactPlan,
  path: Path,
  column: string,
): readonly [string, string] | null {
  const from: string[] = [];
  const to: string[] = [];
  const day = (value: unknown) => (isCalendarDate(value) ? [value] : []);
  for (const { target, placed, filter } of conditions) {
    if (placed || target.kind !== "column" || target.column !== column) continue;
    if (pathKey(target.path) !== pathKey(path)) continue;
    switch (filter.op) {
      case "eq":
        from.push(...day(filter.value));
        to.push(...day(filter.value));
        break;
      case "gt":
      case "gte":
        from.push(...day(filter.value));
        break;
      case "lt":
      case "lte":
        to.push(...day(filter.value));
        break;
      case "between":
        from.push(...day(filter.value[0]));
        to.push(...day(filter.value[1]));
        break;
    }
  }
  const first = from.sort().at(-1);
  const last = to.sort()[0];
  return first === undefined || last === undefined || first > last ? null : [first, last];
}

/**
 * Entre qué días hay que escribir los períodos de una fecha. Si la pregunta los dice y son pocos, esos:
 * ninguna fila que cuente cae fuera. Si no, se pregunta a los datos entre qué días están.
 */
async function writtenDays(
  engine: Engine,
  fact: FactPlan,
  { path, table, column, kind }: DateAt,
  level: PeriodLevel = "day",
  summary: SummaryPick | null = null,
): Promise<readonly [string, string] | null> {
  // Un momento puede traer zona o no: hay que leer alguno para saber si es lo que el modelo dice.
  if (engine.columnType(table, column) === "date") {
    const asked = askedDays(fact, path, column);
    if (asked !== null && asked[0] >= UNSEEN_FROM && asked[1] < UNSEEN_UNTIL) {
      const days = dayNumber(asked[1]) - dayNumber(asked[0]) + 1;
      if (days / LEVEL_DAYS[level] <= UNSEEN_MAX) return asked;
    }
  }
  return datesIn(engine, summary, path, table, column, kind);
}

/**
 * El primer y el último día de una fecha de la sentencia. Si la tabla de hechos sale de un resumen, se
 * miran en él: tal cual tiene los mismos valores, y por período, los primeros días de los que tienen
 * filas, que caen en los mismos períodos del modelo. Un momento cortado por período se revisa en el
 * detalle, como si no hubiera resumen: el resumen no dice si traía zona.
 */
function datesIn(
  engine: Engine,
  summary: SummaryPick | null,
  path: Path,
  table: string,
  column: string,
  kind: DataModelDateKind,
): Promise<readonly [string, string] | null> {
  const own = path.length === 0 ? summary?.columns.get(column) : undefined;
  if (summary === null || own === undefined) return engine.dateRange(table, column, kind);
  if (own.kind === "periods" && engine.columnType(table, column) !== "date") {
    return engine.dateRange(table, column, kind);
  }
  return engine.summaryRange(summary, table, column, own.kind === "same" ? kind : null);
}

/** Revisa que una fecha traiga zona solo si se declaró `instant`, donde se lee. */
async function checkDates(
  engine: Engine,
  builder: SourceBuilder,
  path: Path,
  column: string,
  kind: DataModelDateKind,
): Promise<void> {
  const table = builder.tableAt(path);
  if (engine.columnType(table, column) !== "datetime") return;
  const { summary } = builder;
  if (summary === null || path.length > 0) await engine.checkKind(table, column, kind);
  else await datesIn(engine, summary, path, table, column, kind);
}

interface DateAt {
  readonly path: Path;
  readonly table: string;
  readonly column: string;
  readonly kind: DataModelDateKind;
}

// ── Celdas ─────────────────────────────────────────────────────────────────────────────

interface Span {
  /** El primer y el último día de las fotos, para los períodos de una foto. */
  readonly photos: readonly [string, string] | null;
}

async function bucket(
  engine: Engine,
  builder: SourceBuilder,
  cell: Cell,
  table: string,
  column: string,
  kind: DataModelDateKind,
  level: PeriodLevel,
  range: readonly [string, string] | null,
): Promise<Cell> {
  const { dialect } = engine;
  let x = cell.alias;
  let instant = cell.type === "datetime" && kind === "instant";
  if (cell.type === "datetime" && kind === "local") {
    x = `CAST(${cell.alias} AS ${dialect.parameterTypes?.date ?? "date"})`;
  }
  if (cell.type === "date") instant = false;
  if (level === "day" && !instant) {
    return x === cell.alias ? cell : builder.compute("date", x);
  }
  const rules = engine.prepared.model.time;
  if (rules === undefined) throw modelError("unknown_name", { name: level });
  const starts: string[] = [];
  if (range !== null) {
    let at: string | null = periodStart(range[0], level, rules);
    while (at !== null && at <= range[1]) {
      starts.push(at);
      if (starts.length > MODEL_MAX_PERIODS) throw tooLongError();
      at = nextPeriod(at, level);
    }
    if (at === null) throw tooLongError();
  }
  const after = starts.length === 0 ? [] : [nextPeriod(starts.at(-1) ?? "", level) ?? ""];
  const bounds = [...starts, ...after].map((day) =>
    instant ? dayStartLiteral(dialect, day, "instant", engine.zone) : dateLiteral(dialect, day),
  );
  const labels = starts.map((day) => dateLiteral(dialect, day));
  const { value, outside } = bucketExpression(x, bounds, labels);
  builder.flag(`${table}.${column}`, outside, 2);
  return builder.compute("date", value);
}

/** La fecha de las filas del otro período. */
async function rawDate(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
): Promise<{ readonly cell: Cell; readonly raw: RawDate }> {
  const { date, table } = fact;
  if (date === null) throw modelError("unknown_name", { name: table.name });
  const cell = builder.root.kind === "snapshot" ? builder.photo() : builder.column([], date.column);
  const { column, kind } = date;
  const within = await writtenDays(engine, fact, { path: [], table: table.name, column, kind });
  return { cell, raw: { type: cell.type, kind: date.kind, within } };
}

/** Cómo se pasa la fecha de una fila al día, o al período de `level`, de la pregunta con que se compara. */
async function ofComparison(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
  level: ComparedLevel,
): Promise<{ readonly day: DayOf; readonly cell: () => Cell } | null> {
  const { compared } = fact;
  if (compared === null) return null;
  const { cell, raw } = await rawDate(engine, builder, fact);
  const rules = engine.prepared.model.time ?? null;
  const day = comparedDay(engine.dialect, engine.zone, compared, raw, level, rules);
  return {
    day,
    cell: () => {
      const { value, outside } = day(cell.alias);
      if (outside !== null) builder.flag(fact.table.name, outside, 2);
      return builder.compute("date", value);
    },
  };
}

/** Solo las filas de los días que son pareja de alguno, cuando las demás no van en ninguna parte. */
async function onlyPairs(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
): Promise<SourceCondition[]> {
  const { compared } = fact;
  if (compared === null || !pairedOnly(fact)) return [];
  const { cell, raw } = await rawDate(engine, builder, fact);
  const pair = hasPair(engine.dialect, engine.zone, compared, raw)?.(cell.alias);
  if (pair === undefined) return [];
  // Una fila que quedó fuera se conserva, para que su marca se vea.
  if (pair.outside !== null) builder.flag(fact.table.name, pair.outside, 2);
  if (pair.value === null) return [];
  const column = cellRef(builder.compute("integer", pair.value));
  return [{ kind: "compare", column, op: "=", to: { type: "integer", value: 1 } }];
}

/** La columna de un corte, ya puesta en la consulta. */
async function cutCell(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
  cut: Cut,
  span: Span,
): Promise<Cell> {
  const { target } = cut;
  if (target === null) return builder.empty(cut.type);
  const moved = cut.ofTime ? await ofComparison(engine, builder, fact, levelOf(target)) : null;
  if (moved !== null) {
    if (target.kind === "calendar") {
      return builder.calendar(target.date, moved.day).column(target.column);
    }
    return moved.cell();
  }
  if (target.kind === "calendar") return builder.calendar(target.date).column(target.column);
  const photo = cut.ofTime && builder.root.kind === "snapshot";
  const { summary } = builder;
  // De un resumen, una fecha cortada por período sirve como corte solo si el período es de los suyos.
  if (summary !== null && !fitsTarget(engine, summary, fact.table.name, target, null)) {
    throw new SummaryMiss();
  }
  const raw = photo
    ? builder.photo()
    : builder.column(target.path, target.column, target.kind === "bucket");
  if (target.kind === "column") return raw;
  const table = builder.tableAt(target.path);
  let range: readonly [string, string] | null;
  if (photo || builder.root.kind === "days") range = span.photos;
  else if (raw.type === "date" && target.level === "day") {
    range = null;
    // Lo que el modelo dice de un momento tiene que ser cierto, aunque no haga falta su rango.
    if (summary !== null)
      await checkDates(engine, builder, target.path, target.column, target.dateKind);
  } else {
    const { path, column, dateKind } = target;
    const at = { path, table, column, kind: dateKind };
    range = await writtenDays(engine, fact, at, target.level, summary);
  }
  // La foto de un día ya es un día del negocio, venga de donde venga.
  const kind = photo && raw.type === "date" ? "local" : target.dateKind;
  return bucket(engine, builder, raw, table, target.column, kind, target.level, range);
}

async function addCondition(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
  { target, ofTime, filter, placed }: Condition,
): Promise<SourceCondition | null> {
  let cell: Cell;
  let kind: DataModelDateKind | null = null;
  const moved = placed ? await ofComparison(engine, builder, fact, null) : null;
  if (target.kind === "calendar") {
    cell = builder.calendar(target.date, moved?.day ?? null).column(target.column);
  } else if (moved !== null) {
    cell = moved.cell();
  } else {
    const photo = ofTime && builder.root.kind === "snapshot";
    const { summary } = builder;
    // De un resumen, una fecha cortada por período se filtra solo entre bordes de sus períodos.
    if (summary !== null && !fitsTarget(engine, summary, fact.table.name, target, filter)) {
      throw new SummaryMiss();
    }
    cell = photo ? builder.photo() : builder.column(target.path, target.column, true);
    kind = target.kind === "column" ? target.dateKind : null;
    if (kind !== null && (cell.type === "datetime" || summary !== null)) {
      await checkDates(engine, builder, target.path, target.column, kind);
    }
    // Un período del resumen es una fecha: se compara con días, sin zona.
    if (cell.type !== "datetime") kind = null;
  }
  const value = "value" in filter ? { kind: "literal" as const, value: filter.value } : undefined;
  const page = { field: cell.alias, op: filter.op, ...(value === undefined ? {} : { value }) };
  return filterCondition(page as Parameters<typeof filterCondition>[0], cellRef(cell), {
    context: {
      timezone: engine.zone,
      locale: engine.prepared.input.workspace.locale,
      variables: {},
    },
    datetimeKinds: kind === null ? {} : { [cell.alias]: kind === "instant" ? "instant" : "wall" },
  });
}

async function restrict(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
  restrictions: Restrictions,
): Promise<void> {
  if (restrictions.none) builder.restrictAll();
  for (const { path, filters } of restrictions.paths) builder.restrict(path, filters);
  // Lo que se lee del calendario del día con que se compara una fila también tiene que poder verlo quien pide.
  const reads = [...fact.cuts, ...fact.conditions].some(
    ({ ofTime, target }) => ofTime && target?.kind === "calendar",
  );
  const moved = reads ? await ofComparison(engine, builder, fact, null) : null;
  for (const { date, filters } of restrictions.calendar) {
    builder.restrictCalendar(date, filters);
    if (moved !== null && date.column === fact.date?.column) {
      builder.restrictCalendar(date, filters, moved.day);
    }
  }
}

// ── Correr ─────────────────────────────────────────────────────────────────────────────

async function group(
  engine: Engine,
  built: BuiltSource,
  keys: readonly Cell[],
  measures: readonly SourceMeasure[],
  exclude?: PushdownQuery["exclude"],
): Promise<readonly Row[]> {
  const flags = built.flags.map(
    (flag): SourceMeasure => ({ agg: "max", column: { name: flag.alias, type: "integer" } }),
  );
  const query = compilePushdown(
    {
      filters: built.filters,
      select: { kind: "groups", keys: keys.map(cellRef), measures: [...measures, ...flags] },
      keepOrder: false,
      ...(exclude === undefined ? {} : { exclude }),
    },
    built.query,
    engine.dialect,
    built.access,
  );
  const rows = await engine.run(query, built.applied, built.tables, built.summary);
  const width = keys.length + measures.reduce((sum, one) => sum + (one.agg === "avg" ? 2 : 1), 0);
  built.flags.forEach((flag, i) => {
    const seen = rows.reduce((max, row) => Math.max(max, Number(row[width + i] ?? 0)), 0);
    if (seen >= 2) throw new StaleRange();
    if (seen === 1) throw modelError("relation_key_not_unique", { name: flag.name });
  });
  return rows;
}

// ── Las fotos ──────────────────────────────────────────────────────────────────────────

interface Photos {
  /** Por período, las fotos que entran, de la primera a la última. */
  readonly byPeriod: ReadonlyMap<string, readonly string[]>;
  /** Todas las que entran. */
  readonly chosen: readonly string[];
  /** Si entran todas las que hay. */
  readonly all: boolean;
  readonly span: readonly [string, string] | null;
}

export const periodKey = (
  cuts: readonly Cut[],
  types: readonly CommonType[],
  by: readonly CommonValue[],
) =>
  JSON.stringify(
    cuts.flatMap((cut, i) => (cut.ofTime ? [valueKey(types[i] ?? "date", by[i] ?? null)] : [])),
  );

const clock = (value: string) => (value.endsWith("Z") ? value.slice(0, -1) : value);
const byClock = (a: string, b: string) => (clock(a) < clock(b) ? -1 : clock(a) > clock(b) ? 1 : 0);

function snapshotRoot(
  fact: FactPlan,
  carry: readonly string[] | null,
  photos: readonly string[] | null,
): Root {
  const { definition, name } = fact.table;
  if (definition.kind !== "snapshot") throw modelError("unknown_name", { name });
  return {
    kind: "snapshot",
    table: name,
    date: definition.date.column,
    dateKind: definition.date.kind,
    byHour: definition.date.grain === "hour",
    key: definition.key,
    carry,
    photos,
  };
}

/**
 * De qué fotos se calcula cada período (ADR 0225, regla 7). Se elige entre todas las filas, con
 * los filtros de fecha y sin ningún otro ni permiso: la fecha de la foto es la misma para todos.
 */
async function choosePhotos(engine: Engine, fact: FactPlan, mode: PhotoMode): Promise<Photos> {
  const { definition, name } = fact.table;
  if (definition.kind !== "snapshot") throw modelError("unknown_name", { name });
  const { column, kind } = definition.date;
  const carry = definition.gaps === "carry";
  let builder: SourceBuilder;
  let span: readonly [string, string] | null = null;
  if (carry) {
    // Con `carry` cada día desde el primer dato hasta el último es una foto.
    span = await engine.dateRange(name, column, kind);
    const days = span === null ? [] : daysBetween(span[0], span[1]);
    if (days.length === 0) return { byPeriod: new Map(), chosen: [], all: true, span };
    builder = new SourceBuilder(engine, { kind: "days", table: name, date: column, days });
  } else {
    span = await writtenDays(engine, fact, { path: [], table: name, column, kind });
    builder = new SourceBuilder(engine, snapshotRoot(fact, null, null));
  }
  const photo = carry ? builder.column([], column) : builder.photo();
  const timeCuts = fact.cuts.filter((cut) => cut.ofTime);
  const cells: Cell[] = [];
  for (const cut of timeCuts) {
    cells.push(await cutCell(engine, builder, fact, cut, { photos: span }));
  }
  const filters: SourceCondition[] = [
    { kind: "null", column: cellRef(photo), negated: true },
    ...(await onlyPairs(engine, builder, fact)),
  ];
  for (const condition of fact.conditions) {
    if (!condition.ofTime) continue;
    const made = await addCondition(engine, builder, fact, condition);
    if (made !== null) filters.push(made);
  }
  const built = await builder.build(filters);
  const rows = await group(engine, built, [photo, ...cells], [{ agg: "count_rows", column: null }]);
  const found = new Map<string, string[]>();
  for (const row of rows) {
    const at = String(row[0]);
    const period = JSON.stringify(
      cells.map((cell, i) => valueKey(cell.type, (row[i + 1] ?? null) as CommonValue)),
    );
    const list = found.get(period);
    if (list === undefined) found.set(period, [at]);
    else list.push(at);
  }
  let total = 0;
  const byPeriod = new Map(
    [...found].map(([period, list]) => {
      list.sort(byClock);
      total += list.length;
      const picked = mode === "last" ? list.slice(-1) : mode === "first" ? list.slice(0, 1) : list;
      return [period, picked] as const;
    }),
  );
  const chosen = [...new Set([...byPeriod.values()].flat())].sort(byClock);
  return { byPeriod, chosen, all: chosen.length === total, span };
}

function chosenPhotos(engine: Engine, fact: FactPlan, mode: PhotoMode): Promise<Photos> {
  // Las elegidas dependen de los cortes de tiempo: la fila del resto de un total no los lleva.
  const periods = fact.cuts.flatMap((cut) => (cut.ofTime ? [[cut.name, cut.target]] : []));
  const key = JSON.stringify([fact.table.name, mode, periods, fact.compared !== null]);
  return engine.once(key, () => choosePhotos(engine, fact, mode));
}

function photoLiterals(engine: Engine, photos: readonly string[]): string {
  return photos
    .map((one) =>
      one.length === 10 ? dateLiteral(engine.dialect, one) : datetimeLiteral(engine.dialect, one),
    )
    .join(", ");
}

/** Cuántas llaves de cada período están en alguna de sus fotos y no en la elegida. */
async function missingKeys(
  engine: Engine,
  request: GroupRequest,
  photos: Photos,
): Promise<ReadonlyMap<string, number>> {
  const { fact, restrictions } = request;
  const { definition } = fact.table;
  if (definition.kind !== "snapshot" || photos.all || photos.chosen.length === 0) return new Map();
  const builder = new SourceBuilder(engine, snapshotRoot(fact, null, null));
  await restrict(engine, builder, fact, restrictions);
  const photo = builder.photo();
  // Un corte que quien pide no puede ver llega vacío en todas las filas: no separa ningún período.
  const cells: (Cell | null)[] = [];
  for (const cut of fact.cuts.filter((one) => one.ofTime)) {
    const seen = cut.target !== null;
    cells.push(seen ? await cutCell(engine, builder, fact, cut, { photos: photos.span }) : null);
  }
  const visible = cells.filter((cell) => cell !== null);
  const keys = definition.key.map((column) => builder.column([], column));
  const filters: SourceCondition[] = [
    { kind: "null", column: cellRef(photo), negated: true },
    ...(await onlyPairs(engine, builder, fact)),
  ];
  for (const condition of fact.conditions) {
    const made = await addCondition(engine, builder, fact, condition);
    if (made !== null) filters.push(made);
  }
  const chosen = builder.compute(
    "integer",
    `CASE WHEN ${photo.alias} IN (${photoLiterals(engine, photos.chosen)}) THEN 1 ELSE 0 END`,
  );
  const built = await builder.build(filters);
  const each = compilePushdown(
    {
      filters: built.filters,
      select: {
        kind: "groups",
        keys: [...visible, ...keys].map(cellRef),
        measures: [{ agg: "max", column: cellRef(chosen) }],
      },
      keepOrder: false,
    },
    built.query,
    engine.dialect,
    built.access,
  );
  const periods = visible.map(
    (cell, i): SourceColumnRef => ({
      name: `k${i}`,
      type: cell.type,
      clean: true,
    }),
  );
  const counted = compilePushdown(
    {
      filters: [
        {
          kind: "compare",
          column: { name: "m0", type: "integer" },
          op: "=",
          to: { type: "integer", value: 0 },
        },
      ],
      select: { kind: "groups", keys: periods, measures: [{ agg: "count_rows", column: null }] },
      keepOrder: false,
    },
    each,
    engine.dialect,
    null,
  );
  const rows = await engine.run(counted, built.applied, built.tables);
  return new Map(
    rows.map((row) => {
      let at = 0;
      const period = cells.map((cell) =>
        cell === null ? null : valueKey(cell.type, (row[at++] ?? null) as CommonValue),
      );
      return [JSON.stringify(period), Number(row[periods.length] ?? 0)];
    }),
  );
}

// ── Moneda ─────────────────────────────────────────────────────────────────────────────

interface Money {
  /** La moneda de cada fila. */
  readonly cell: Cell;
  readonly converter: ReturnType<SourceBuilder["convert"]> | null;
}

async function currencyOf(
  engine: Engine,
  builder: SourceBuilder,
  fact: FactPlan,
  plan: MeasurePlan,
  photos: Photos | null,
): Promise<Money> {
  const { currency } = plan;
  const { dialect } = engine;
  const code = (value: string) => {
    if (!/^[A-Z]{3}$/.test(value)) throw modelError("unknown_name", { name: "currency" });
    return `'${value}'`;
  };
  let written: string;
  if (currency === null) written = "CAST(NULL AS varchar(3))";
  else if (currency.kind === "fixed") written = code(currency.currency);
  else {
    const found = currency.columns.map((spot) => `NULLIF(${builder.at(spot).alias}, '')`);
    if (currency.fallback !== null) found.push(code(currency.fallback));
    written = found.length === 1 ? (found[0] ?? "NULL") : `COALESCE(${found.join(", ")})`;
  }
  const cell = builder.compute("text", written);
  if (!plan.converts) return { cell, converter: null };

  const target = engine.prepared.question.currency ?? "";
  const { rates } = engine.prepared.model;
  const asked = rates?.dateUsed === "asked" ? fact.date : null;
  const own = asked ?? fact.table.definition.date;
  if (rates === undefined || own === undefined) {
    return { cell, converter: builder.convert({ day: cell, currency: cell, target, range: null }) };
  }
  const name = fact.table.name;
  let day: Cell;
  let range: readonly [string, string] | null;
  const snapshot = builder.root.kind === "snapshot";
  const raw = snapshot ? builder.photo() : builder.column([], own.column);
  range = snapshot
    ? (photos?.span ?? null)
    : await writtenDays(engine, fact, { path: [], table: name, ...own });
  if (raw.type === "date") {
    day = raw;
    // Las fotos ya vienen elegidas; una fila nueva de otro día quedaría «sin tasa».
    if (!snapshot) builder.flag(`${name}.${own.column}`, outsideDays(dialect, raw.alias, range), 2);
  } else {
    // El día de un momento es el de la zona del modelo, no el de la sesión de la fuente.
    const placed = (await engine.dayOf(name, own.column, own.kind))(raw.alias);
    const outside = placed.outside ?? (snapshot ? null : outsideDays(dialect, placed.value, range));
    if (outside !== null) builder.flag(`${name}.${own.column}`, outside, 2);
    day = builder.compute("date", placed.value);
  }
  return { cell, converter: builder.convert({ day, currency: cell, target, range }) };
}

/** Si el día cae fuera de los que se miraron al empezar. */
function outsideDays(
  dialect: SqlDialect,
  day: string,
  range: readonly [string, string] | null,
): string {
  if (range === null) return `${day} IS NOT NULL`;
  return `${day} < ${dateLiteral(dialect, range[0])} OR ${day} > ${dateLiteral(dialect, range[1])}`;
}

// ── Un grupo de medidas ────────────────────────────────────────────────────────────────

const COUNTS: ReadonlySet<string> = new Set(["count", "count_distinct", "count_rows"]);

/** Con qué tipo sale la cifra, antes de juntar las fechas de una foto si `mode` es `none`. */
export function outputType(plan: MeasurePlan, mode: PhotoMode = photoMode(plan)): CommonType {
  const { agg, value } = plan;
  const input = value?.type ?? "integer";
  // Dividir por la tasa da un aproximado, como toda división por fila.
  const inverse = value?.kind === "formula" && value.inverse;
  const whole: CommonType = COUNTS.has(agg)
    ? "integer"
    : agg === "avg"
      ? input === "float"
        ? "float"
        : "decimal"
      : plan.converts && !inverse
        ? "decimal"
        : input;
  if (mode !== "average-sum" && mode !== "average-dates") return whole;
  return whole === "float" ? "float" : "decimal";
}

/** La suma de `values` dividida por `count`, exacta si lo son. */
function mean(values: readonly FormulaValue[], count: number): FormulaValue {
  if (count === 0) return null;
  const numbers = values.filter((value) => typeof value === "number" || typeof value === "object");
  const exact = numbers.filter((value) => value !== null && isExact(value));
  if (exact.length < numbers.length) {
    const sum = numbers.reduce<number>(
      (total, value) => total + (value === null ? 0 : (toFloat(value) ?? 0)),
      0,
    );
    return finite(sum / count);
  }
  const zero = { n: 0n, d: 1n, scale: 0 };
  return divide(
    exact.reduce((total, value) => add(total, value), zero),
    { n: BigInt(count), d: 1n, scale: 0 },
  );
}

/** Lo que resumió la fuente, sin redondear: un promedio llega como su suma y su cuenta. */
function totalOf(
  { agg }: SourceMeasure,
  type: CommonType,
  value: CommonValue,
  [sum = null, count = null]: readonly CommonValue[],
): FormulaValue {
  if (type === "binary") return null;
  if (agg !== "avg") return readValue(value, type);
  if (sum === null) return null;
  return mean([type === "float" ? Number(sum) : exactOf(String(sum))], Number(count));
}

/** Las columnas de una fórmula por fila, y las marcas de las filas donde le faltaba una parte. */
async function formulaCells(
  engine: Engine,
  builder: SourceBuilder,
  input: FormulaInput,
): Promise<{ readonly value: Cell; readonly missing: SourceMeasure[] }> {
  for (const { table, column, dateKind } of input.columns) {
    // Lo que se declaró de una fecha tiene que ser cierto en los datos.
    if (dateKind !== null) await engine.checkKind(table, column, dateKind);
  }
  const options = formulaOptions(engine, input.columns, (at) => builder.inFormula(builder.at(at)));
  const { type, value } = formulaSummarySql(input.summary, { ...options, kinds: input.kinds });
  if (value === null) throw modelError("formula_not_available", { name: input.summary.fn });
  const cell = builder.formula(type, value);
  if (input.missing === null) return { value: cell, missing: [] };
  const { formula, kinds } = input.missing;
  const flag = builder.formula("boolean", formulaSql(formula, { ...options, kinds })).alias;
  const count = (condition: string): SourceMeasure => ({
    agg: "sum",
    column: cellRef(builder.outer("integer", `CASE WHEN ${condition} THEN 1 ELSE 0 END`)),
  });
  return {
    value: cell,
    missing: [
      count(flag),
      ...input.columns.map((at) => count(`${flag} AND ${builder.at(at).alias} IS NULL`)),
    ],
  };
}

/** Un sí/no como 1 y 0: no toda fuente sabe cuál es el menor de dos. */
function booleanAsNumber(builder: SourceBuilder, cell: Cell): Cell {
  if (cell.type !== "boolean") return cell;
  return builder.compute(
    "integer",
    `CASE WHEN ${cell.alias} IS NULL THEN NULL WHEN ${cell.alias} THEN 1 ELSE 0 END`,
  );
}

/** Cuántas filas del detalle hay detrás de cada grupo: la suma de los conteos de filas del resumen. */
function summaryRows(builder: SourceBuilder, summary: SummaryPick): SourceMeasure {
  const column = rowsColumn(summary);
  if (column === undefined) throw new SummaryMiss();
  return { agg: "sum", column: cellRef(builder.summaryCount(column)) };
}

/** Los avisos del otro período dicen que son de él. */
const ofPeriod = (result: MeasureResult): MeasureResult => ({
  ...result,
  notices: result.notices.map((notice) =>
    "measure" in notice ? { ...notice, compared: true as const } : notice,
  ),
});

export async function runGroup(
  engine: Engine,
  request: GroupRequest,
): Promise<ReadonlyMap<string, MeasureResult>> {
  const results = await runOwn(engine, request);
  if (request.fact.compared === null) return results;
  return new Map([...results].map(([name, result]) => [name, ofPeriod(result)]));
}

/**
 * Con un resumen que la responda, si hay uno (ADR 0286), y si no, con el detalle. Lo que el resumen no
 * trae se nota al armar la sentencia, antes de correrla, y entonces se arma con el detalle.
 */
async function runOwn(
  engine: Engine,
  request: GroupRequest,
): Promise<ReadonlyMap<string, MeasureResult>> {
  const summary = chooseSummary(engine, request);
  if (summary !== null) {
    try {
      return await runIn(engine, request, summary);
    } catch (error) {
      if (!(error instanceof SummaryMiss)) throw error;
    }
  }
  return runIn(engine, request, null);
}

async function runIn(
  engine: Engine,
  request: GroupRequest,
  summary: SummaryPick | null,
): Promise<ReadonlyMap<string, MeasureResult>> {
  const { fact, plans, restrictions, rest } = request;
  const [first] = plans;
  if (first === undefined) return new Map();
  const mode = photoMode(first);
  const split = first.currency?.kind === "columns" && !first.converts;
  const nothing = () =>
    new Map(
      plans.map((plan): [string, MeasureResult] => {
        const type = outputType(plan, mode);
        const cuts = fact.cuts.map((cut) => cut.type);
        return [plan.name, { type, cuts, rows: [], split, notices: [] }];
      }),
    );
  // Ningún día tiene con qué compararse.
  if (fact.compared !== null && fact.compared.fetch === null) return nothing();
  const { definition, name } = fact.table;
  const snapshot = definition.kind === "snapshot";
  // Una elección por pregunta: los grupos y la fila del resto usan las mismas fotos.
  const photos = snapshot ? await chosenPhotos(engine, fact, mode) : null;
  const carry = definition.kind === "snapshot" && definition.gaps === "carry";

  // Sin ninguna foto no hay qué sumar.
  if (photos !== null && photos.chosen.length === 0) return nothing();

  const root: Root = !snapshot
    ? { kind: "table", table: name, summary }
    : carry
      ? snapshotRoot(fact, photos?.chosen ?? [], null)
      : // Siempre escritas, aunque sean todas: una foto que llegue ahora no entra en la suma.
        snapshotRoot(fact, null, photos?.chosen ?? null);
  const builder = new SourceBuilder(engine, root);
  await restrict(engine, builder, fact, restrictions);

  const span: Span = { photos: photos?.span ?? null };
  const cells: Cell[] = [];
  for (const cut of fact.cuts) cells.push(await cutCell(engine, builder, fact, cut, span));
  const filters: SourceCondition[] = await onlyPairs(engine, builder, fact);
  if (snapshot) filters.push({ kind: "null", column: cellRef(builder.photo()), negated: true });
  for (const condition of fact.conditions) {
    const made = await addCondition(engine, builder, fact, condition);
    if (made !== null) filters.push(made);
  }

  const money =
    split || first.converts ? await currencyOf(engine, builder, fact, first, photos) : null;
  const converter = money?.converter ?? null;

  const measures: SourceMeasure[] = [];
  /** Lo que se le pide a la fuente: lo mismo, o las cuentas del resumen de donde sale cada medida. */
  const asked: SourceMeasure[] = [];
  /** De cada fórmula por fila, en cuántas le faltaba una parte y en qué columnas. */
  const missing: { plan: MeasurePlan; columns: readonly FormulaColumnAt[] }[] = [];
  const missingMeasures: SourceMeasure[] = [];
  const notes: { plan: MeasurePlan; measures: SourceMeasure[] }[] = [];
  for (const plan of plans) {
    const { agg, value } = plan;
    let input: Cell | null = null;
    const counted = summary === null ? null : summaryMeasure(engine, summary, plan);
    if (summary !== null && counted === null) throw new SummaryMiss();
    if (counted !== null && counted.over.length > 0) {
      // La cifra sale de las cuentas del resumen: una suma de sumas, de conteos, el menor de los menores.
      const cells = counted.over.map(({ agg: own, column }) => ({
        agg: own,
        cell: booleanAsNumber(builder, builder.summaryCount(column)),
      }));
      for (const one of cells) asked.push({ agg: one.agg, column: cellRef(one.cell) });
      measures.push({ agg, column: cellRef(cells[0]?.cell ?? builder.empty("integer")) });
      continue;
    }
    if (value?.kind === "column") input = builder.at(value);
    else if (value !== null) {
      const made = await formulaCells(engine, builder, value);
      input = made.value;
      if (rest === undefined && made.missing.length > 0) {
        missing.push({ plan, columns: value.columns });
        missingMeasures.push(...made.missing);
      }
    }
    // No toda fuente sabe cuál es el menor de dos sí/no.
    if (input !== null && (agg === "min" || agg === "max")) input = booleanAsNumber(builder, input);
    if (converter !== null && money !== null && input !== null) {
      const inverse = value?.kind === "formula" && value.inverse;
      const note = (sql: string): SourceMeasure => ({
        agg: "sum",
        column: cellRef(builder.outer("integer", sql)),
      });
      const there = `${input.alias} IS NOT NULL`;
      notes.push({
        plan,
        measures: [
          note(`CASE WHEN ${converter.missing} AND ${there} THEN 1 ELSE 0 END`),
          note(`CASE WHEN ${converter.fallback} AND ${there} THEN 1 ELSE 0 END`),
          note(`CASE WHEN ${money.cell.alias} IS NULL AND ${there} THEN 1 ELSE 0 END`),
          ...(agg === "sum"
            ? [
                {
                  agg: "sum" as const,
                  column: cellRef(
                    builder.outer(
                      "decimal",
                      `CASE WHEN ${converter.missing} THEN ${input.alias} END`,
                    ),
                  ),
                },
              ]
            : []),
        ],
      });
      if (inverse) {
        // Cuánto vale uno: un valor por unidad de moneda se divide por eso.
        const one = converter.amount({ alias: "1", type: "integer" });
        const float = (sql: string) =>
          `CAST(${sql} AS ${engine.dialect.parameterTypes?.float ?? "double precision"})`;
        const sql = `${float(input.alias)} / NULLIF(${float(one)}, 0)`;
        input = builder.outer("float", sql);
      } else input = builder.outer("decimal", converter.amount(input));
    }
    const measure: SourceMeasure = { agg, column: input === null ? null : cellRef(input) };
    measures.push(measure);
    asked.push(measure);
  }

  // Fecha por fecha: cada una vuelve en su fila.
  const dated = mode === "average-dates" ? builder.photo() : null;
  const keys = [
    ...(rest === undefined ? cells : []),
    ...(split && money !== null ? [money.cell] : []),
    ...(dated === null ? [] : [dated]),
  ];
  // Cuántas filas tiene cada grupo: para decir cuánto quedó «sin dato». De un resumen, sus conteos.
  const rowCount = summary === null ? null : summaryRows(builder, summary);
  const counted: SourceMeasure = rowCount ?? { agg: "count_rows", column: null };
  const built = await builder.build(filters);
  const exclude =
    rest === undefined || cells.length === 0
      ? undefined
      : {
          keys: cells.map(cellRef),
          values: rest.map((combo) =>
            combo.map((value, i): SourceValue => ({ type: cells[i]?.type ?? "text", value })),
          ),
        };
  const all = [...asked, counted, ...missingMeasures];
  const rows = await group(engine, built, keys, all, exclude);

  // ── Leer lo que volvió ─────────────────────────────────────────────────────────────
  interface Read extends MeasureRow {
    /** Cuántas filas tiene el grupo. */
    readonly rows: number;
  }
  const byCount = rest === undefined ? cells.length : 0;
  const read = new Map<string, Read[]>(plans.map((plan) => [plan.name, []]));
  const noCurrency = new Map<string, number>();
  const missingRows: number[] = [];
  for (const row of rows) {
    const by = row.slice(0, byCount) as CommonValue[];
    const currency = split ? ((row[byCount] ?? null) as string | null) : null;
    let at = keys.length;
    const values = plans.map((plan, i) => {
      const measure = measures[i] as SourceMeasure;
      const width = measure.agg === "avg" ? 2 : 1;
      const got = row.slice(at, at + width) as CommonValue[];
      at += width;
      // Un conteo sin filas es cero, también cuando sale de sumar los conteos de un resumen.
      if (summary !== null && measure.agg === "count" && got[0] === null) got[0] = 0;
      const type = outputType(plan, "none");
      let value = sourceMeasureValue(measure, type, got);
      if (type === "boolean" && value !== null) value = Number(value) === 1;
      return { plan, value, total: totalOf(measure, type, value, got) };
    });
    const count = Number(row[at] ?? 0);
    missingMeasures.forEach((_, i) => {
      missingRows[i] = (missingRows[i] ?? 0) + Number(row[at + 1 + i] ?? 0);
    });
    for (const { plan, value, total } of values) {
      // Las filas sin moneda no se suman, ni entre ellas.
      if (split && currency === null) {
        noCurrency.set(plan.name, (noCurrency.get(plan.name) ?? 0) + count);
      } else read.get(plan.name)?.push({ by, currency, value, total, rows: count });
    }
  }

  const types = cells.map((cell) => cell.type);
  const timeCuts = rest === undefined ? fact.cuts : [];
  const periodOf = (by: readonly CommonValue[]) => periodKey(timeCuts, types, by);
  const datesOf = (by: readonly CommonValue[]) => photos?.byPeriod.get(periodOf(by))?.length ?? 0;
  const notices = new Map<string, DataModelNotice[]>(plans.map((plan) => [plan.name, []]));
  const results = new Map<string, MeasureResult>();
  for (const plan of plans) {
    const own = read.get(plan.name) ?? [];
    const type = outputType(plan, mode);
    const averaged = (
      by: readonly CommonValue[],
      currency: string | null,
      total: FormulaValue,
    ): MeasureRow => ({
      by,
      currency,
      value: writeValue(total, type === "float" ? "float" : "decimal"),
      total,
    });
    let out: MeasureRow[];
    if (mode === "average-sum") {
      out = own.map(({ by, currency, total }) =>
        averaged(by, currency, total === null ? null : mean([total], datesOf(by))),
      );
    } else if (mode === "average-dates") {
      const together = new Map<
        string,
        Pick<MeasureRow, "by" | "currency"> & { readonly values: FormulaValue[] }
      >();
      for (const { by, currency, total } of own) {
        const key = JSON.stringify([
          by.map((one, i) => valueKey(types[i] ?? "text", one)),
          currency,
        ]);
        const found = together.get(key) ?? { by, currency, values: [] };
        if (total !== null) found.values.push(total);
        together.set(key, found);
      }
      out = [...together.values()].map(({ by, currency, values }) => {
        // Un día sin ninguno cuenta cero; un día sin promedio ni mayor no entra.
        const count = COUNTS.has(plan.agg) ? datesOf(by) : values.length;
        return averaged(by, currency, mean(values, count));
      });
    } else out = own.map(({ by, currency, value, total }) => ({ by, currency, value, total }));
    results.set(plan.name, {
      type,
      cuts: rest === undefined ? types : fact.cuts.map((cut) => cut.type),
      rows: out,
      split,
      notices: notices.get(plan.name) ?? [],
    });
  }
  if (rest !== undefined) return results;

  // ── Avisos ─────────────────────────────────────────────────────────────────────────
  for (const plan of plans) {
    const list = notices.get(plan.name) ?? [];
    const own = read.get(plan.name) ?? [];
    fact.cuts.forEach((cut, i) => {
      if (cut.target === null || mode === "average-dates" || mode === "average-sum") return;
      const unmatched = own.filter((one) => one.by[i] === null);
      const lost = unmatched.reduce((sum, one) => sum + one.rows, 0);
      if (lost === 0) return;
      const currencies = new Set(unmatched.map((one) => one.currency));
      let amount: string | null = null;
      if (plan.agg === "sum" && currencies.size === 1 && results.get(plan.name)?.type !== "float") {
        const values = unmatched.flatMap((one) => (one.value === null ? [] : [String(one.value)]));
        if (values.length > 0) {
          amount = formatExact(
            values.reduce<Exact>((total, value) => addExact(total, parseExact("decimal", value)), {
              coefficient: 0n,
              scale: 0,
            }),
          );
        }
      }
      list.push({
        code: "unmatched_rows",
        measure: plan.name,
        dimension: cut.name,
        rows: lost,
        amount,
      });
    });
    const without = noCurrency.get(plan.name);
    if (without !== undefined) {
      list.push({ code: "currency_missing", measure: plan.name, rows: without });
    }
  }

  let place = 0;
  for (const { plan, columns } of missing) {
    const [count = 0, ...each] = missingRows.slice(place, place + 1 + columns.length);
    place += 1 + columns.length;
    if (count === 0) continue;
    notices.get(plan.name)?.push({
      code: "empty_operands",
      measure: plan.name,
      of: "rows",
      count,
      columns: columns.flatMap(({ table, column }, i) =>
        (each[i] ?? 0) > 0 ? [{ table, column }] : [],
      ),
    });
  }

  if (converter !== null && money !== null && notes.length > 0) {
    const all = notes.flatMap((one) => one.measures);
    const found = await group(engine, built, [money.cell], all);
    let at = 1;
    for (const { plan, measures: own } of notes) {
      const list = notices.get(plan.name) ?? [];
      let noCurrencyRows = 0;
      for (const row of found) {
        const currency = (row[0] ?? null) as string | null;
        const missing = Number(row[at] ?? 0);
        const fallback = Number(row[at + 1] ?? 0);
        noCurrencyRows += Number(row[at + 2] ?? 0);
        if (missing > 0 && currency !== null) {
          // En un promedio de fotos, lo que falta sumado entre días no es lo que falta a la cifra.
          const averaged = mode === "average-sum" || mode === "average-dates";
          const amount =
            own.length > 3 && !averaged ? ((row[at + 3] ?? null) as CommonValue) : null;
          list.push({
            code: "rate_missing",
            measure: plan.name,
            currency,
            rows: missing,
            amount: amount === null ? null : String(amount),
          });
        }
        if (fallback > 0 && currency !== null) {
          list.push({ code: "rate_fallback", measure: plan.name, currency, rows: fallback });
        }
      }
      if (noCurrencyRows > 0) {
        list.push({ code: "currency_missing", measure: plan.name, rows: noCurrencyRows });
      }
      at += own.length;
    }
  }

  if (photos !== null && (mode === "last" || mode === "first")) {
    const dateColumn = definition.kind === "snapshot" ? definition.date.column : "";
    const visible = ownClass(fact.table, dateColumn) === "normal";
    const missing = carry ? new Map<string, number>() : await missingKeys(engine, request, photos);
    for (const plan of plans) {
      const list = notices.get(plan.name) ?? [];
      const done = new Set<string>();
      for (const row of read.get(plan.name) ?? []) {
        const period = periodOf(row.by);
        const date = photos.byPeriod.get(period)?.[0];
        if (done.has(period) || date === undefined) continue;
        done.add(period);
        const at = fact.cuts.findIndex((cut) => cut.ofTime);
        const label = at < 0 ? null : (row.by[at] ?? null);
        if (visible) {
          list.push({
            code: "photo_date",
            measure: plan.name,
            period: label === null ? null : String(label),
            date,
          });
        }
        const keys = missing.get(period) ?? 0;
        // También dice un día: no sale a quien no ve la fecha.
        if (visible && keys > 0)
          list.push({ code: "photo_missing", measure: plan.name, date, keys });
      }
    }
  }
  return results;
}
