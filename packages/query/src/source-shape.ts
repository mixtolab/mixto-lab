/**
 * Una forma sobre un resultado que no cabe en el tope de filas (ADR 0226). La fuente filtra,
 * agrupa y, si hay más grupos que el tope, ordena y corta; el motor de forma hace el resto sobre
 * lo que vuelve. Así lo que se dibuja es lo mismo que daría el motor con todas las filas: el
 * orden del texto, los empates, los decimales de un promedio y los calculados salen de él.
 *
 * Qué pide, según la forma:
 * - Con `groupBy` o `measures`: una fila por grupo. Si los grupos pasan el tope y la forma tiene
 *   `limit`, los primeros (con sus empates), ordenados en la fuente.
 * - Sin ellos: las filas que pasan los filtros; con `limit`, las primeras.
 * - Aparte, cuando hacen falta: los totales de `share` y la fila del resto, que se cuentan desde
 *   las filas y no desde los grupos.
 *
 * Lo que la fuente no puede hacer igual que el motor se rechaza con su causa
 * (`SourceShapeCause`); nunca se entrega un número parecido.
 */
import {
  type CommonType,
  type CommonValue,
  isCommonValue,
  type Row,
  toCommonValue,
} from "@mixto/connectors";
import { calculatedInputs, type PageShape, zoneClock } from "@mixto/core";
import {
  type FormulaCallNode,
  type FormulaType,
  namesIn,
  printFormula,
  readValue,
  writeValue,
} from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { hasTooManyValues } from "./compile";
import { addDays, dayNumber, isCalendarDate } from "./dates";
import {
  cannotShapeInSource,
  type PushdownQuery,
  type SourceColumnRef,
  type SourceCondition,
  type SourceMeasure,
  type SourceOrder,
  type SourceValue,
} from "./pushdown";
import {
  formulasOf,
  resolveField,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
  shapeError,
  shapeResult,
} from "./shape";
import {
  type FormulaField,
  type FormulaFields,
  type FormulaLeaf,
  leafWidth,
  leavesOf,
} from "./shape-formulas";
import { averageExact, finite, formatExact, parseExact, valueKey } from "./shape-values";
import type { PushdownFormulas } from "./source-formulas";

type PageFilter = NonNullable<PageShape["filters"]>[number];
type PageMeasure = NonNullable<PageShape["measures"]>[number];

/** Cuántos valores de claves, como mucho, se mandan de vuelta para contar la fila del resto. */
export const REST_MAX_KEY_VALUES = 5000;

/** Si una columna de fecha y hora trae instantes o horas de reloj. */
export type DatetimeKind = "instant" | "wall";

/**
 * La clase de cada columna `datetime`, mirando las filas que ya llegaron. Una sin ningún valor
 * no aparece: no se puede saber.
 */
export function datetimeKinds(
  columns: readonly ResultColumn[],
  rows: readonly Row[],
): Record<string, DatetimeKind> {
  const out: [string, DatetimeKind][] = [];
  columns.forEach((column, at) => {
    if (column.type !== "datetime") return;
    for (const row of rows) {
      const value = row[at];
      if (typeof value !== "string") continue;
      out.push([column.name, value.endsWith("Z") ? "instant" : "wall"]);
      return;
    }
  });
  return Object.fromEntries(out);
}

export interface SourceShapeRows {
  readonly rows: readonly Row[];
  readonly truncated: boolean;
  /**
   * Cuántos decimales promete quien contestó en una cuenta exacta, si los fija (`exactNumbers`). La escribe
   * con esos o con más, hasta los que guarda: `1.5` llega con 30 o con 38, y los ceros que le puso no son del
   * dato.
   */
  readonly exactDecimals?: number | undefined;
}

export interface SourceShapeInput {
  /** Las columnas del resultado del dataset, como las recibe quien pide. */
  readonly columns: readonly ResultColumn[];
  readonly datetimeKinds: Readonly<Record<string, DatetimeKind>>;
  readonly request: ShapeRequest;
  readonly context: ShapeContext;
  /** Corre una consulta en la fuente, con los permisos y los límites de quien pide. */
  readonly run: (query: PushdownQuery) => Promise<SourceShapeRows>;
  /** Aplica una forma (el motor de forma, donde quien llama lo corra). */
  readonly shape: (input: ShapeInput, request: ShapeRequest) => Promise<ShapedResult>;
}

export type ShapeInput = Parameters<typeof shapeResult>[0];

export interface SourceShapeOutput {
  /** Lo que el motor de forma recibe en lugar del resultado entero. */
  readonly input: ShapeInput;
  readonly request: ShapeRequest;
}

// ── Filtros ────────────────────────────────────────────────────────────────────────────

const isEmptyChoice = (value: unknown): boolean =>
  value === null || value === "" || (Array.isArray(value) && value.length === 0);

type Compare = Extract<SourceCondition, { kind: "compare" }>["op"];

const all = (...of: SourceCondition[]): SourceCondition => ({ kind: "all", of });
const any = (...of: SourceCondition[]): SourceCondition => ({ kind: "any", of });
const not = (of: SourceCondition): SourceCondition => ({ kind: "not", of });
const present = (column: SourceColumnRef): SourceCondition => ({
  kind: "null",
  column,
  negated: true,
});
const compare = (column: SourceColumnRef, op: Compare, to: SourceValue): SourceCondition => ({
  kind: "compare",
  column,
  op,
  to,
});

/**
 * El primer instante de un día en la zona, escrito. `null` si cae fuera de los años que un valor
 * puede escribir: ahí el borde no deja nada afuera.
 */
function dayStart(day: string | null, timezone: string): string | null {
  if (day === null || !isCalendarDate(day)) return null;
  const text = new Date(zoneClock(timezone).startOfDay(dayNumber(day))).toISOString();
  return isCalendarDate(text.slice(0, 10)) ? String(toCommonValue("datetime", text)) : null;
}

const nextDay = (day: string): string | null => (day >= "9999-12-31" ? null : addDays(day, 1));

/** El operador de una comparación contra un valor de una columna que no es de fecha y hora. */
const OPERATORS = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

/**
 * La condición de un filtro, o `null` si no se aplica. Los valores ya pasaron por el motor de
 * forma (`validate`): aquí se escriben, no se vuelven a juzgar.
 */
export function filterCondition(
  filter: PageFilter,
  column: SourceColumnRef,
  input: Pick<SourceShapeInput, "context" | "datetimeKinds">,
): SourceCondition | null {
  if (!("value" in filter)) {
    return { kind: "null", column, negated: filter.op === "not_null" };
  }
  let raw: unknown;
  if (filter.value.kind === "variable") {
    raw = input.context.variables[filter.value.name];
    if (isEmptyChoice(raw)) return null;
  } else {
    raw = filter.value.value;
  }
  const { op } = filter;
  const list = Array.isArray(raw) ? (raw as readonly unknown[]) : [];
  const cannot = () => cannotShapeInSource("filter_not_in_source");

  if (column.type === "datetime") {
    const kind = input.datetimeKinds[column.name];
    if (kind === undefined) throw cannot();
    const zone = input.context.timezone;
    const write = (value: string): SourceValue => ({ type: "datetime", value });
    // Una fecha sola es el día entero: en un instante, el día de la zona del espacio.
    const startOf = (day: string | null) =>
      kind === "instant" ? dayStart(day, zone) : day === null ? null : `${day}T00:00:00`;
    const exact = (value: unknown): string => {
      if (typeof value !== "string" || value.endsWith("Z") !== (kind === "instant")) {
        throw shapeError("invalid_value", { field: column.name });
      }
      return value;
    };
    const from = (value: unknown): SourceCondition => {
      if (!isCalendarDate(value)) return compare(column, ">=", write(exact(value)));
      const start = startOf(value);
      return start === null ? present(column) : compare(column, ">=", write(start));
    };
    const to = (value: unknown): SourceCondition => {
      if (!isCalendarDate(value)) return compare(column, "<=", write(exact(value)));
      const end = startOf(nextDay(value));
      return end === null ? present(column) : compare(column, "<", write(end));
    };
    const equal = (value: unknown) =>
      isCalendarDate(value)
        ? all(from(value), to(value))
        : compare(column, "=", write(exact(value)));
    switch (op) {
      case "eq":
        return equal(raw);
      case "ne":
        return all(present(column), not(equal(raw)));
      case "gte":
        return from(raw);
      case "lte":
        return to(raw);
      case "gt": {
        // Después de un día entero es desde el siguiente. Sin siguiente que escribir, no hay ninguno.
        if (!isCalendarDate(raw)) return compare(column, ">", write(exact(raw)));
        const end = startOf(nextDay(raw));
        return end === null ? any() : compare(column, ">=", write(end));
      }
      case "lt": {
        if (!isCalendarDate(raw)) return compare(column, "<", write(exact(raw)));
        const start = startOf(raw);
        return start === null ? any() : compare(column, "<", write(start));
      }
      case "between":
        return all(from(list[0]), to(list[1]));
      case "in":
        return any(...list.map(equal));
      case "not_in":
        return all(present(column), not(any(...list.map(equal))));
    }
  }

  const sourceValue = (value: unknown): SourceValue => {
    switch (column.type) {
      case "integer":
      case "decimal":
        return { type: "decimal", value: toCommonValue("decimal", value) };
      case "float":
        // Sumar 0 deja `-0` en `0`: un parámetro no lleva `-0`.
        return { type: "float", value: Number(value) + 0 };
      case "boolean":
      case "date":
      case "time":
      case "text":
        if (!isCommonValue(column.type, value)) {
          throw shapeError("invalid_value", { field: column.name });
        }
        return { type: column.type, value };
      default:
        throw cannot();
    }
  };
  const membership = (): SourceCondition => ({ kind: "in", column, values: list.map(sourceValue) });
  switch (op) {
    case "eq":
      return compare(column, "=", sourceValue(raw));
    case "ne":
      return all(present(column), not(compare(column, "=", sourceValue(raw))));
    case "in":
      return membership();
    case "not_in":
      return all(present(column), not(membership()));
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      // El motor ordena el texto con el idioma del espacio, y la fuente no.
      if (column.type === "text") throw cannot();
      return compare(column, OPERATORS[op], sourceValue(raw));
    case "between":
      if (column.type === "text") throw cannot();
      return all(
        compare(column, ">=", sourceValue(list[0])),
        compare(column, "<=", sourceValue(list[1])),
      );
  }
}

// ── Valores que vuelven ────────────────────────────────────────────────────────────────

/** Los tipos que la fuente ordena igual que el motor de forma. */
const ORDERED_IN_SOURCE: ReadonlySet<CommonType> = new Set([
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
]);

/** Cuántas columnas de la respuesta ocupa una medida. */
const widthOf = (measure: SourceMeasure) => (measure.agg === "avg" ? 2 : 1);

/**
 * El valor de una medida como lo entregaría el motor de forma, desde lo que trajo la fuente.
 * `type` es el tipo de salida de la medida.
 */
export function sourceMeasureValue(
  measure: SourceMeasure,
  type: CommonType,
  cells: readonly CommonValue[],
): CommonValue {
  const [value = null, count = null] = cells;
  if (value === null) return measure.agg === "count_rows" ? 0 : null;
  if (measure.agg === "avg") {
    const rows = Number(count);
    if (rows === 0) return null;
    if (type === "float") return finite(Number(value) / rows);
    return formatExact(averageExact(parseExact("decimal", String(value)), rows));
  }
  // La suma de enteros puede volver como decimal.
  if (type === "integer") return toCommonValue("integer", String(value));
  if (type === "decimal") return toCommonValue("decimal", String(value));
  return value;
}

/** Las medidas de una fila de la respuesta, desde la columna `from`. */
function measuresOf(
  row: Row,
  from: number,
  measures: readonly SourceMeasure[],
  types: readonly CommonType[],
): CommonValue[] {
  let at = from;
  return measures.map((measure, index) => {
    const width = widthOf(measure);
    const cells = row.slice(at, at + width) as CommonValue[];
    at += width;
    return sourceMeasureValue(measure, types[index] ?? "integer", cells);
  });
}

/** Lo que dio cada total de las fórmulas, por lo que dice (`printFormula`) o por su medida. */
type Totals = ReadonlyMap<string, readonly CommonValue[]>;
const measureKey = (name: string) => `[${name}]`;
const NO_PLAN: FormulaFields["plan"] = { groupings: [] };

/** Cada resumen una vez, aunque lo pidan varias fórmulas. */
const distinct = (nodes: readonly FormulaCallNode[]): readonly FormulaCallNode[] => [
  ...new Map(nodes.map((node) => [printFormula(node), node])).values(),
];

/** Las columnas de esos totales en lo que recibe el motor de forma, con nombres que nadie más usa. */
function totalColumns(
  leaves: readonly FormulaLeaf[],
  taken: readonly ResultColumn[],
): readonly ResultColumn[] {
  let prefix = "t";
  while (taken.some(({ name }) => name.startsWith(prefix))) prefix = `_${prefix}`;
  const types = leaves.flatMap((leaf): CommonType[] => {
    // El tipo solo dice cómo se empaca: cada valor lo lee quien sabe de qué total es.
    const type = leaf.kind === "summary" ? leaf.type : "decimal";
    return leafWidth(leaf) === 2 ? [type, "integer"] : [type];
  });
  return types.map((type, at) => ({ name: `${prefix}${at}`, type }));
}

/** Un resumen exacto, sin los ceros que le puso la fuente. Los enteros los cuenta en decimal: `12.0000`. */
function exactTotal(
  value: CommonValue,
  type: FormulaType,
  exactDecimals: number | undefined,
): CommonValue {
  if (type !== "integer" && type !== "decimal") return value;
  const text = value === null ? null : String(value);
  // Sin punto no hay relleno: los ceros del final son de la cifra, también si se prometen cero decimales.
  const written = text?.split(".")[1]?.length ?? 0;
  const filled =
    exactDecimals !== undefined && text !== null && written > 0 && written >= exactDecimals;
  return writeValue(readValue(filled ? text.replace(/\.?0+$/, "") : text, "decimal"), type);
}

// ── El plan ────────────────────────────────────────────────────────────────────────────

/** Lo que una forma necesita, ya revisado por el motor de forma. */
function validate(input: SourceShapeInput) {
  const { request, columns, context } = input;
  const shape = request.shape ?? {};
  const names = [
    ...(shape.groupBy ?? []),
    ...(shape.measures ?? []).map((m) => m.name),
    ...(shape.calculated ?? []).flatMap((c) => (c.op === "formula" ? [c.name] : [])),
  ];
  // El motor de forma sin ninguna fila: rechaza lo mismo que rechazaría con todas, y dice el
  // tipo y el vaciado de cada columna de salida.
  const empty = shapeResult(
    { columns, rows: [], truncated: false },
    { ...request, keep: [...(request.keep ?? []), ...names] },
    context,
  );
  const outputs = new Map(empty.columns.map((column) => [column.name, column]));
  const typed = [...outputs].map(
    ([name, { type, masked }]) => [name, { type, masked: masked === true }] as const,
  );
  return { shape, outputs, prepared: formulasOf(shape, columns, new Map(typed), context) };
}

export async function shapeInSource(input: SourceShapeInput): Promise<SourceShapeOutput> {
  const { request, columns, context } = input;
  const { shape, outputs, prepared } = validate(input);
  const floats = columns.filter((column) => column.type === "float").map((column) => column.name);
  const run = (query: PushdownQuery) => input.run({ ...query, floats });
  const byName = new Map(columns.map((column) => [column.name, column]));
  const sourceColumn = (name: string): ResultColumn => {
    const column = byName.get(name);
    if (column === undefined) throw shapeError("unknown_field", { field: name });
    return column;
  };
  const ref = (name: string): SourceColumnRef => ({ name, type: sourceColumn(name).type });
  const filters = (shape.filters ?? []).flatMap((filter) => {
    const condition = filterCondition(filter, ref(filter.field), input);
    return condition === null ? [] : [condition];
  });
  const sort = (shape.sort ?? []).map((s) => ({
    field: resolveField(s.field, context),
    direction: s.direction,
  }));
  const limit = shape.limit;
  const calculated = shape.calculated ?? [];

  /** Los campos de los que sale un calculado, a través de otros. */
  const basesOf = (name: string): readonly string[] => {
    const spec = calculated.find((c) => c.name === name);
    if (spec === undefined) return [name];
    if (spec.op === "formula") return (prepared?.fields.get(name)?.inputs ?? []).flatMap(basesOf);
    return calculatedInputs(spec).flatMap(basesOf);
  };
  /** Los campos de los que sale el total de un `share`: el de una fórmula se pide entero. */
  const totalsFor = (name: string): readonly string[] => {
    const spec = calculated.find((c) => c.name === name);
    if (spec === undefined || spec.op === "formula") return [name];
    return calculatedInputs(spec).flatMap(totalsFor);
  };
  const shared = [
    ...new Set(calculated.flatMap((c) => (c.op === "share" ? totalsFor(c.field) : []))),
  ];
  /** Lo que piden las fórmulas en una consulta, con lo que necesitan para escribirse. */
  const formulasFor = (
    wanted: Partial<Pick<PushdownFormulas, "calculated" | "summaries">>,
  ): Pick<PushdownQuery, "formulas"> => {
    const { calculated: rows = [], summaries = [] } = wanted;
    if (prepared === null || (rows.length === 0 && summaries.length === 0)) return {};
    const used = namesIn(...rows.map((one) => one.formula), ...summaries);
    const { zone: _zone, today, weekStart } = prepared.settings;
    return {
      formulas: {
        calculated: rows,
        summaries,
        datetimes: Object.fromEntries(
          used.columns.flatMap(({ name }) => {
            const kind = input.datetimeKinds[name];
            return kind === undefined ? [] : [[name, kind] as const];
          }),
        ),
        variables: Object.fromEntries(
          used.variables.map(({ name }) => {
            const chosen = prepared.variables.get(name);
            if (chosen === undefined) throw shapeError("unknown_variable", { variable: name });
            return [name, { type: chosen.type, value: writeValue(chosen.value, chosen.type) }];
          }),
        ),
        today,
        weekStart,
        timezone: context.timezone,
      },
    };
  };

  /**
   * Las claves de orden que la fuente respeta, de la primera a la primera que no. Cortar por
   * ellas, con los empates, no deja fuera ninguna fila que el motor habría dejado dentro.
   */
  const orderOf = (
    outputOf: (field: string) => (Omit<SourceOrder, "direction"> & { rounded?: boolean }) | null,
  ): { order: SourceOrder[]; orderComplete: boolean } => {
    const order: SourceOrder[] = [];
    let skipped = 0;
    let rounded = false;
    for (const { field, direction } of sort) {
      const column = outputs.get(field) ?? byName.get(field);
      // Una columna vacía es igual en todas las filas: no ordena nada.
      if (column?.masked === true) {
        skipped += 1;
        continue;
      }
      const output = outputOf(field);
      if (output === null || column === undefined || !ORDERED_IN_SOURCE.has(column.type)) break;
      order.push({ output: output.output, index: output.index, direction });
      // La fuente redondea un promedio (MySQL, a cuatro decimales más que la columna): junta
      // valores distintos, nunca los invierte. Nada puede desempatarlos ahí; salen todos.
      if (output.rounded) {
        rounded = true;
        break;
      }
    }
    if (order.length === 0 && sort.length > skipped) {
      throw cannotShapeInSource("order_not_in_source");
    }
    return { order, orderComplete: !rounded && order.length === sort.length - skipped };
  };
  const tooMany = (rows: number) =>
    cannotShapeInSource(
      limit !== undefined && rows > limit.count ? "too_many_ties" : "too_many_groups",
    );
  /** Cuántas filas había antes de cortar: la última columna de cada fila. */
  const totalRows = (rows: readonly Row[]) => Number(rows[0]?.at(-1) ?? 0);

  if (shape.groupBy === undefined && shape.measures === undefined) {
    return shapeRows();
  }
  return shapeGroups(shape.groupBy ?? [], shape.measures ?? []);

  // ── Sin agrupar ──────────────────────────────────────────────────────────────────────

  async function shapeRows(): Promise<SourceShapeOutput> {
    const against = request.compare?.against;
    const wanted = new Set([
      ...Object.values(request.slots)
        .flat()
        .map((slot) => resolveField(slot, context)),
      ...(against?.kind === "measure" && against.field !== undefined ? [against.field] : []),
      ...(request.keep ?? []),
      ...sort.map((s) => s.field),
      ...calculated.flatMap((c) => basesOf(c.name)),
    ]);
    /** Una fórmula por fila que la fuente puede calcular: sale solo de columnas del dataset. */
    const inSource = (name: string): FormulaField | undefined => {
      const field = prepared?.fields.get(name);
      return field?.inputs.every((one) => byName.has(one)) ? field : undefined;
    };
    // Para cortar por una fórmula, la fuente también la calcula. El valor que se entrega es el del motor.
    const sorted = [...new Set(sort.map((s) => s.field))].flatMap((name) => {
      const field = inSource(name);
      return field === undefined || field.masked ? [] : [{ name, formula: field.formula }];
    });
    // En el orden del resultado: el motor entrega las columnas en ese orden.
    const picked = columns.filter((column) => wanted.has(column.name));
    const fields = picked.map((column) => ({ name: column.name, type: column.type }));
    const order = () => ({
      ...formulasFor({ calculated: sorted }),
      ...orderOf((field) => {
        const index = [...fields, ...sorted].findIndex((f) => f.name === field);
        return index === -1 ? null : { output: "field", index };
      }),
    });
    const plain = (rows: readonly Row[]) => rows.map((row) => row.slice(0, fields.length));
    const base = { filters, select: { kind: "rows" as const, fields } };

    let given: ShapeRequest["given"];
    let rows: readonly Row[];
    let truncated = false;
    if (limit !== undefined) {
      const found = await run({ ...base, ...order(), top: limit.count, keepOrder: true });
      if (found.truncated) throw tooMany(found.rows.length);
      given = { rowsBeforeLimit: totalRows(found.rows), prefix: true };
      rows = plain(found.rows);
    } else {
      let found = await run({ ...base, keepOrder: true });
      if (found.truncated && sort.length > 0) {
        // Sigue sin caber: las primeras en el orden pedido, marcadas como cortadas. Con una parte
        // del orden no se sabe cuáles son las primeras.
        const ordered = order();
        if (!ordered.orderComplete) throw cannotShapeInSource("order_not_in_source");
        found = await run({ ...base, ...ordered, keepOrder: true });
        given = { prefix: true };
      }
      truncated = found.truncated;
      rows = plain(found.rows);
    }
    // Con todas las filas, el motor cuenta los totales; con una parte, se piden.
    const partial = given?.prefix === true || truncated;
    if (partial && shared.length > 0) {
      // Primero las columnas, después las fórmulas: así vienen en la respuesta.
      const plainOnes = shared.filter((name) => !prepared?.fields.has(name));
      const calculatedOnes = shared.filter((name) => prepared?.fields.get(name)?.masked === false);
      const summaries = calculatedOnes.map((name): FormulaCallNode => {
        const field = inSource(name);
        if (field === undefined) throw cannotShapeInSource("measure_not_in_source");
        return { kind: "call", fn: "sum", args: [field.formula] };
      });
      const names = [...plainOnes, ...calculatedOnes];
      const measures: SourceMeasure[] = plainOnes.map((name) => ({
        agg: "sum",
        column: ref(name),
      }));
      const totals = await run({
        filters,
        select: { kind: "groups", keys: [], measures },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      const typeOf = (name: string) => outputs.get(name)?.type ?? sourceColumn(name).type;
      const row = (totals.rows[0] ?? []) as readonly CommonValue[];
      const values = [
        ...measuresOf(row, 0, measures, plainOnes.map(typeOf)),
        ...calculatedOnes.map((name, at) =>
          exactTotal(row[measures.length + at] ?? null, typeOf(name), totals.exactDecimals),
        ),
      ];
      given = {
        ...given,
        totals: Object.fromEntries(names.map((n, i) => [n, values[i] ?? null])),
      };
    }
    const { filters: _applied, ...rest } = shape;
    return {
      input: { columns: picked, rows, truncated },
      request: { ...request, shape: rest, ...(given === undefined ? {} : { given }) },
    };
  }

  // ── Agrupando ────────────────────────────────────────────────────────────────────────

  async function shapeGroups(
    groupBy: readonly string[],
    measures: readonly PageMeasure[],
  ): Promise<SourceShapeOutput> {
    const keys = groupBy.map(ref);
    const masked = (name: string) => outputs.get(name)?.masked === true;
    for (const key of keys) {
      if (key.type === "json" && !masked(key.name)) {
        throw cannotShapeInSource("measure_not_in_source");
      }
    }
    const counted = measures.map((measure): SourceMeasure => {
      if (measure.agg === "count_rows") return { agg: "count_rows", column: null };
      const column = ref(measure.field);
      const unsupported =
        measure.agg === "count_distinct"
          ? column.type === "json"
          : (measure.agg === "min" || measure.agg === "max") &&
            (column.type === "text" || column.type === "boolean");
      if (unsupported && !masked(measure.name)) {
        throw cannotShapeInSource("measure_not_in_source");
      }
      return { agg: measure.agg, column };
    });
    const names = measures.map((m) => m.name);
    const types = names.map((name) => outputs.get(name)?.type ?? "integer");
    const select = { kind: "groups" as const, keys, measures: counted };
    const groupColumns: ResultColumn[] = [...groupBy, ...names].map((name) => ({
      name,
      type: outputs.get(name)?.type ?? "integer",
      ...(masked(name) ? { masked: true as const } : {}),
    }));
    const rowOf = (row: Row): Row => [
      ...row.slice(0, keys.length),
      ...measuresOf(row, keys.length, counted, types),
    ];
    const named = (values: readonly CommonValue[]) =>
      Object.fromEntries(names.map((name, index) => [name, values[index] ?? null]));
    // El mínimo se aplica antes de ordenar y de cortar: si corta la fuente, lo aplica ella. Sobre lo
    // que vuelve, el motor lo repite sin cambiar nada: cada grupo trae sus conteos.
    const minimum: PushdownQuery["minimum"] = request.minimum && {
      rows: request.minimum.rows,
      values: names.flatMap((name, index) =>
        Object.hasOwn(request.minimum?.valueRows ?? {}, name) ? [index] : [],
      ),
      whole: request.minimum.whole,
    };
    const width = keys.length + counted.reduce((sum, m) => sum + widthOf(m), 0);
    const leaves = prepared === null ? [] : leavesOf(prepared);
    const ownSummaries = distinct(
      leaves.flatMap((leaf) =>
        leaf.kind === "summary" && leaf.grouping === prepared?.own ? [leaf.node] : [],
      ),
    );

    // Con `sort`, el motor desempata los grupos por sus claves; sin él, quedan como aparecieron:
    // solo entonces importa el orden de llegada, y no pedirlo deja a la fuente agrupar en paralelo.
    // Con un mínimo, sin `sort` el motor los ordena por las claves (ADR 0282): el orden de llegada
    // podría seguir un valor que no se entrega, así que ni se pide.
    const byKeysOnly = sort.length === 0 && request.minimum !== undefined;
    const keepOrder = sort.length === 0 && keys.length > 0 && !byKeysOnly;
    const asked = { filters, select, ...formulasFor({ summaries: ownSummaries }) };
    let found = await run({ ...asked, keepOrder });
    let groupCount: number | undefined;
    let withheld: NonNullable<ShapeRequest["given"]>["withheld"];
    if (found.truncated) {
      if (limit === undefined) throw cannotShapeInSource("too_many_groups");
      const sorted = orderOf((field) => {
        const key = groupBy.indexOf(field);
        if (key !== -1) return { output: "key", index: key };
        // Una fórmula que es un solo resumen, o una medida con otro nombre, también se ordena ahí.
        const formula = prepared?.fields.get(field)?.formula;
        const written = formula === undefined ? "" : printFormula(formula);
        const summary = ownSummaries.findIndex((node) => printFormula(node) === written);
        if (summary !== -1) {
          const rounded = ownSummaries[summary]?.fn === "average";
          return { output: "measure", index: counted.length + summary, rounded };
        }
        const measure = names.indexOf(formula?.kind === "measure" ? formula.name : field);
        if (measure === -1) return null;
        return { output: "measure", index: measure, rounded: counted[measure]?.agg === "avg" };
      });
      // El desempate del motor es por las claves, de menor a mayor. Si la fuente las ordena igual,
      // salen exactamente las primeras; si alguna es texto o el orden pasa por un promedio, salen
      // todos los empatados.
      const byKeys =
        sort.length > 0 &&
        sorted.orderComplete &&
        keys.every((key) => masked(key.name) || ORDERED_IN_SOURCE.has(key.type));
      // Ordenado solo por las claves, la fuente ordena las primeras que sabe ordenar igual; desde la
      // primera de texto, salen todos los empatados y decide el motor.
      const keyOrder: SourceOrder[] = [];
      for (const [index, key] of keys.entries()) {
        if (masked(key.name)) continue;
        if (!ORDERED_IN_SOURCE.has(key.type)) break;
        keyOrder.push({ output: "key", index, direction: "asc" });
      }
      const ties: SourceOrder[] = byKeys || byKeysOnly ? keyOrder : [];
      const order = [...sorted.order, ...ties];
      // Ordenado solo por columnas vacías, o solo por las claves, el motor decide por ellas; si la
      // fuente no las ordena igual (un texto), no sabe cuáles son los primeros.
      if (order.length === 0 && !keepOrder) throw cannotShapeInSource("order_not_in_source");
      found = await run({ ...asked, order, top: limit.count, keepOrder, minimum });
      if (found.truncated) throw tooMany(found.rows.length);
      groupCount = totalRows(found.rows);
      if (minimum !== undefined) {
        const below = await run({
          filters,
          select,
          keepOrder: false,
          minimum: { ...minimum, countsBelow: true },
        });
        const [groups, ...incomplete] = (below.rows[0] ?? []).map(Number);
        withheld = {
          groups: groups ?? 0,
          measures: minimum.values.flatMap((at, i) => (incomplete[i] ? (names[at] ?? []) : [])),
        };
      }
    }
    const rows = found.rows.map((row) => rowOf(row.slice(0, width)));
    const wantsRest =
      limit?.rest === true &&
      (measures.length > 0 || prepared !== null) &&
      keys.length > 0 &&
      (groupCount ?? rows.length) > limit.count;

    /** Los totales de las fórmulas que trae una fila de la respuesta, por lo que dice cada uno. */
    const totalsIn = (
      { exactDecimals }: SourceShapeRows,
      row: Row,
      from: number,
      summaries: readonly FormulaCallNode[],
    ): Totals => {
      const out = new Map<string, readonly CommonValue[]>();
      let at = from;
      for (const node of summaries) {
        const type = prepared?.kinds.get(node)?.type ?? "integer";
        const came = (row[at] ?? null) as CommonValue;
        const value = exactTotal(came, type, exactDecimals);
        out.set(printFormula(node), node.fn === "average" ? [value, row[at + 1] ?? null] : [value]);
        at += node.fn === "average" ? 2 : 1;
      }
      return out;
    };
    const withMeasures = (totals: Totals, values: Readonly<Record<string, CommonValue>>): Totals =>
      new Map([
        ...totals,
        ...Object.entries(values).map(([name, value]) => [measureKey(name), [value]] as const),
      ]);

    let totals: Record<string, CommonValue> | undefined;
    let whole: Totals = new Map();
    const { plan = NO_PLAN, others: apart = [] } = prepared ?? {};
    const cutsAt = (grouping: number) => plan.groupings[grouping]?.cuts ?? [];
    if (shared.length > 0 || apart.some((grouping) => wantsRest || cutsAt(grouping).length === 0)) {
      const summaries = distinct(plan.groupings.flatMap((one) => one.summaries));
      const sums = await run({
        filters,
        select: { kind: "groups", keys: [], measures: counted },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      const row = sums.rows[0] ?? [];
      totals = named(measuresOf(row, 0, counted, types));
      whole = withMeasures(totalsIn(sums, row, width - keys.length, summaries), totals);
    }

    // Un `TOTAL` que conserva algún corte es otra agrupación: cada grupo toma el valor de la suya.
    const byCuts = new Map<number, ReadonlyMap<string, Totals>>();
    const cutKey = (cuts: readonly number[], value: (at: number, place: number) => CommonValue) =>
      JSON.stringify(
        cuts.map((at, place) => {
          const key = keys[at];
          return key === undefined || masked(key.name)
            ? null
            : valueKey(key.type, value(at, place));
        }),
      );
    for (const grouping of apart) {
      const cuts = cutsAt(grouping);
      if (cuts.length === 0) continue;
      const { summaries = [], measures: named = [] } = plan.groupings[grouping] ?? {};
      const wanted = named.map(({ name }) => names.indexOf(name));
      const asked = wanted.flatMap((at) => counted[at] ?? []);
      const there = await run({
        filters,
        select: { kind: "groups", keys: cuts.flatMap((at) => keys[at] ?? []), measures: asked },
        keepOrder: false,
        ...formulasFor({ summaries }),
      });
      if (there.truncated) throw cannotShapeInSource("too_many_groups");
      const own = asked.reduce((sum, m) => sum + widthOf(m), cuts.length);
      const typesThere = wanted.map((at) => types[at] ?? "integer");
      byCuts.set(
        grouping,
        new Map(
          there.rows.map((row) => {
            const values = measuresOf(row, cuts.length, asked, typesThere);
            const measured = Object.fromEntries(
              named.map(({ name }, i) => [name, values[i] ?? null]),
            );
            return [
              cutKey(cuts, (_, place) => (row[place] ?? null) as CommonValue),
              withMeasures(totalsIn(there, row, own, summaries), measured),
            ];
          }),
        ),
      );
    }
    /** Los totales en el orden en que los lee el motor de forma (`leavesOf`). */
    const inOrder = (from: (leaf: FormulaLeaf) => Totals | undefined): readonly CommonValue[] =>
      leaves.flatMap((leaf) => {
        const key = leaf.kind === "measure" ? measureKey(leaf.name) : printFormula(leaf.node);
        const found = from(leaf)?.get(key);
        // Los avisos no tienen un total de todo, y nadie lo lee.
        return found ?? Array.from({ length: leafWidth(leaf) }, () => null);
      });
    const withTotals = rows.map((row, at): Row => {
      const own = withMeasures(
        totalsIn(found, found.rows[at] ?? [], width, ownSummaries),
        named(row.slice(keys.length) as CommonValue[]),
      );
      const totals = inOrder(({ grouping }) => {
        if (grouping === prepared?.own) return own;
        const cuts = cutsAt(grouping);
        if (cuts.length === 0) return whole;
        const same = byCuts.get(grouping)?.get(cutKey(cuts, (cut) => row[cut] as CommonValue));
        // Cada consulta mira la fuente en su momento: entre una y otra pudo llegar un grupo nuevo.
        if (same === undefined) throw cannotShapeInSource("source_changed");
        return same;
      });
      return [...row, ...totals];
    });

    // El motor de forma recibe una fila por grupo: el máximo de un solo valor es ese valor.
    const { filters: _applied, ...kept } = shape;
    const rewritten: PageShape = {
      ...kept,
      ...(shape.measures === undefined
        ? {}
        : {
            measures: names.map((name) => ({ name, agg: "max" as const, field: name })),
          }),
    };
    const shaped: ShapeInput = {
      columns: [...groupColumns, ...totalColumns(leaves, groupColumns)],
      rows: withTotals,
      truncated: false,
    };
    const formulas = prepared && {
      columns,
      measures,
      at: groupColumns.length,
      all: inOrder(() => whole),
    };
    const given = {
      ...(totals === undefined ? {} : { totals }),
      ...(groupCount === undefined ? {} : { rowsBeforeLimit: groupCount }),
      ...(withheld === undefined ? {} : { withheld }),
      ...(formulas === null ? {} : { formulas }),
    };

    let rest: Record<string, CommonValue> | undefined;
    let restTotals: readonly CommonValue[] | undefined;
    if (wantsRest && limit !== undefined) {
      // Cuáles son los primeros lo dice el motor, con su orden y sus desempates.
      const first = await input.shape(shaped, {
        ...request,
        shape: { ...rewritten, limit: { count: limit.count, rest: false } },
        keep: [...(request.keep ?? []), ...groupBy],
        given,
      });
      // Con un grupo que no sale no hay resto, y ese grupo tampoco cuenta para pasar el límite.
      const { groups: missing = 0 } = first.withheld ?? {};
      if (missing === 0 && first.rowsBeforeLimit > limit.count)
        rest = await restOf(first, limit.count);
    }

    const known = {
      ...given,
      ...(rest === undefined ? {} : { rest }),
      ...(formulas === null || restTotals === undefined
        ? {}
        : { formulas: { ...formulas, rest: restTotals } }),
    };
    return {
      input: shaped,
      request: { ...request, shape: rewritten, given: known },
    };

    /** Las medidas de lo que queda fuera de los primeros. */
    async function restOf(
      first: ShapedResult,
      shown: number,
    ): Promise<Record<string, CommonValue>> {
      if (shown * keys.length > REST_MAX_KEY_VALUES) {
        throw cannotShapeInSource("rest_not_in_source");
      }
      const positions = groupBy.map((name) => first.columns.findIndex((c) => c.name === name));
      const exclude = first.rows.map((row) =>
        keys.map((key, index): SourceValue => {
          const value = (row[positions[index] ?? -1] ?? null) as CommonValue;
          if (!masked(key.name) && (key.type === "float" || key.type === "binary")) {
            throw cannotShapeInSource("rest_not_in_source");
          }
          return { type: key.type, value };
        }),
      );
      // Si todas las claves llegan vacías hay un solo grupo, y aquí no se llega.
      const others = await run({
        filters,
        select: { kind: "groups", keys: [], measures: counted },
        exclude: { keys, values: exclude },
        keepOrder: false,
        ...formulasFor({ summaries: ownSummaries }),
      }).catch((error: unknown) => {
        // La misma pregunta sin los grupos a la vista cupo: los que no caben en la fuente son estos.
        throw hasTooManyValues(error) ? cannotShapeInSource("rest_not_in_source") : error;
      });
      const row = others.rows[0] ?? [];
      const measured = named(measuresOf(row, 0, counted, types));
      const own = withMeasures(totalsIn(others, row, width - keys.length, ownSummaries), measured);
      // Un `TOTAL` en la fila del resto es el de todo, como en el motor de forma.
      restTotals = inOrder(({ grouping }) => (grouping === prepared?.own ? own : whole));
      return measured;
    }
  }
}
