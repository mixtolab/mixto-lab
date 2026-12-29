/**
 * The options of the segmented control, read in the browser without Zod. `options.test.ts` checks
 * that they give the same as the schema of `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** The variable types it writes: always a single option. */
export const WRITES = ["choice", "text", "number", "field", "boolean"] as const;

/**
 * How many options it draws in its row. A segmented control is for a few: with more, the picker
 * with search; those past it are not drawn and the control says so.
 */
export const SEGMENTS_MAX = 12;

export interface SegmentedOptions {
  readonly showLabel: boolean;
  /** Offer «Todas» (nothing chosen) first. A field variable does not admit it. */
  readonly allowAll: boolean;
}

export const DEFAULT_OPTIONS: SegmentedOptions = { showLabel: true, allowAll: true };

export function readOptions(options: unknown): SegmentedOptions {
  return {
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    allowAll: flag(option(options, "allowAll"), DEFAULT_OPTIONS.allowAll),
  };
}
