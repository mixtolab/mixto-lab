/**
 * Las medidas por fórmula de un modelo (ADR 0228, punto 7): lo que `data-model.ts` revisa de ellas.
 *
 * - `checkModelFormulas` mira el documento solo: nombres, ciclos, desde qué tabla se ve cada resumen.
 * - `checkModelFormulaKinds` mira los tipos, los niveles y las monedas, con las columnas de verdad.
 *
 * El problema de una fórmula sale con la ruta de la pieza que lo tiene:
 * `/measures/margen/value/formula/args/0`.
 */
import type { DataModel, DataModelMeasure, DataModelProblemReason } from "./data-model";
import type { DatasetColumn, DatasetColumnType } from "./datasets";
import type { ProblemParam } from "./documents-problems";
import { type Magnitude, magnitudeOf } from "./format";
import { FORMULA_FUNCTIONS, type FormulaType, isCut } from "./formula/catalog";
import { checkFormula, type FormulaKind, type FormulaScope } from "./formula/check";
import { expandFormula } from "./formula/expand";
import { type FormulaMagnitude, shownMagnitude, simpleMagnitude } from "./formula/magnitudes";
import { namesIn } from "./formula/names";
import type { FormulaCallNode, FormulaNode } from "./formula/nodes";
import { formulaStorageProblem } from "./formula/schema";

type Path = readonly PropertyKey[];
type Report = (
  path: Path,
  reason: DataModelProblemReason,
  params?: Record<string, ProblemParam>,
) => void;

export type DataModelFormulaMeasure = Extract<DataModelMeasure, { value: { kind: "formula" } }>;
export type DataModelAggregateMeasure = Exclude<DataModelMeasure, DataModelFormulaMeasure>;
export const isFormulaMeasure = (measure: DataModelMeasure): measure is DataModelFormulaMeasure =>
  measure.value.kind === "formula";

/** Si la medida, o alguna de las que usa, llama a una de esas funciones. */
function calls(model: DataModel, name: string, functions: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  const inside = (node: FormulaNode): boolean => {
    if (node.kind === "measure") return uses(node.name);
    return node.kind === "call" && (functions.has(node.fn) || node.args.some(inside));
  };
  const uses = (one: string): boolean => {
    if (seen.has(one) || !Object.hasOwn(model.measures, one)) return false;
    seen.add(one);
    const measure = model.measures[one];
    return measure !== undefined && isFormulaMeasure(measure) && inside(measure.value.formula);
  };
  return uses(name);
}

const RUNNING: ReadonlySet<string> = new Set(["running"]);
const COMPARISON: ReadonlySet<string> = new Set(["compared", "change"]);

/** Si la medida lleva un acumulado: su cifra depende del orden de las filas. */
export const usesRunning = (model: DataModel, name: string): boolean => calls(model, name, RUNNING);

/** Si la medida ya mira el período con que se compara la pregunta. */
export const usesComparison = (model: DataModel, name: string): boolean =>
  calls(model, name, COMPARISON);

/** De dónde sale la moneda de los montos que no nombran la suya. */
type CurrencySource = NonNullable<DataModelFormulaMeasure["value"]["currency"]>;

/** La ruta de documento de un lugar de la fórmula. */
const formulaPath = (measure: string, path: readonly number[]): Path => [
  "measures",
  measure,
  "value",
  "formula",
  ...path.flatMap((at) => ["args", at]),
];
/** La misma, desde la ruta escrita de un problema de fórmula: `/args/0/args/1`. */
const problemPath = (measure: string, pointer: string): Path =>
  formulaPath(
    measure,
    pointer
      .split("/")
      .filter((part) => /^\d+$/.test(part))
      .map(Number),
  );

type Reaches = (from: string, to: string) => boolean;

export interface ModelFormulaTools {
  readonly bad: Report;
  /** Si de una tabla se llega a otra, aunque sea por más de un camino. */
  readonly reaches: Reaches;
  /** Deja dicho en `path` el problema de no llegar, o de que haya más de un camino. */
  readonly reach: (from: string, to: string, path: Path) => void;
}

/** Lo que de una fórmula se sabe sin mirar los datasets. */
export function checkModelFormulas(model: DataModel, tools: ModelFormulaTools): void {
  for (const [name, measure] of Object.entries(model.measures)) {
    if (isFormulaMeasure(measure)) checkOne(model, name, measure, tools);
  }
}

function checkOne(
  model: DataModel,
  name: string,
  measure: DataModelFormulaMeasure,
  { bad, reaches, reach }: ModelFormulaTools,
): void {
  const { formula, currency } = measure.value;
  const stored = formulaStorageProblem(formula);
  if (stored !== null) {
    bad(formulaPath(name, []), stored);
    return;
  }
  const measures = new Map(Object.entries(model.measures));
  const expanded = expandFormula(formula, (node) => {
    const used = node.kind === "measure" ? measures.get(node.name) : undefined;
    if (node.kind !== "measure" || !used || !isFormulaMeasure(used)) return null;
    return { key: node.name, name: node.name, formula: used.value.formula };
  });
  if (!expanded.ok) {
    const { path, reason, params } = expanded.problem;
    bad(problemPath(name, path), reason, params);
    return;
  }

  let broken = false;
  const fail: Report = (path, reason, params) => {
    broken = true;
    bad(path, reason, params);
  };
  const hasTable = (table: string, path: Path) => {
    if (Object.hasOwn(model.tables, table)) return true;
    fail(path, "unknown_table", { name: table });
    return false;
  };
  const isDimension = (one: string) =>
    Object.hasOwn(model.dimensions, one) || model.time?.dimension === one;

  const bases: string[] = [];
  const visit = (node: FormulaNode, path: readonly number[]): void => {
    const at = formulaPath(name, path);
    if (node.kind === "column") {
      if (node.table === undefined) fail(at, "unknown_name", { name: node.name, table: null });
      else hasTable(node.table, at);
    } else if (node.kind === "table") hasTable(node.name, at);
    else if (node.kind === "measure") {
      if (!measures.has(node.name)) fail(at, "unknown_name", { name: node.name, table: null });
    } else if (node.kind === "variable") {
      // Una métrica vale lo mismo en todas partes: no depende de la página donde se muestra.
      fail(at, "unknown_name", { name: node.name, table: null });
    } else if (node.kind === "call") {
      const fn = FORMULA_FUNCTIONS.get(node.fn);
      if (!fn) fail(at, "unknown_function", { name: node.fn });
      node.args.forEach((arg, i) => {
        // Un corte es una dimensión del modelo: por ellas se corta una pregunta, no por columnas.
        if (fn && isCut(fn, i)) {
          if (arg.kind === "column" && (arg.table !== undefined || !isDimension(arg.name))) {
            fail(formulaPath(name, [...path, i]), "unknown_dimension", { name: arg.name });
          }
        } else visit(arg, [...path, i]);
      });
      if (fn?.use === "summary" && !broken) {
        const base = baseOf(node, reaches);
        if (base === null) {
          const tables = namedTables(node);
          if (tables.length > 0) fail(at, "many_to_many", { tables });
          // `COUNTROWS()`: en un modelo hay que decir de qué tabla.
          else if (node.fn === "countrows") fail(at, "table_not_named");
          return;
        }
        bases.push(base);
        for (const table of namedTables(node)) reach(base, table, at);
      }
    }
  };
  visit(formula, []);
  if (broken) return;
  const snapshots = bases.some((table) => model.tables[table]?.kind === "snapshot");
  if (snapshots && !measure.overTime) bad(["measures", name, "overTime"], "over_time_required");
  if (!snapshots && measure.overTime) bad(["measures", name, "overTime"], "over_time_not_allowed");
  if (currency?.kind === "column") {
    currency.columns.forEach(({ table }, i) => {
      const at = ["measures", name, "value", "currency", "columns", i, "table"];
      if (!Object.hasOwn(model.tables, table)) bad(at, "unknown_table", { name: table });
    });
  }
}

/** Las tablas que nombra un resumen, en orden. En `COUNTROWS([ventas], …)`, primero esa. */
function namedTables(summary: FormulaCallNode): string[] {
  const { columns, tables } = namesIn(summary);
  const named = columns.flatMap(({ table }) => (table === undefined ? [] : [table]));
  return [...new Set([...tables.map((table) => table.name), ...named])];
}

/**
 * La tabla cuyas filas junta un resumen: la que llega a todas las demás que nombra (ADR 0228, punto
 * 7.1). Entre dos de uno a uno que se llegan entre sí, la primera que se nombra. `null`: ninguna.
 */
export function baseOf(summary: FormulaCallNode, reaches: Reaches): string | null {
  const all = namedTables(summary);
  const [first] = all;
  // La que se cuenta es la que se nombra, no otra que llegue a ella.
  const candidates = summary.args[0]?.kind === "table" && first !== undefined ? [first] : all;
  return candidates.find((from) => all.every((to) => reaches(from, to))) ?? null;
}

// ── Qué se divide ──────────────────────────────────────────────────────────────────────

/** Entregan una cifra con los decimales de una división. */
const DIVIDING = new Set(["divide", "average", "change"]);
/**
 * Lo que entregan no arrastra los decimales de lo que leen: se cuenta, se compara o, al redondear,
 * los decimales ya los eligió quien escribió la fórmula.
 */
const OWN_DECIMALS = new Set([
  "round",
  "count",
  "countunique",
  "countrows",
  "equal",
  "not_equal",
  "less",
  "less_or_equal",
  "greater",
  "greater_or_equal",
]);

/**
 * Si la cifra de una medida sale de una división (`WidgetColumn.divided`, ADR 0261): un promedio,
 * también el de las fechas de una foto, una razón, una variación, y lo que se calcule con ellas.
 */
export function measureDivides(model: DataModel, name: string): boolean {
  const seen = new Set<string>();
  const byMeasure = (name: string): boolean => {
    const measure = Object.hasOwn(model.measures, name) ? model.measures[name] : undefined;
    // Cada medida se mira una vez: así un ciclo, que el documento no admite, tampoco da vueltas.
    if (measure === undefined || seen.has(name)) return false;
    seen.add(name);
    if ("overTime" in measure && measure.overTime === "average") return true;
    if (isFormulaMeasure(measure)) return byNode(measure.value.formula);
    return measure.value.kind === "aggregate" && measure.value.agg === "avg";
  };
  const byNode = (node: FormulaNode): boolean => {
    if (node.kind === "measure") return byMeasure(node.name);
    if (node.kind !== "call" || OWN_DECIMALS.has(node.fn)) return false;
    return DIVIDING.has(node.fn) || node.args.some(byNode);
  };
  return byMeasure(name);
}

// ── Contra los datasets ────────────────────────────────────────────────────────────────

/** El nombre con que se distingue una moneda que sale de otra columna. */
const columnCurrency = (source: Extract<CurrencySource, { kind: "column" }>): Magnitude => ({
  kind: "currency",
  name: [...source.columns.map(({ table, column }) => `${table}.${column}`), source.fallback ?? ""]
    .filter((part) => part !== "")
    .join(", "),
});

/** En qué está un monto que no nombra su moneda. */
function fromSource(
  source: CurrencySource | undefined,
  workspace: string | null,
): { readonly magnitude: Magnitude; readonly varies: boolean } {
  if (source?.kind === "column") return { magnitude: columnCurrency(source), varies: true };
  const name = source?.kind === "fixed" ? source.currency : (workspace ?? "");
  return { magnitude: { kind: "currency", name }, varies: false };
}

export interface ModelFormulaFacts extends ModelFormulaTools {
  readonly warn: Report;
  /** La columna, si está una sola vez y sirve en una fórmula. Deja dicho el problema si no. */
  readonly column: (
    table: string,
    name: string,
    path: Path,
    types?: readonly DatasetColumnType[],
  ) => DatasetColumn | undefined;
  /** Lo que entrega una medida que junta una columna, o `null` si esa medida tiene un problema. */
  readonly aggregate: (name: string, measure: DataModelAggregateMeasure) => DatasetColumn | null;
  /** La moneda del espacio, la que vale para un monto que nadie nombra. */
  readonly workspaceCurrency: string | null;
}

/** Qué es cada parte de la fórmula de una medida sana. */
export type ModelFormulaKinds = ReadonlyMap<string, ReadonlyMap<FormulaNode, FormulaKind>>;

/** Los tipos, los niveles y las monedas de cada medida por fórmula. */
export function checkModelFormulaKinds(
  model: DataModel,
  facts: ModelFormulaFacts,
): ModelFormulaKinds {
  const { bad, warn, reaches, reach, workspaceCurrency } = facts;
  const measures = new Map(Object.entries(model.measures));
  const known = new Map<string, FormulaKind | null>();
  const sound = new Map<string, ReadonlyMap<FormulaNode, FormulaKind>>();
  /**
   * Con tasas, la pregunta puede pedir los montos en cualquier moneda y cada total llega convertido
   * (ADR 0228, 7.5). Por eso dos totales en monedas distintas se pueden juntar, y un número escrito no
   * se les puede sumar: no se sabe en cuál está. Si la pregunta no pide ninguna, lo decide quien calcula.
   */
  const total = (magnitude: FormulaMagnitude | null): FormulaMagnitude | null => {
    if (magnitude === null || model.rates === undefined) return magnitude;
    const name = model.rates.baseCurrency;
    const any = (one: Magnitude | null): Magnitude | null =>
      one?.kind === "currency" ? { kind: "currency", name } : one;
    const [of, per] = [any(magnitude.of), any(magnitude.per)];
    return [of, per].some((one) => one?.kind === "currency")
      ? { of, per, varies: true }
      : magnitude;
  };

  const aggregateKind = (name: string, measure: DataModelAggregateMeasure): FormulaKind | null => {
    const column = facts.aggregate(name, measure);
    if (column === null || column.type === "binary") return null;
    const { format } = measure;
    let magnitude: FormulaMagnitude | null = null;
    if (format?.kind === "currency" && column.currency === null) {
      const from = fromSource(format.currency, workspaceCurrency);
      magnitude = simpleMagnitude(from.magnitude, from.varies);
    } else if (format?.kind === "number" && format.unit !== undefined) {
      magnitude = simpleMagnitude({ kind: "unit", name: format.unit });
    } else if (format?.kind !== "percent") {
      magnitude = simpleMagnitude(magnitudeOf(column, workspaceCurrency ?? undefined));
    }
    return { type: column.type, level: "total", magnitude: total(magnitude) };
  };

  const kindOf = (name: string): FormulaKind | null => {
    const found = known.get(name);
    if (found !== undefined) return found;
    // Un ciclo ya se rechazó mirando el documento; si llega aquí igual, no se queda dando vueltas.
    known.set(name, null);
    const measure = measures.get(name);
    let kind: FormulaKind | null = null;
    if (measure)
      kind = isFormulaMeasure(measure) ? check(name, measure) : aggregateKind(name, measure);
    known.set(name, kind);
    return kind;
  };

  const check = (name: string, measure: DataModelFormulaMeasure): FormulaKind | null => {
    const { formula, currency } = measure.value;
    let broken = false;
    const columns = new Map<string, DatasetColumn>();
    const key = (table: string, column: string) => JSON.stringify([table, column]);
    const source = fromSource(currency, workspaceCurrency);
    const unnamed = (column: DatasetColumn) =>
      column.format === "currency" && (column.currency ?? null) === null;

    const visit = (node: FormulaNode, path: readonly number[]): void => {
      const at = formulaPath(name, path);
      if (node.kind === "column" && node.table !== undefined) {
        if (columns.has(key(node.table, node.name))) return;
        const { table, name: named } = node;
        const column = facts.column(table, named, at);
        if (!column) broken = true;
        else {
          columns.set(key(table, named), column);
          if (currency === undefined && unnamed(column)) {
            const path = ["measures", name, "value", "currency"];
            warn(path, "currency_not_declared", { table, column: named });
          }
        }
      } else if (node.kind === "measure" && kindOf(node.name) === null) {
        bad(at, "broken_measure", { name: node.name });
        broken = true;
      } else if (node.kind === "call") {
        node.args.forEach((arg, i) => {
          visit(arg, [...path, i]);
        });
        // La moneda de la fila tiene que verse desde la tabla que se suma.
        if (FORMULA_FUNCTIONS.get(node.fn)?.use !== "summary" || currency?.kind !== "column")
          return;
        const amounts = namesIn(node).columns.some(({ table, name: column }) => {
          const one = columns.get(key(table ?? "", column));
          return one !== undefined && unnamed(one);
        });
        const base = baseOf(node, reaches);
        if (!amounts || base === null) return;
        currency.columns.forEach(({ table }, i) => {
          reach(base, table, ["measures", name, "value", "currency", "columns", i, "table"]);
        });
      }
    };
    visit(formula, []);
    if (currency?.kind === "column") {
      currency.columns.forEach(({ table, column }, i) => {
        const at = ["measures", name, "value", "currency", "columns", i, "column"];
        if (!facts.column(table, column, at, ["text"])) broken = true;
      });
    }
    // Una columna que ya nombra esa misma moneda no la contradice.
    const said = source.varies ? null : source.magnitude.name;
    const takes = (column: DatasetColumn) =>
      unnamed(column) || (column.format === "currency" && column.currency === said);
    if (!broken && currency !== undefined && ![...columns.values()].some(takes)) {
      bad(["measures", name, "value", "currency"], "currency_not_used");
      broken = true;
    }
    if (broken) return null;

    const scope: FormulaScope = {
      column: (column, table) => {
        if (table === undefined) {
          // Solo llega aquí un corte de `TOTAL`: una dimensión.
          const type = dimensionType(column);
          return type && { type, magnitude: null };
        }
        const found = columns.get(key(table, column));
        if (!found || found.type === "binary") return null;
        if (unnamed(found)) return { type: found.type, ...source };
        return { type: found.type, magnitude: magnitudeOf(found, undefined) };
      },
      measure: (one) => {
        const kind = kindOf(one);
        if (!kind || (kind.level !== "total" && kind.level !== "result")) return null;
        return { type: kind.type, level: kind.level, magnitude: kind.magnitude };
      },
      table: (table) => Object.hasOwn(model.tables, table),
      variable: () => null,
      total,
    };
    const checked = checkFormula(formula, scope);
    if (!checked.ok) {
      for (const { path, reason, params } of checked.problems) {
        bad(problemPath(name, path), reason, params);
      }
      return null;
    }
    const { type, level, magnitude } = checked;
    if (level !== "total" && level !== "result") {
      bad(formulaPath(name, []), "wrong_level", { expected: "total", actual: level });
      return null;
    }
    const kind = checkFormat(name, measure, { type, level, magnitude }, bad);
    if (kind !== null) sound.set(name, checked.kinds);
    return kind;
  };

  const dimensionType = (name: string): FormulaType | null => {
    // Por la fecha común se corta por períodos: cada uno es una fecha.
    if (model.time?.dimension === name) return "date";
    const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
    // Del corte solo importa su nombre: su columna la revisa la dimensión.
    return dimension ? "text" : null;
  };

  for (const name of measures.keys()) kindOf(name);
  return sound;
}

/**
 * Kilos por caja no tiene nombre hasta que alguien se lo pone con `format.unit`, y desde ahí es ese para
 * quien use la medida.
 */
export function withOwnUnit({ format }: DataModelFormulaMeasure, kind: FormulaKind): FormulaKind {
  const unit = format?.kind === "number" ? format.unit : undefined;
  if (unit === undefined || shownMagnitude(kind.magnitude) !== null) return kind;
  return { ...kind, magnitude: simpleMagnitude({ kind: "unit", name: unit }) };
}

/** Lo que la persona dijo de cómo se muestra, contra lo que la fórmula entrega. */
function checkFormat(
  name: string,
  measure: DataModelFormulaMeasure,
  kind: FormulaKind,
  bad: Report,
): FormulaKind | null {
  const { format } = measure;
  if (format === undefined) return kind;
  const at = ["measures", name, "format"];
  if (!["integer", "decimal", "float"].includes(kind.type)) {
    bad(at, "wrong_type", { expected: ["integer", "decimal", "float"], actual: kind.type });
    return null;
  }
  const shown = shownMagnitude(kind.magnitude);
  if (format.kind === "currency") {
    if (shown?.kind === "currency") return kind;
    // Una cuenta que no da un monto no se muestra con el signo de una moneda.
    bad(at, "mixed_units", { expected: shown?.name ?? null, actual: format.kind });
    return null;
  }
  const unit = format.kind === "number" ? format.unit : undefined;
  const clash = format.kind === "percent" || unit !== undefined ? shown : null;
  if (clash && !(clash.kind === "unit" && clash.name === unit)) {
    bad(at, "mixed_units", { expected: clash.name, actual: unit ?? null });
    return null;
  }
  return withOwnUnit(measure, kind);
}
