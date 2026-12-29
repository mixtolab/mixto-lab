/**
 * Las opciones de la lista de ranking, leídas en el navegador sin Zod. Las listas son las mismas
 * que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";

/** Cuántos renglones muestra la lista: lo que cabe leer de una mirada, y su tope. */
export const MIN_LIMIT = 3;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;

export interface RankingOptions extends ValueForm {
  /** Cuántos renglones se muestran, desde el primero que llega. */
  readonly limit: number;
  /** El lugar de cada renglón (1, 2, 3…). */
  readonly showPosition: boolean;
  /** La barra de cada valor contra el mayor de la lista. */
  readonly showBar: boolean;
  /** La variación de cada valor, si la ranura `against` trae con qué compararlo. */
  readonly showChange: boolean;
  /** Each entry's share of the total, and the total below, when the value can be added up. */
  readonly showShare: boolean;
  readonly showTotal: boolean;
  readonly goodWhen: GoodWhen;
  readonly accent: Accent;
}

export const DEFAULT_OPTIONS: RankingOptions = {
  ...formOf(undefined),
  limit: DEFAULT_LIMIT,
  showPosition: true,
  showBar: true,
  showChange: true,
  showShare: true,
  showTotal: true,
  goodWhen: "up",
  accent: "chart1",
};

function limitOf(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_LIMIT &&
    value <= MAX_LIMIT
    ? value
    : DEFAULT_OPTIONS.limit;
}

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): RankingOptions {
  return {
    ...formOf(options),
    limit: limitOf(option(options, "limit")),
    showPosition: flag(option(options, "showPosition"), DEFAULT_OPTIONS.showPosition),
    showBar: flag(option(options, "showBar"), DEFAULT_OPTIONS.showBar),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showShare: flag(option(options, "showShare"), DEFAULT_OPTIONS.showShare),
    showTotal: flag(option(options, "showTotal"), DEFAULT_OPTIONS.showTotal),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
  };
}
