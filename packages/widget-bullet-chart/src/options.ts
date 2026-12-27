/**
 * Las opciones del indicador con viñeta, leídas en el navegador sin Zod. Las listas son las mismas
 * que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { MAX_RANGES } from "./scale";

export interface BulletOptions extends ValueForm {
  /** La meta escrita a mano, para cuando la ranura `goal` no trae valor. */
  readonly goal: number | null;
  /** Los límites de los rangos escritos a mano, para cuando la ranura `ranges` no trae ninguno. */
  readonly ranges: readonly number[];
  /** Qué dirección es buena: ordena el tono de los rangos y dice cuándo la meta se cumple. */
  readonly goodWhen: GoodWhen;
  /** El color de la barra del valor, de la paleta del tema. */
  readonly accent: Accent;
  /** Pintar la barra con el color de «bien» del tema cuando la meta se cumple. */
  readonly highlightReached: boolean;
  /** Mostrar debajo del dibujo cuánto lleva de la meta. */
  readonly showGoal: boolean;
  /** Mostrar debajo del dibujo dónde empieza y dónde termina la escala. */
  readonly showScale: boolean;
}

export const DEFAULT_OPTIONS: BulletOptions = {
  ...DEFAULT_FORM,
  goal: null,
  ranges: [],
  goodWhen: "up",
  accent: "chart1",
  highlightReached: true,
  showGoal: true,
  showScale: true,
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Una lista de hasta `MAX_RANGES` números, o la de fábrica si trae otra cosa. */
function rangesOf(value: unknown): readonly number[] {
  return Array.isArray(value) && value.length <= MAX_RANGES && value.every(finite)
    ? value
    : DEFAULT_OPTIONS.ranges;
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): BulletOptions {
  const goal = option(options, "goal");
  return {
    ...formOf(options),
    goal: finite(goal) ? goal : DEFAULT_OPTIONS.goal,
    ranges: rangesOf(option(options, "ranges")),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
    highlightReached: flag(option(options, "highlightReached"), DEFAULT_OPTIONS.highlightReached),
    showGoal: flag(option(options, "showGoal"), DEFAULT_OPTIONS.showGoal),
    showScale: flag(option(options, "showScale"), DEFAULT_OPTIONS.showScale),
  };
}
