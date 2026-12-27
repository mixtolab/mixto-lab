/**
 * Lo que quien arma la página elige de la comparación (ADR 0264): lo que la definición de cada
 * widget que compara suma a sus opciones. Lleva Zod, así que solo lo importa la definición
 * (`index.ts`), nunca el componente: allí se lee con `flag`.
 */
import type { LocalizedText } from "@mixto/widgets";
import { z } from "zod";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** Decir contra qué fechas se compara: en todo widget que compara. */
export const PERIOD_OPTIONS = { showPeriods: z.boolean().default(true) };

/** Y, en los que dicen cuánto cambió, juzgarlo también con el período sin terminar. */
export const CHANGE_OPTIONS = { ...PERIOD_OPTIONS, judgeOpenPeriod: z.boolean().default(false) };

/** Y, en los que escriben «vs tanto» al lado, decir ese valor. */
export const VALUE_OPTIONS = { showComparedValue: z.boolean().default(true) };

export const VALUE_OPTION_LABELS = {
  showComparedValue: t("Decir el valor con que se compara", "Show the compared value"),
};

export const PERIOD_OPTION_LABELS = {
  showPeriods: t("Decir con qué fechas se compara", "Show the compared dates"),
};

export const CHANGE_OPTION_LABELS = {
  ...PERIOD_OPTION_LABELS,
  judgeOpenPeriod: t(
    "Marcar mejor o peor con el período en curso",
    "Mark better or worse while the period is open",
  ),
};
