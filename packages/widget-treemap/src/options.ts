/**
 * The treemap options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that they give the same.
 */
import { choice, DEFAULT_FORM, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** What each rectangle says below its name. */
export const LABELS = ["value", "share", "name"] as const;
export type Labels = (typeof LABELS)[number];

/** How many rectangles are drawn at most; what goes past is gathered into «Otros». */
export const MIN_ITEMS = 2;
export const MAX_ITEMS = 200;

export interface TreemapOptions extends ValueForm {
  readonly labels: Labels;
  readonly maxItems: number;
}

export const DEFAULT_OPTIONS: TreemapOptions = { ...DEFAULT_FORM, labels: "value", maxItems: 30 };

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): TreemapOptions {
  return {
    ...formOf(options),
    labels: choice(LABELS, option(options, "labels"), DEFAULT_OPTIONS.labels),
    maxItems: intOf(option(options, "maxItems"), MIN_ITEMS, MAX_ITEMS, DEFAULT_OPTIONS.maxItems),
  };
}
