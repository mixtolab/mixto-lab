/**
 * The combo options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, type Marks, readMarks, readNames } from "@mixto/widgets-kit/series";

export { MAX_SERIES };

export interface ComboOptions {
  /** The bars one on top of another, instead of side by side. */
  readonly stacked: boolean;
  /** The name of each bar and line series, in the order of its slot. */
  readonly barNames: readonly string[];
  readonly lineNames: readonly string[];
  readonly showLegend: boolean;
  /** The lines curve between their points. */
  readonly smooth: boolean;
  /** The shape of the left axis (the bars) and that of the right one (the lines). */
  readonly leftForm: ValueForm;
  readonly rightForm: ValueForm;
  readonly marks: Marks;
}

/** The shape of an axis, by its prefix: `leftFormat`, `leftDecimals`, `leftAbbreviate`. */
const formAt = (options: unknown, side: "left" | "right"): ValueForm =>
  formOf({
    format: option(options, `${side}Format`),
    decimals: option(options, `${side}Decimals`),
    abbreviate: option(options, `${side}Abbreviate`),
  });

export function readOptions(options: unknown): ComboOptions {
  return {
    stacked: flag(option(options, "stacked"), false),
    barNames: readNames(options, "barNames"),
    lineNames: readNames(options, "lineNames"),
    showLegend: flag(option(options, "showLegend"), true),
    smooth: flag(option(options, "smooth"), true),
    leftForm: formAt(options, "left"),
    rightForm: formAt(options, "right"),
    marks: readMarks(options),
  };
}
