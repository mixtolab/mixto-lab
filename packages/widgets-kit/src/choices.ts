/**
 * Las listas cerradas que las opciones de los widgets comparten, y cómo se leen en el navegador
 * sin Zod. El esquema de cada widget (`index.ts`) usa estas mismas listas, y su `options.test.ts`
 * comprueba que la lectura de aquí y el esquema dan lo mismo (ADR 0173 y 0184).
 */

/** Qué dirección de la variación es buena: define su color. */
export const GOOD_WHEN = ["up", "down", "neither"] as const;
export type GoodWhen = (typeof GOOD_WHEN)[number];

/** La forma del valor. `auto` es la que trae la columna del dataset. */
export const FORMATS = ["auto", "number", "percent", "currency"] as const;
export type FormatChoice = (typeof FORMATS)[number];

/** Cuándo se abrevia el valor (`1,2 M`). `auto`: desde un millón. */
export const ABBREVIATE = ["auto", "always", "never"] as const;
export type Abbreviate = (typeof ABBREVIATE)[number];

/** El color de acento: un lugar de la paleta de gráficos del tema, nunca un color libre. */
export const ACCENTS = ["chart1", "chart2", "chart3", "chart4", "chart5", "chart6"] as const;
export type Accent = (typeof ACCENTS)[number];

/** La clase del tema que pinta un trazo con cada acento. Escritas enteras: así las ve Tailwind. */
export const ACCENT_STROKE: Readonly<Record<Accent, string>> = {
  chart1: "stroke-chart-1",
  chart2: "stroke-chart-2",
  chart3: "stroke-chart-3",
  chart4: "stroke-chart-4",
  chart5: "stroke-chart-5",
  chart6: "stroke-chart-6",
};

/** Los decimales fijos que admite una opción: los mismos que una columna de dataset (ADR 0038). */
export const MAX_DECIMALS = 10;

/** Cómo se escribe un valor: lo que la persona elige encima del ajuste de la columna. */
export interface ValueForm {
  readonly format: FormatChoice;
  /** `null`: los de la columna. */
  readonly decimals: number | null;
  readonly abbreviate: Abbreviate;
}

export const DEFAULT_FORM: ValueForm = { format: "auto", decimals: null, abbreviate: "auto" };

/** Una opción del objeto que entrega el visor; `undefined` si no hay objeto o no la trae. */
export function option(options: unknown, key: string): unknown {
  return typeof options === "object" && options !== null ? Reflect.get(options, key) : undefined;
}

/** Un valor de una lista cerrada, o el de fábrica. */
export function choice<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return list.find((item) => item === value) ?? fallback;
}

export function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Los decimales de una opción: un entero de 0 a `MAX_DECIMALS`, o `null`. */
export function decimalsOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS
    ? value
    : null;
}

/** La forma del valor que traen unas opciones (o un indicador de la fila). */
export function formOf(options: unknown): ValueForm {
  return {
    format: choice(FORMATS, option(options, "format"), DEFAULT_FORM.format),
    decimals: decimalsOf(option(options, "decimals")),
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_FORM.abbreviate),
  };
}
