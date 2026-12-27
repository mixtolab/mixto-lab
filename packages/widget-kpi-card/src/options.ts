/**
 * Las opciones de la tarjeta, leídas en el navegador sin Zod. Las listas son las mismas que usa
 * el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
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

export interface CardOptions extends ValueForm {
  /** Qué dirección de la variación es buena: define su color. */
  readonly goodWhen: GoodWhen;
  /** Mostrar la variación, la meta y el minigráfico cuando sus datos están. */
  readonly showChange: boolean;
  readonly showGoal: boolean;
  readonly showTrend: boolean;
  /** Decir con qué fechas se compara, y juzgar el cambio con el período sin terminar. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** Escribir al lado del cambio el valor con que se compara. */
  readonly showComparedValue: boolean;
  /** El color del punto del minigráfico, de la paleta del tema. */
  readonly accent: Accent;
}

export const DEFAULT_OPTIONS: CardOptions = {
  ...DEFAULT_FORM,
  goodWhen: "up",
  showChange: true,
  showGoal: true,
  showTrend: true,
  showPeriods: true,
  judgeOpenPeriod: false,
  showComparedValue: true,
  accent: "chart1",
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): CardOptions {
  return {
    ...formOf(options),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showGoal: flag(option(options, "showGoal"), DEFAULT_OPTIONS.showGoal),
    showTrend: flag(option(options, "showTrend"), DEFAULT_OPTIONS.showTrend),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
    showComparedValue: flag(
      option(options, "showComparedValue"),
      DEFAULT_OPTIONS.showComparedValue,
    ),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
  };
}
