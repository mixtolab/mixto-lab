/**
 * The options of the active filter tags, read in the browser without Zod. `options.test.ts` checks
 * that they give the same as the schema of `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** The event it emits: it returns variables to the page value (`clear_variables`). */
export const CLEAR_EVENT = "clear";

export interface ActiveFiltersOptions {
  /** Offer «Restablecer», which returns all at once. */
  readonly showReset: boolean;
  /** Without active filters, say so; if not, the control is left blank. */
  readonly showEmpty: boolean;
}

export const DEFAULT_OPTIONS: ActiveFiltersOptions = { showReset: true, showEmpty: true };

export function readOptions(options: unknown): ActiveFiltersOptions {
  return {
    showReset: flag(option(options, "showReset"), DEFAULT_OPTIONS.showReset),
    showEmpty: flag(option(options, "showEmpty"), DEFAULT_OPTIONS.showEmpty),
  };
}
