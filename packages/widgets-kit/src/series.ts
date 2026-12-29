/**
 * Lo que comparten los widgets de series (tarea 14 de F2, ADR 0192): leer el resultado como un eje
 * de categorías o de tiempo con una o más series, y armar la opción del gráfico con las marcas que
 * la persona pide sobre ellas (líneas de referencia, bandas y anotaciones). Es lo mismo en la
 * línea, las barras y el combinado: cada widget dice qué series van y de qué tipo, y aquí se arma
 * el resto. No lleva Zod: lo lee el navegador. El esquema de las marcas está en `series-schema.ts`.
 *
 * Nada de esto escribe estilo: los colores, los grosores y el punteado de una proyección los pone
 * la capa con el tema (ADR 0194). Los números del eje y del aviso salen de la función de formato
 * con la forma que declara cada eje (`valueFormat`).
 */
import type { ChartOption, ChartPick } from "@mixto/charts";
import { resolveFormat, sameMagnitude, type ValueFormat } from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { choice, option, type ValueForm } from "./choices";
import type { PointSelection } from "./control";
import { ABBREVIATE_FROM, comparedValue, slotIndex, toNumber } from "./numbers";

/** Tope de series de un widget de series: el `max` de sus ranuras de medidas. */
export const MAX_SERIES = 6;
/** Tope de cada lista de marcas. */
export const MAX_MARKS = 6;
/** Largo máximo del nombre que la persona le pone a una marca. */
export const MAX_MARK_LABEL = 40;
/** Cómo sale el valor de una línea de referencia: escrito por la persona o calculado de la serie. */
export const REFERENCE_KINDS = ["value", "average", "median", "min", "max"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** Una línea de referencia sobre el eje de valores (una meta, un promedio). */
export interface ReferenceLine {
  readonly label: string;
  readonly kind: ReferenceKind;
  /** El valor, solo con `kind: "value"`. */
  readonly value: number | null;
}

/** Una banda sobre el eje de valores: un rango sano, una zona de alerta. */
export interface ValueBand {
  readonly label: string;
  readonly from: number;
  readonly to: number;
}

/** Una banda sobre el eje de categorías o de tiempo: una campaña, un feriado largo. */
export interface PeriodBand {
  readonly label: string;
  /** El valor del eje donde empieza y donde termina, escrito como viene en el resultado. */
  readonly from: string;
  readonly to: string;
}

/** Una anotación: un nombre sobre el punto de una serie. */
export interface Annotation {
  readonly label: string;
  /** El valor del eje del punto, escrito como viene en el resultado. */
  readonly at: string;
  /** La serie, por su lugar (desde 0) en el orden en que el widget las dibuja. */
  readonly series: number;
}

export interface Marks {
  readonly references: readonly ReferenceLine[];
  readonly valueBands: readonly ValueBand[];
  readonly periodBands: readonly PeriodBand[];
  readonly annotations: readonly Annotation[];
}

export const NO_MARKS: Marks = { references: [], valueBands: [], periodBands: [], annotations: [] };

const text = (value: unknown): string =>
  typeof value === "string" ? value.slice(0, MAX_MARK_LABEL) : "";
const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value.slice(0, MAX_MARKS) : [];

/** Las marcas que el visor entrega ya validadas. Lo que no sirve se deja fuera, no se inventa. */
export function readMarks(options: unknown): Marks {
  const references = listOf(option(options, "references")).flatMap((given) => {
    const kind = choice(REFERENCE_KINDS, option(given, "kind"), "value");
    const value = finite(option(given, "value"));
    if (kind === "value" && value === null) return [];
    return [{ label: text(option(given, "label")), kind, value: kind === "value" ? value : null }];
  });
  const valueBands = listOf(option(options, "valueBands")).flatMap((given) => {
    const from = finite(option(given, "from"));
    const to = finite(option(given, "to"));
    return from === null || to === null ? [] : [{ label: text(option(given, "label")), from, to }];
  });
  const periodBands = listOf(option(options, "periodBands")).flatMap((given) => {
    const from = option(given, "from");
    const to = option(given, "to");
    return typeof from === "string" && typeof to === "string" && from !== "" && to !== ""
      ? [{ label: text(option(given, "label")), from, to }]
      : [];
  });
  const annotations = listOf(option(options, "annotations")).flatMap((given) => {
    const at = option(given, "at");
    const series = option(given, "series") ?? 0;
    return typeof at === "string" && at !== "" && Number.isInteger(series) && Number(series) >= 0
      ? [{ label: text(option(given, "label")), at, series: Number(series) }]
      : [];
  });
  return { references, valueBands, periodBands, annotations };
}

/** How a line is told apart from the ones that carry the data itself (ADR 0296). */
export const SERIES_TONES = ["solid", "muted", "target"] as const;
export type SeriesTone = Exclude<(typeof SERIES_TONES)[number], "solid">;

/** Una serie que el widget pide dibujar. */
export interface SeriesPart {
  readonly type: "line" | "bar";
  /** El nombre que ve la persona: el de la opción o el de su columna. */
  readonly name: string;
  /** La ranura y el lugar en ella de su columna. */
  readonly slot: string;
  readonly position: number;
  /** La ranura de su proyección, que se empareja por lugar; `null` sin proyección. */
  readonly projection: string | null;
  /** 0, el eje de la izquierda (o el de abajo, de lado); 1, el de la derecha. */
  readonly valueAxis: 0 | 1;
  /** Las series con la misma pila se suman una encima de otra. */
  readonly stack: string | null;
  /** Rellenar bajo la línea. */
  readonly area: boolean;
  /** On a line: a quiet gray to compare against, or a dashed goal. Absent, its theme color. */
  readonly tone?: SeriesTone | undefined;
  /** En una línea, el nombre con que se dibuja su período de comparación, si el resultado lo trae. */
  readonly compared?: string | undefined;
}

/** La forma de un eje de valores: la de su primera columna, con lo que la persona fijó. */
export interface ValueAxisPlan {
  readonly slot: string;
  readonly form: ValueForm;
}

export interface SeriesPlan {
  /** La ranura del eje de categorías o de tiempo. */
  readonly axis: string;
  readonly series: readonly SeriesPart[];
  readonly valueAxes: readonly [ValueAxisPlan] | readonly [ValueAxisPlan, ValueAxisPlan];
  /** Barras de lado: las categorías van de arriba abajo. */
  readonly horizontal: boolean;
  readonly marks: Marks;
  /** Write each line's last value at its end (ADR 0296). */
  readonly endValues?: boolean | undefined;
  /** `false`: the value axis fits the data instead of starting at zero. Only for lines. */
  readonly fromZero?: boolean | undefined;
}

/** El lugar de una columna en el resultado, o `-1` si la ranura no la tiene. */
const at = (result: WidgetResult, slot: string, position: number) =>
  (result.slots[slot]?.length ?? 0) > position ? slotIndex(result, slot, position) : -1;

/** Lo que la capa entiende como «sin dato» en una categoría (`value-format.ts` de la capa). */
const NO_CATEGORY = "-";

/** Cómo va el eje de categorías: fechas sin hora como categorías, instantes en un eje de tiempo. */
function categoryAxis(column: WidgetColumn | undefined) {
  if (column?.type === "datetime") return { kind: "time" as const, shape: shape(column, {}) };
  if (column?.type === "date") return { kind: "category" as const, shape: shape(column, {}) };
  return { kind: "category" as const, shape: null };
}

function shape(
  column: WidgetColumn | undefined,
  override: Parameters<typeof resolveFormat>[1],
): ValueFormat | null {
  return column ? resolveFormat(column, override) : null;
}

/** Una columna sin lo que dice en qué está: para el eje que junta varias cosas. */
const unnamed = (column: WidgetColumn | undefined): WidgetColumn | undefined =>
  column && { ...column, format: undefined, currency: undefined, unit: undefined };

/** La forma de un eje de valores. Abrevia como la cifra de un indicador (`writers.value`). */
function valueShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  largest: number,
): ValueFormat | null {
  const compact =
    form.abbreviate === "always" || (form.abbreviate === "auto" && largest >= ABBREVIATE_FROM);
  return shape(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? (compact ? { decimals: null } : {}) : { decimals: form.decimals }),
    compact,
  });
}

/** La forma de cada valor en el aviso: entera, sin abreviar. */
function pointShape(column: WidgetColumn | undefined, form: ValueForm): ValueFormat | null {
  return shape(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? {} : { decimals: form.decimals }),
    compact: false,
  });
}

/** El valor del eje como lo escribe la persona en una marca: el texto que trae el resultado. */
const written = (raw: unknown): string =>
  raw === null || raw === undefined ? "" : typeof raw === "string" ? raw : String(raw);

/**
 * La opción del gráfico. Las filas van en el orden en que llegan: el orden lo decide la forma.
 * Una fila sin valor en el eje se dibuja como «sin dato», no se pierde.
 */
export function seriesOption(
  result: WidgetResult,
  plan: SeriesPlan,
  currency?: string | undefined,
): ChartOption {
  const axisAt = at(result, plan.axis, 0);
  const axisColumn = result.columns[axisAt];
  const category = categoryAxis(axisColumn);
  const rows = result.rows;
  const keys = rows.map((row) => row[axisAt]);
  const time = category.kind === "time";
  const instants = keys.map((key) => {
    const parsed = typeof key === "string" ? Date.parse(key) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : null;
  });
  const categories = keys.map((key) =>
    key === null || key === undefined || key === "" ? NO_CATEGORY : written(key),
  );
  const xOf = (index: number) => (time ? instants[index] : categories[index]);

  const columnsOf = (slot: string) => {
    const index = at(result, slot, 0);
    return index < 0 ? undefined : result.columns[index];
  };
  const columnAt = (slot: string | null, position: number) =>
    slot === null ? undefined : result.columns[at(result, slot, position)];
  /** ¿Las columnas que dibujan estas partes están en la misma moneda o unidad? */
  const together = (parts: readonly SeriesPart[]) =>
    sameMagnitude(
      parts.flatMap((part) => [
        columnAt(part.slot, part.position),
        columnAt(part.projection, part.position),
      ]),
      currency,
    );
  // Una pila que juntaría monedas o unidades distintas no se apila: su altura no diría nada.
  const parts = plan.series.map((part) => {
    if (part.stack === null) return part;
    const pile = plan.series.filter(
      (other) => other.stack === part.stack && other.valueAxis === part.valueAxis,
    );
    return together(pile) ? part : { ...part, stack: null };
  });
  /**
   * Dónde termina, en una fila, cada serie que se dibuja: su valor o, en una pila, la suma que
   * arma la librería (`samesign`: cada valor se suma sobre la serie anterior de su pila cuyo total
   * tiene su signo). Va en el orden de la opción: cada real y, detrás, su proyección.
   */
  const reached = (row: readonly unknown[]) => {
    const drawn: { order: number; projected: boolean; pile: string | null; top: number | null }[] =
      [];
    for (const [order, part] of parts.entries()) {
      for (const [slot, projected] of [
        [part.slot, false],
        [part.projection, true],
      ] as const) {
        if (slot === null) continue;
        const index = at(result, slot, part.position);
        if (projected && index < 0) continue;
        const pile =
          part.stack === null ? null : projected ? projectionStack(part.stack) : part.stack;
        const value = index < 0 ? null : toNumber(row[index]);
        let top = value;
        if (value !== null && pile !== null) {
          for (const below of [...drawn].reverse()) {
            if (below.pile !== pile || below.top === null) continue;
            const axisOf = parts[below.order]?.valueAxis;
            if (axisOf !== part.valueAxis) continue;
            if ((value >= 0 && below.top > 0) || (value <= 0 && below.top < 0)) {
              top = value + below.top;
              break;
            }
          }
        }
        drawn.push({ order, projected, pile, top });
      }
    }
    return drawn;
  };
  /** El valor más grande que alcanza un eje, para saber si se abrevia: en una pila, su suma. */
  const largest = (axis: 0 | 1) => {
    let top = 0;
    for (const row of rows) {
      for (const one of reached(row)) {
        if (one.top === null || parts[one.order]?.valueAxis !== axis) continue;
        top = Math.max(top, Math.abs(one.top));
      }
    }
    return top;
  };

  const pointsOf = (index: number): (number | null)[] =>
    rows.map((row) => (index < 0 ? null : toNumber(row[index])));
  /**
   * Cada punto lleva su fila (`row`, ADR 0205): por ella se elige al hacer clic. En un eje de
   * tiempo una fila sin instante no se dibuja, así que el lugar del punto no es la fila. Un punto
   * sin valor también la lleva: su categoría sigue siendo esa fila.
   */
  const pair = (values: readonly (number | null)[]) =>
    time
      ? values.flatMap((value, row) => {
          const instant = instants[row];
          return instant === null || instant === undefined
            ? []
            : [{ value: [instant, value], row }];
        })
      : values.map((value, row) => ({ value, row }));

  const series: DrawnSeries[] = [];
  const firstOnAxis = new Map<0 | 1, number>();
  /** Dónde quedó en la opción la serie real de cada parte: una proyección suma otra detrás. */
  const placed: number[] = [];
  parts.forEach((part, order) => {
    const index = at(result, part.slot, part.position);
    const column = result.columns[index];
    const real = pointsOf(index);
    const own = plan.valueAxes[part.valueAxis];
    const valueFormat = pointShape(column, own?.form ?? DEFAULT_SERIES_FORM);
    const projectedAt = projectionAt(result, part);
    const projected = projectedAt < 0 ? null : pointsOf(projectedAt);
    // La proyección empieza en el último punto real: el trazo no se corta entre las dos.
    let last = -1;
    for (const [i, value] of real.entries()) if (value !== null) last = i;
    const base = {
      type: part.type,
      name: part.name,
      ...(plan.valueAxes.length > 1
        ? { [plan.horizontal ? "xAxisIndex" : "yAxisIndex"]: part.valueAxis }
        : {}),
      ...(part.stack === null ? {} : { stack: part.stack }),
      // Only the data itself is filled under.
      ...(part.area && part.tone === undefined ? { areaStyle: {} } : {}),
      ...(part.tone === "muted" ? { muted: true } : {}),
      ...(part.tone === "target" ? { goalLine: true } : {}),
      ...(plan.endValues && part.tone !== "target" ? { lastValue: true } : {}),
      ...(valueFormat ? { valueFormat } : {}),
    };
    const drawn: DrawnSeries = { ...base, data: pair(real) };
    if (!firstOnAxis.has(part.valueAxis)) firstOnAxis.set(part.valueAxis, order);
    placed.push(series.length);
    series.push(drawn);
    if (projected) {
      const projectedColumn = result.columns[projectedAt];
      // Solo en la misma moneda o unidad la proyección parte del último real y se escribe como él.
      const joins = sameMagnitude([column, projectedColumn], currency);
      const continued = projected.map((value, i) =>
        i < last ? null : i === last && joins ? (real[i] ?? null) : value,
      );
      const otherFormat = joins
        ? null
        : pointShape(projectedColumn, own?.form ?? DEFAULT_SERIES_FORM);
      // En una pila, las proyecciones se apilan entre ellas: sobre la real se contaría dos veces.
      series.push({
        ...base,
        ...(otherFormat ? { valueFormat: otherFormat } : {}),
        ...(part.stack === null ? {} : { stack: projectionStack(part.stack) }),
        projected: true,
        data: pair(continued),
      });
    }
    // Justo detrás de la suya: la capa le da su color por ese lugar.
    const name = comparedName(result, part);
    if (name !== null) {
      const field = result.slots[part.slot]?.[part.position] ?? "";
      series.push({
        type: "line",
        name,
        ...(plan.valueAxes.length > 1
          ? { [plan.horizontal ? "xAxisIndex" : "yAxisIndex"]: part.valueAxis }
          : {}),
        ...(valueFormat ? { valueFormat } : {}),
        compared: true,
        data: pair(rows.map((_, row) => toNumber(comparedValue(result, row, field)))),
      });
    }
  });

  addMarks(series, plan, {
    first: firstOnAxis.get(0) ?? 0,
    keyOf: (raw) => {
      const index = keys.findIndex((key) => written(key) === raw);
      return index < 0 ? null : xOf(index);
    },
    valueOf: (order, raw) => {
      const row = rows[keys.findIndex((key) => written(key) === raw)];
      // En una pila el punto va donde termina su tramo, no a la altura de su valor.
      const drawn = row ? reached(row).find((one) => one.order === order && !one.projected) : null;
      return drawn?.top ?? null;
    },
    seriesAt: (order) => placed[order] ?? -1,
  });

  const categoryAxisOption = time
    ? { type: "time", ...(category.shape ? { valueFormat: category.shape } : {}) }
    : {
        type: "category",
        data: categories,
        ...(category.shape ? { valueFormat: category.shape } : {}),
        ...(plan.horizontal ? { inverse: true } : {}),
      };
  const valueAxes = plan.valueAxes.map((axis, i) => {
    // Un eje con series en monedas o unidades distintas no nombra ninguna: cada serie dice la suya
    // en el aviso.
    const one = together(parts.filter((part) => part.valueAxis === i));
    const shown = valueShape(
      one ? columnsOf(axis.slot) : unnamed(columnsOf(axis.slot)),
      one ? axis.form : { ...axis.form, format: "number" },
      largest(i === 0 ? 0 : 1),
    );
    // Con dos ejes de valores, la grilla es la del primero: dos grillas no coinciden y no se sabe
    // a cuál mirar (ADR 0215).
    return {
      type: "value",
      ...(plan.fromZero === false ? { scale: true } : {}),
      ...(shown ? { valueFormat: shown } : {}),
      ...(i > 0 ? { splitLine: { show: false } } : {}),
    };
  });
  const values = valueAxes.length === 1 ? valueAxes[0] : valueAxes;
  return {
    tooltip: { trigger: "axis" },
    ...(plan.horizontal
      ? { xAxis: values, yAxis: categoryAxisOption }
      : { xAxis: categoryAxisOption, yAxis: values }),
    series,
  };
}

/** El nombre de la serie de comparación de una parte, o `null` si no lleva una. */
function comparedName(result: WidgetResult, part: SeriesPart): string | null {
  const field = result.slots[part.slot]?.[part.position];
  if (part.compared === undefined || part.type !== "line" || field === undefined) return null;
  // Sin comparar (o sin poder), no hay valor que pedir: `undefined`, haya filas o no.
  return comparedValue(result, 0, field) === undefined ? null : part.compared;
}

/** El lugar de la columna de la proyección de una parte, o `-1` si no la tiene. */
const projectionAt = (result: WidgetResult, part: SeriesPart) =>
  part.projection === null ? -1 : at(result, part.projection, part.position);

/**
 * El campo que dibuja cada serie de la opción, en su orden: el de su columna. Una proyección dice
 * el de la serie que continúa: la persona ve una sola serie, con su tramo punteado, y lo que elige
 * es esa medida (ADR 0192, «El clic»). Va en el mismo orden que `seriesOption`.
 */
export function seriesFields(result: WidgetResult, plan: SeriesPlan): readonly string[] {
  return plan.series.flatMap((part) => {
    const field = result.slots[part.slot]?.[part.position] ?? "";
    const times =
      1 + (projectionAt(result, part) < 0 ? 0 : 1) + (comparedName(result, part) === null ? 0 : 1);
    return Array.from({ length: times }, () => field);
  });
}

/**
 * El clic en un gráfico de series, o `undefined` si el documento no le da interacciones a `select`
 * (ADR 0205): entonces la capa no escucha. Sobre un punto, la fila y el campo de su serie; sobre
 * una categoría entera, solo la fila. Una serie que no está en `fields` no elige nada: no se
 * escribe un campo que no se sabe.
 */
export function seriesPick(
  selection: PointSelection | null,
  fields: readonly string[],
): ((pick: ChartPick) => void) | undefined {
  if (!selection) return undefined;
  return (pick) => {
    if (pick.series === null) {
      selection.pick(pick.row);
      return;
    }
    const field = fields[pick.series];
    if (field !== undefined && field !== "") selection.pick(pick.row, field);
  };
}

/** La pila de las proyecciones de una pila: aparte, para no sumarse sobre las series reales. */
const projectionStack = (stack: string) => `${stack}:projection`;

/** Una serie ya armada: la forma de la librería, con el tipo que la capa pide. */
type DrawnSeries = Record<string, unknown> & { type: SeriesPart["type"] };

const DEFAULT_SERIES_FORM: ValueForm = { format: "auto", decimals: null, abbreviate: "auto" };

interface MarkPlace {
  /** La parte sobre la que van las líneas y las bandas: la primera del eje de la izquierda. */
  readonly first: number;
  /** El valor del eje de una fila, por cómo lo escribe la persona; `null` si no hay tal fila. */
  readonly keyOf: (raw: string) => unknown;
  readonly valueOf: (order: number, raw: string) => number | null;
  readonly seriesAt: (order: number) => number;
}

/**
 * Las marcas van sobre las series con la forma de la librería, sin estilo (ADR 0194, punto 4). Una
 * banda o una anotación que nombra un valor del eje que el resultado no trae no se dibuja: no se
 * inventa dónde iría. Una línea de `kind: "value"` la escribió la persona en las opciones y lo
 * declara (`valueIs: "entered"`); las de cálculo son `type`, que calcula la librería. Las bandas
 * solo dicen su nombre y las anotaciones van en `coord`, sobre un dato: no declaran nada.
 */
function addMarks(series: DrawnSeries[], plan: SeriesPlan, place: MarkPlace): void {
  const { marks, horizontal } = plan;
  const valueKey = horizontal ? "xAxis" : "yAxis";
  const categoryKey = horizontal ? "yAxis" : "xAxis";
  const named = (label: string) => (label === "" ? {} : { name: label });
  const lines = marks.references.map((line) =>
    line.kind === "value"
      ? { ...named(line.label), [valueKey]: line.value, valueIs: "entered" }
      : { ...named(line.label), type: line.kind },
  );
  const areas = [
    ...marks.valueBands.map((band) => [
      { ...named(band.label), [valueKey]: Math.min(band.from, band.to) },
      { [valueKey]: Math.max(band.from, band.to) },
    ]),
    ...marks.periodBands.flatMap((band) => {
      const from = place.keyOf(band.from);
      const to = place.keyOf(band.to);
      return from === null || to === null
        ? []
        : [[{ ...named(band.label), [categoryKey]: from }, { [categoryKey]: to }]];
    }),
  ];
  const target = series[place.seriesAt(place.first)];
  if (target && lines.length > 0) target.markLine = { data: lines };
  if (target && areas.length > 0) target.markArea = { data: areas };
  const points = new Map<number, Record<string, unknown>[]>();
  for (const note of marks.annotations) {
    const key = place.keyOf(note.at);
    const value = place.valueOf(note.series, note.at);
    if (key === null || value === null || note.series >= plan.series.length) continue;
    const coord = horizontal ? [value, key] : [key, value];
    const list = points.get(note.series) ?? [];
    list.push({ ...named(note.label), coord });
    points.set(note.series, list);
  }
  for (const [order, data] of points) {
    const owner = series[place.seriesAt(order)];
    if (owner) owner.markPoint = { data };
  }
}

/** Largo máximo del nombre que la persona le pone a una serie. */
export const MAX_SERIES_NAME = 60;

/** Los nombres que la persona les puso a las series de una ranura, en su orden. */
export function readNames(options: unknown, key: string): readonly string[] {
  const given = option(options, key);
  return Array.isArray(given)
    ? given.slice(0, MAX_SERIES).map((name) => (typeof name === "string" ? name : ""))
    : [];
}

/** Las partes de una ranura de medidas: una por columna, con su nombre. */
export function partsOf(
  result: WidgetResult,
  slot: string,
  names: readonly string[],
  part: Omit<SeriesPart, "name" | "slot" | "position">,
): SeriesPart[] {
  return (result.slots[slot] ?? []).slice(0, MAX_SERIES).map((field, position) => ({
    ...part,
    name: names[position] || field,
    slot,
    position,
  }));
}
