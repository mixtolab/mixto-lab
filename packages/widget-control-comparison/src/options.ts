/**
 * Las opciones del alternador de comparación, leídas en el navegador sin Zod. Las listas son las
 * mismas que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import type { PageVariableValue } from "@mixto/core";
import { flag, option } from "@mixto/widgets-kit/choices";

/** Lo que ofrece: no comparar, o comparar con el período anterior o con el año anterior. */
export const COMPARISONS = ["none", "previous_period", "previous_year"] as const;
export type Comparison = (typeof COMPARISONS)[number];

export interface ComparisonOptions {
  /** Cuáles ofrece, en el orden de `COMPARISONS`. */
  readonly choices: readonly Comparison[];
  readonly showLabel: boolean;
}

export const DEFAULT_OPTIONS: ComparisonOptions = { choices: COMPARISONS, showLabel: true };

function choicesOf(value: unknown): readonly Comparison[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.choices;
  const choices = value.filter((item): item is Comparison => COMPARISONS.some((c) => c === item));
  return choices.length === value.length ? choices : DEFAULT_OPTIONS.choices;
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): ComparisonOptions {
  return {
    choices: choicesOf(option(options, "choices")),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
  };
}

/** El valor que escribe cada opción: sin comparar es `null` (la variable sin nada elegido). */
export function comparisonValue(choice: Comparison): PageVariableValue {
  return choice === "none" ? null : { kind: choice };
}
