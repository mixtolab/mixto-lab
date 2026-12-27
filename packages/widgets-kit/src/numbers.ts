/**
 * Lo que un widget hace con los números que le llegan. Los valores viajan como vienen (una cifra
 * decimal llega como texto) y se escriben con la función de formato del producto (ADR 0164): aquí
 * solo se leen, se comparan y se ubican en una ranura. Lo que se calcula (una variación, un
 * avance) se decide con el número tal como queda escrito, no con el que dio la cuenta: la flecha,
 * el color y la meta cumplida dicen lo mismo que el texto (ADR 0184).
 */

import { SHARE_SHAPE, shownShare } from "@mixto/charts/share";
import {
  type FormatOverride,
  formatResultText,
  resolveFormat,
  roundAsWritten,
  sameMagnitude,
  tolerantFormatter,
  type ValueFormat,
} from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat, WidgetResult } from "@mixto/widgets";
import type { ValueForm } from "./choices";

// Con el punto y las cifras que lo siguen en un grupo aparte: con `\d+\.?\d*` un texto largo que no
// es un número traba la página (ADR 0231).
const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** Un número, o `null` si el valor no lo es. Un `NaN` o un infinito no son números aquí. */
export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && NUMBER_TEXT.test(value.trim())) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

/** El lugar de la columna que ocupa un campo de una ranura, o -1 si la ranura no lo tiene. */
export function slotIndex(result: WidgetResult, slot: string, position = 0): number {
  const name = result.slots[slot]?.[position];
  return name === undefined ? -1 : result.columns.findIndex((column) => column.name === name);
}

/** El valor de un campo de una ranura en la primera fila. `undefined` si no hay ranura o fila. */
export function firstValue(result: WidgetResult, slot: string, position = 0): unknown {
  const index = slotIndex(result, slot, position);
  return index < 0 ? undefined : result.rows[0]?.[index];
}

/**
 * El valor con que se compara un campo en una fila, si la forma se comparó (ADR 0264): `null` si
 * no hay dato del otro lado. `undefined` si ese campo no se comparó.
 */
export function comparedValue(result: WidgetResult, row: number, name: string): unknown {
  const comparison = result.comparison;
  if (comparison === undefined || "failed" in comparison) return undefined;
  const at = comparison.measures.indexOf(name);
  return at < 0 ? undefined : (comparison.values[row]?.[at] ?? null);
}

/** La forma pidió compararse y no se pudo: el widget lo dice. */
export const comparisonFailed = (result: WidgetResult): boolean =>
  result.comparison !== undefined && "failed" in result.comparison;

/**
 * El período actual de la comparación todavía no termina (ADR 0162): la variación se muestra sin
 * decir si es buena o mala.
 */
export const comparisonPending = (result: WidgetResult): boolean =>
  result.comparison !== undefined &&
  !("failed" in result.comparison) &&
  result.comparison.periods?.inProgress === true;

/** La variación de `current` respecto de `base`, como fracción. Sin base (o base cero), `null`. */
export function relativeChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null || base === 0) return null;
  const change = (current - base) / Math.abs(base);
  return Number.isFinite(change) ? change : null;
}

/**
 * La variación entre dos porcentajes, en puntos porcentuales: de 24,4 % a 23,8 % son −0,6 puntos.
 * Entre dos tasas se dice así; «bajó un 2,5 %» se lee como si la tasa fuera otra.
 */
export function pointChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null) return null;
  const change = (current - base) * 100;
  return Number.isFinite(change) ? change : null;
}

/** Cuánto de la meta se cumplió, como fracción. Una meta que no es mayor que cero no sirve. */
export function goalProgress(value: number | null, goal: number | null): number | null {
  if (value === null || goal === null || goal <= 0) return null;
  const progress = value / goal;
  return Number.isFinite(progress) ? progress : null;
}

/** Los decimales de todo porcentaje que el widget calcula: la variación y el avance (ADR 0173). */
export const COMPUTED_DECIMALS = 1;

/**
 * El avance de una meta como se escribe, en fracción. Se redondea como todo porcentaje, salvo que
 * un avance que no llegó a la meta nunca se escribe «100,0 %»: con un decimal, 99,96 % se lee
 * «99,9 %». Así `reached` y el texto no se contradicen: «100,0 %» o más es la meta cumplida.
 */
export function shownProgress(progress: number): { shown: number; reached: boolean } {
  const reached = progress >= 1;
  const rounded = roundAsWritten(progress, COMPUTED_DECIMALS + 2);
  // El mayor avance escrito que no llega: 1 − 0,001 con un decimal de porcentaje.
  const below = 1 - 10 ** -(COMPUTED_DECIMALS + 2);
  return { shown: reached || rounded < 1 ? rounded : below, reached };
}

/** Desde qué tamaño se abrevia solo un valor: de un millón en adelante (`1,2 M`). */
export const ABBREVIATE_FROM = 1_000_000;

/**
 * ¿Este valor se escribe abreviado? Con `auto`, desde un millón: por debajo cabe entero en la
 * tarjeta más angosta y se lee mejor (`182.430`, no `182,4 mil`). Lo que no es número no se abrevia.
 */
export function abbreviates(form: ValueForm, value: unknown): boolean {
  if (form.abbreviate !== "auto") return form.abbreviate === "always";
  const number = toNumber(value);
  return number !== null && Math.abs(number) >= ABBREVIATE_FROM;
}

export interface Writers {
  /** Junta los elementos de una lista como el idioma del espacio: «a, b y c». */
  readonly list: (items: readonly string[]) => string;
  /** Escribe un valor de esta columna, con su forma (el ajuste del dataset, y encima el cambio). */
  readonly of: (
    column: WidgetColumn | undefined,
    override?: FormatOverride,
  ) => (value: unknown) => string;
  /** Escribe un valor de esta columna como lo pide la persona: forma, decimales y abreviado. */
  readonly value: (column: WidgetColumn | undefined, form: ValueForm) => (value: unknown) => string;
  /**
   * Escribe con una forma ya resuelta, la misma que se le da a la capa de gráficos (`chartShape`):
   * lo que el widget escribe en HTML junto al gráfico dice cada valor igual que su aviso. `null`
   * (una columna sin forma) lo deja como viene.
   */
  readonly inShape: (shape: ValueFormat | null) => (value: unknown) => string;
  /**
   * El avance de una meta, de una fracción, listo para mostrar (`74,9 %`): `shown` es lo que dice
   * el texto, como fracción, y `reached`, si la meta se cumplió. «100,0 %» solo con la meta
   * cumplida (`shownProgress`).
   */
  readonly progress: (progress: number) => {
    readonly shown: number;
    readonly reached: boolean;
    readonly text: string;
  };
  /**
   * La parte de un todo, de una fracción (`24,0 %`), con la misma regla con que la capa escribe la
   * parte en el lienzo (`@mixto/charts/share`, ADR 0204): lo que el widget escribe fuera del
   * gráfico dice lo mismo que el gráfico.
   */
  readonly share: (share: number) => string;
  /** ¿Las cifras de estas columnas están en lo mismo, y se pueden sumar o comparar? */
  readonly comparable: (...columns: readonly (WidgetColumn | undefined)[]) => boolean;
  /** ¿Esta columna, con lo que pide la persona, se escribe como porcentaje? */
  readonly isPercent: (column: WidgetColumn | undefined, form: ValueForm) => boolean;
  /**
   * La variación de `value` frente a `base`, lista para mostrar: relativa (`+6,2 %`) o, si el
   * valor es un porcentaje, en puntos (`−0,6`, a lo que quien dibuja le suma la unidad). `change`
   * es la variación como queda escrita: lo que redondea a cero es cero, y su flecha y su color son
   * los de «sin cambio», como su texto (`0,0 %`). `baseColumn` es la de `base`: si está en otra
   * moneda o unidad, no hay variación.
   */
  readonly change: (
    column: WidgetColumn | undefined,
    form: ValueForm,
    value: unknown,
    base: unknown,
    baseColumn?: WidgetColumn | undefined,
  ) => { readonly change: number | null; readonly text: string; readonly points: boolean };
}

/** Los formateadores de una pantalla. Armarlos es lo caro: se hace una vez, no por valor. */
export function writers({ environment, reasonText }: WidgetFormat): Writers {
  const formatter = tolerantFormatter(environment);
  const inShape: Writers["inShape"] = (shape) => {
    // Sin columna o sin forma (texto, booleano): se muestra como viene.
    if (shape === null) {
      return (value) =>
        value === null || value === undefined ? reasonText("missing") : String(value);
    }
    const write = formatter.of(shape);
    return (value) => formatResultText(write(value), reasonText);
  };
  const of: Writers["of"] = (column, override = {}) =>
    inShape(column ? resolveFormat(column, override) : null);
  const kindOf = (column: WidgetColumn | undefined, form: ValueForm) =>
    column
      ? (resolveFormat(column, form.format === "auto" ? {} : { kind: form.format })?.kind ?? null)
      : null;
  const relative = formatter.of({
    kind: "percent",
    decimals: COMPUTED_DECIMALS,
    compact: false,
    signed: true,
  });
  const points = formatter.of({
    kind: "number",
    decimals: COMPUTED_DECIMALS,
    compact: false,
    signed: true,
  });
  const share = formatter.of({
    kind: "percent",
    decimals: COMPUTED_DECIMALS,
    compact: false,
    signed: false,
  });
  const partOf = formatter.of(SHARE_SHAPE);
  const comparable: Writers["comparable"] = (...columns) =>
    sameMagnitude(columns, environment.currency);
  return {
    comparable,
    list: (items) => formatter.list(items),
    of,
    inShape,
    isPercent: (column, form) => kindOf(column, form) === "percent",
    change(column, form, value, base, baseColumn) {
      const inPoints = kindOf(column, form) === "percent";
      const other = comparable(column, baseColumn) ? toNumber(base) : null;
      const change = inPoints
        ? pointChange(toNumber(value), other)
        : relativeChange(toNumber(value), other);
      const write = inPoints ? points : relative;
      // Un porcentaje lleva dos decimales más que su fracción: 0,0004 es 0,04 %, que se escribe 0,0 %.
      const written =
        change === null ? null : roundAsWritten(change, COMPUTED_DECIMALS + (inPoints ? 0 : 2));
      return {
        change: written,
        text: formatResultText(write(change), reasonText),
        points: inPoints,
      };
    },
    value(column, form) {
      const base: FormatOverride = {
        ...(form.format === "auto" ? {} : { kind: form.format }),
        ...(form.decimals === null ? {} : { decimals: form.decimals }),
      };
      const whole = of(column, { ...base, compact: false });
      // Los decimales de la columna son los del número entero: los del centavo o la unidad, no
      // los del millón. Aplicados a la cifra abreviada, 1.500.000 con cero decimales se leería
      // «2 M». Abreviado y sin decimales que la persona fije, rige la regla de la función de
      // formato (a lo más uno).
      const short = of(column, {
        ...base,
        compact: true,
        ...(form.decimals === null ? { decimals: null } : {}),
      });
      return (value) => (abbreviates(form, value) ? short(value) : whole(value));
    },
    share: (part) => formatResultText(partOf(shownShare(part)), reasonText),
    progress(progress) {
      const { shown, reached } = shownProgress(progress);
      return { shown, reached, text: formatResultText(share(shown), reasonText) };
    },
  };
}
