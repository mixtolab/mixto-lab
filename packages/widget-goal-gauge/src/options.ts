/**
 * Las opciones del medidor, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";

export interface GaugeOptions extends ValueForm {
  /** La meta escrita a mano, para cuando la ranura `goal` no trae valor. */
  readonly goal: number | null;
  /** Mostrar debajo del arco el valor y su meta. */
  readonly showValue: boolean;
  /** El color del arco, de la paleta del tema. */
  readonly accent: Accent;
  /** Pintar el arco con el color de «bien» del tema cuando la meta se cumple. */
  readonly highlightReached: boolean;
}

export const DEFAULT_OPTIONS: GaugeOptions = {
  ...DEFAULT_FORM,
  goal: null,
  showValue: true,
  accent: "chart1",
  highlightReached: true,
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): GaugeOptions {
  const goal = option(options, "goal");
  return {
    ...formOf(options),
    goal: typeof goal === "number" && Number.isFinite(goal) ? goal : DEFAULT_OPTIONS.goal,
    showValue: flag(option(options, "showValue"), DEFAULT_OPTIONS.showValue),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
    highlightReached: flag(option(options, "highlightReached"), DEFAULT_OPTIONS.highlightReached),
  };
}
