/**
 * The highlighted number options, read in the browser without Zod. The lists are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { choice, DEFAULT_FORM, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";

/**
 * Where the block goes: stuck to the start (on the left in es and en) or at the center of the cell.
 */
export const ALIGNS = ["start", "center"] as const;
export type Align = (typeof ALIGNS)[number];

/**
 * The maximum length of the text: a short paragraph, what is read at a glance next to the figure.
 */
export const MAX_TEXT_LENGTH = 280;

export interface HighlightOptions extends ValueForm {
  /** What explains the figure, written by whoever builds the page. Empty: only the figure. */
  readonly text: string;
  readonly align: Align;
}

export const DEFAULT_OPTIONS: HighlightOptions = { ...DEFAULT_FORM, text: "", align: "start" };

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): HighlightOptions {
  const text = option(options, "text");
  return {
    ...formOf(options),
    text: typeof text === "string" && text.length <= MAX_TEXT_LENGTH ? text : DEFAULT_OPTIONS.text,
    align: choice(ALIGNS, option(options, "align"), DEFAULT_OPTIONS.align),
  };
}
