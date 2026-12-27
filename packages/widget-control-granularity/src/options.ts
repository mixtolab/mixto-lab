/**
 * Las opciones del selector de granularidad, leídas en el navegador sin Zod. Las listas son las
 * mismas que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** Las granularidades de una variable de página, en orden: las mismas de `@mixto/core`. */
export const GRAINS = ["hour", "day", "week", "month", "quarter", "year"] as const;
export type Grain = (typeof GRAINS)[number];

/** Las que ofrece de fábrica: las del catálogo de F2 (hora, día, semana y mes). */
export const DEFAULT_GRAINS: readonly Grain[] = ["hour", "day", "week", "month"];

export interface GranularityOptions {
  /** Cuáles ofrece. Se muestran en el orden de `GRAINS`, cada una una vez. */
  readonly grains: readonly Grain[];
  readonly showLabel: boolean;
}

export const DEFAULT_OPTIONS: GranularityOptions = { grains: DEFAULT_GRAINS, showLabel: true };

/** Una lista de granularidades: si trae una que no es de la lista, la de fábrica entera. */
function grainsOf(value: unknown): readonly Grain[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.grains;
  const grains = value.filter((item): item is Grain => GRAINS.some((grain) => grain === item));
  return grains.length === value.length ? grains : DEFAULT_OPTIONS.grains;
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): GranularityOptions {
  return {
    grains: grainsOf(option(options, "grains")),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
  };
}

/** Las que se muestran: en el orden de siempre y sin repetir. */
export const shownGrains = (grains: readonly Grain[]): readonly Grain[] =>
  GRAINS.filter((grain) => grains.includes(grain));
