/**
 * Las opciones de la fila, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  ABBREVIATE,
  type Abbreviate,
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  decimalsOf,
  FORMATS,
  type FormatChoice,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  option,
} from "@mixto/widgets-kit/choices";

/** Tope de indicadores de una fila: el `max` de la ranura `values`. */
export const MAX_INDICATORS = 6;
/** Largo máximo del nombre que la persona le pone a un indicador. */
export const MAX_LABEL_LENGTH = 60;

/** Lo que la persona ajusta de un indicador. Van en el orden de la ranura `values`. */
export interface IndicatorOptions {
  /** Su nombre. Vacío: el de su columna. */
  readonly label: string;
  readonly goodWhen: GoodWhen;
  readonly format: FormatChoice;
  /** `null`: los de la columna. */
  readonly decimals: number | null;
  /** El color del punto de su minitendencia, de la paleta del tema. */
  readonly accent: Accent;
}

export const DEFAULT_INDICATOR: IndicatorOptions = {
  label: "",
  goodWhen: "up",
  format: DEFAULT_FORM.format,
  decimals: DEFAULT_FORM.decimals,
  accent: "chart1",
};

export interface RowOptions {
  readonly indicators: readonly IndicatorOptions[];
  readonly abbreviate: Abbreviate;
  /** Mostrar la variación de cada indicador que tiene con qué compararse. */
  readonly showChange: boolean;
  /** Una línea entre un indicador y el siguiente. */
  readonly dividers: boolean;
  /** The first indicator leads the row, larger (version 4). */
  readonly highlightFirst: boolean;
  /** Dibujar cómo viene cada valor, si la página trae su forma `trend`. */
  readonly showTrend: boolean;
  /** Decir con qué fechas se compara, y juzgar el cambio con el período sin terminar. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** Escribir al lado del cambio el valor con que se compara. */
  readonly showComparedValue: boolean;
}

export const DEFAULT_OPTIONS: RowOptions = {
  indicators: [],
  abbreviate: DEFAULT_FORM.abbreviate,
  showChange: true,
  dividers: true,
  highlightFirst: true,
  showTrend: true,
  showPeriods: true,
  judgeOpenPeriod: false,
  showComparedValue: true,
};

function readIndicator(given: unknown): IndicatorOptions {
  const label = option(given, "label");
  return {
    label: typeof label === "string" ? label : DEFAULT_INDICATOR.label,
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_INDICATOR.goodWhen),
    format: choice(FORMATS, option(given, "format"), DEFAULT_INDICATOR.format),
    decimals: decimalsOf(option(given, "decimals")),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_INDICATOR.accent),
  };
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): RowOptions {
  const indicators = option(options, "indicators");
  return {
    indicators: Array.isArray(indicators)
      ? indicators.slice(0, MAX_INDICATORS).map(readIndicator)
      : DEFAULT_OPTIONS.indicators,
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    dividers: flag(option(options, "dividers"), DEFAULT_OPTIONS.dividers),
    highlightFirst: flag(option(options, "highlightFirst"), DEFAULT_OPTIONS.highlightFirst),
    showTrend: flag(option(options, "showTrend"), DEFAULT_OPTIONS.showTrend),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
    showComparedValue: flag(
      option(options, "showComparedValue"),
      DEFAULT_OPTIONS.showComparedValue,
    ),
  };
}
