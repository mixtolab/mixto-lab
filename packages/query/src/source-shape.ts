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
import { type PageShape, zoneClock } from "@mixto/core";
import type { ResultColumn } from "./access";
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
  resolveField,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
  shapeError,
  shapeResult,
} from "./shape";
import { averageExact, finite, formatExact, parseExact } from "./shape-values";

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

export interface SourceShapeInput {
  /** Las columnas del resultado del dataset, como las recibe quien pide. */
  readonly columns: readonly ResultColumn[];
  readonly datetimeKinds: Readonly<Record<string, DatetimeKind>>;
  readonly request: ShapeRequest;
  readonly context: ShapeContext;
  /** Corre una consulta en la fuente, con los permisos y los límites de quien pide. */
  readonly run: (
    query: PushdownQuery,
  ) => Promise<{ readonly rows: readonly Row[]; readonly truncated: boolean }>;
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

// ── El plan ────────────────────────────────────────────────────────────────────────────

/** Lo que una forma necesita, ya revisado por el motor de forma. */
function validate(input: SourceShapeInput) {
  const { request, columns, context } = input;
  const shape = request.shape ?? {};
  const names = [...(shape.groupBy ?? []), ...(shape.measures ?? []).map((m) => m.name)];
  // El motor de forma sin ninguna fila: rechaza lo mismo que rechazaría con todas, y dice el
  // tipo y el vaciado de cada columna de salida.
  const empty = shapeResult(
    { columns, rows: [], truncated: false },
    { ...request, keep: [...(request.keep ?? []), ...names] },
    context,
  );
  return { shape, outputs: new Map(empty.columns.map((column) => [column.name, column])) };
}

export async function shapeInSource(input: SourceShapeInput): Promise<SourceShapeOutput> {
  const { request, columns, context } = input;
  const { shape, outputs } = validate(input);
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

  /** Los campos de los que sale el total de un `share`, a través de otros calculados. */
  const leavesOf = (name: string): string[] => {
    const spec = calculated.find((c) => c.name === name);
    if (spec === undefined) return [name];
    return (spec.op === "ratio" ? [spec.numerator, spec.denominator] : [spec.field]).flatMap(
      leavesOf,
    );
  };
  const shared = [
    ...new Set(calculated.flatMap((c) => (c.op === "share" ? leavesOf(c.field) : []))),
  ];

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
      ...shared,
      ...calculated.flatMap((c) => leavesOf(c.name)),
    ]);
    // En el orden del resultado: el motor entrega las columnas en ese orden.
    const picked = columns.filter((column) => wanted.has(column.name));
    const fields = picked.map((column) => ({ name: column.name, type: column.type }));
    const order = () =>
      orderOf((field) => {
        const index = fields.findIndex((f) => f.name === field);
        return index === -1 ? null : { output: "field", index };
      });
    const base = { filters, select: { kind: "rows" as const, fields } };

    let given: ShapeRequest["given"];
    let rows: readonly Row[];
    let truncated = false;
    if (limit !== undefined) {
      const found = await run({ ...base, ...order(), top: limit.count, keepOrder: true });
      if (found.truncated) throw tooMany(found.rows.length);
      given = { rowsBeforeLimit: totalRows(found.rows), prefix: true };
      rows = found.rows.map((row) => row.slice(0, fields.length));
    } else {
      let found = await run({ ...base, keepOrder: true });
      if (found.truncated && sort.length > 0) {
        // Sigue sin caber: las primeras en el orden pedido, marcadas como cortadas. Con una parte
        // del orden no se sabe cuáles son las primeras.
        const sorted = order();
        if (!sorted.orderComplete) throw cannotShapeInSource("order_not_in_source");
        found = await run({ ...base, ...sorted, keepOrder: true });
        given = { prefix: true };
      }
      truncated = found.truncated;
      rows = found.rows;
    }
    // Con todas las filas, el motor cuenta los totales; con una parte, se piden.
    const partial = given?.prefix === true || truncated;
    if (partial && shared.length > 0) {
      const measures: SourceMeasure[] = shared.map((name) => ({ agg: "sum", column: ref(name) }));
      const totals = await run({
        filters,
        select: { kind: "groups", keys: [], measures },
        keepOrder: false,
      });
      const values = measuresOf(
        totals.rows[0] ?? [],
        0,
        measures,
        shared.map((name) => sourceColumn(name).type),
      );
      given = {
        ...given,
        totals: Object.fromEntries(shared.map((n, i) => [n, values[i] ?? null])),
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
    const width = keys.length + counted.reduce((sum, m) => sum + widthOf(m), 0);

    // Con `sort`, el motor desempata los grupos por sus claves; sin él, quedan como aparecieron:
    // solo entonces importa el orden de llegada, y no pedirlo deja a la fuente agrupar en paralelo.
    const keepOrder = sort.length === 0 && keys.length > 0;
    let found = await run({ filters, select, keepOrder });
    let groupCount: number | undefined;
    if (found.truncated) {
      if (limit === undefined) throw cannotShapeInSource("too_many_groups");
      const sorted = orderOf((field) => {
        const key = groupBy.indexOf(field);
        if (key !== -1) return { output: "key", index: key };
        const measure = names.indexOf(field);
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
      const ties: SourceOrder[] = byKeys
        ? keys.flatMap((key, index): SourceOrder[] =>
            masked(key.name) ? [] : [{ output: "key", index, direction: "asc" }],
          )
        : [];
      const order = [...sorted.order, ...ties];
      // Ordenado solo por columnas vacías, el motor decide por las claves; si la fuente no las
      // ordena igual, no sabe cuáles son los primeros.
      if (order.length === 0 && !keepOrder) throw cannotShapeInSource("order_not_in_source");
      found = await run({ filters, select, order, top: limit.count, keepOrder });
      if (found.truncated) throw tooMany(found.rows.length);
      groupCount = totalRows(found.rows);
    }
    const rows = found.rows.map((row) => rowOf(row.slice(0, width)));

    let totals: Record<string, CommonValue> | undefined;
    if (shared.length > 0) {
      const sums = await run({
        filters,
        select: { kind: "groups", keys: [], measures: counted },
        keepOrder: false,
      });
      totals = named(measuresOf(sums.rows[0] ?? [], 0, counted, types));
    }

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
    const shaped: ShapeInput = { columns: groupColumns, rows, truncated: false };
    const given = {
      ...(totals === undefined ? {} : { totals }),
      ...(groupCount === undefined ? {} : { rowsBeforeLimit: groupCount }),
    };

    let rest: Record<string, CommonValue> | undefined;
    if (
      limit?.rest === true &&
      measures.length > 0 &&
      keys.length > 0 &&
      (groupCount ?? rows.length) > limit.count
    ) {
      // Cuáles son los primeros lo dice el motor, con su orden y sus desempates.
      const first = await input.shape(shaped, {
        ...request,
        shape: { ...rewritten, limit: { count: limit.count, rest: false } },
        keep: [...(request.keep ?? []), ...groupBy],
        given,
      });
      if (limit.count * keys.length > REST_MAX_KEY_VALUES) {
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
      });
      rest = named(measuresOf(others.rows[0] ?? [], 0, counted, types));
    }

    const known = { ...given, ...(rest === undefined ? {} : { rest }) };
    return {
      input: shaped,
      request: { ...request, shape: rewritten, given: known },
    };
  }
}
