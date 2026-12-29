/**
 * What whoever builds the page chooses about the comparison (ADR 0264): what the definition of each
 * widget that compares adds to its options. It carries Zod, so only the definition (`index.ts`)
 * imports it, never the component: there it is read with `flag`.
 */
import type { LocalizedText } from "@mixto/widgets";
import { z } from "zod";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** Say which dates it compares with: in every widget that compares. */
export const PERIOD_OPTIONS = { showPeriods: z.boolean().default(true) };

/** And, in those that say how much it changed, judge it also with the unfinished period. */
export const CHANGE_OPTIONS = { ...PERIOD_OPTIONS, judgeOpenPeriod: z.boolean().default(false) };

/** And, in those that write «vs so much» beside, say that value. */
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
