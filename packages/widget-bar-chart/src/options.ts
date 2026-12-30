/**
 * The bar options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, type Marks, readMarks, readNames } from "@mixto/widgets-kit/series";

export { MAX_SERIES };

export interface BarOptions {
  /** The series one on top of another, instead of side by side. */
  readonly stacked: boolean;
  /** The bars sideways: the categories from top to bottom (a ranking). */
  readonly horizontal: boolean;
  /** The name of each series, in the order of `values`. Empty: that of its column. */
  readonly names: readonly string[];
  readonly showLegend: boolean;
  /** Since version 2: what is over zero and what is under it, with the colors of up and down. */
  readonly bySign: boolean;
  readonly showValueAxis: boolean;
  /** A few words at the end of the title line: what the bars measure. */
  readonly note: string;
  readonly form: ValueForm;
  readonly marks: Marks;
}

export const MAX_NOTE = 60;
const noteOf = (given: unknown): string =>
  typeof given === "string" ? given.slice(0, MAX_NOTE) : "";

export function readOptions(options: unknown): BarOptions {
  return {
    stacked: flag(option(options, "stacked"), false),
    horizontal: flag(option(options, "horizontal"), false),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    bySign: flag(option(options, "bySign"), false),
    showValueAxis: flag(option(options, "showValueAxis"), true),
    note: noteOf(option(options, "note")),
    form: formOf(options),
    marks: readMarks(options),
  };
}
