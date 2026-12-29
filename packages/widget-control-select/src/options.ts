/**
 * The picker options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";

/** The variable types it writes: a single option, or several with `list`. */
export const WRITES = ["choice", "text", "number", "list", "field"] as const;

/** When the search is shown. `auto`: from `SEARCH_FROM` options. */
export const SEARCH = ["auto", "always", "never"] as const;
export type Search = (typeof SEARCH)[number];

/** From how many options the search appears with `auto`: with fewer, all are seen at a glance. */
export const SEARCH_FROM = 8;

/** The longest the text of «nothing chosen» can be. */
export const MAX_ALL_LABEL = 60;

export interface SelectOptions {
  readonly search: Search;
  /** Show the variable's label above (if not, it is left for the screen reader). */
  readonly showLabel: boolean;
  /** In a single picker, offer «Todas» (nothing chosen: the filter is not applied). */
  readonly allowAll: boolean;
  /**
   * How «nothing chosen» is said, with the words and gender of what it filters («Todos» the
   * channels). Empty: the app's text.
   */
  readonly allLabel: string;
}

export const DEFAULT_OPTIONS: SelectOptions = {
  search: "auto",
  showLabel: true,
  allowAll: true,
  allLabel: "",
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): SelectOptions {
  const allLabel = option(options, "allLabel");
  return {
    search: choice(SEARCH, option(options, "search"), DEFAULT_OPTIONS.search),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    allowAll: flag(option(options, "allowAll"), DEFAULT_OPTIONS.allowAll),
    allLabel:
      typeof allLabel === "string" && allLabel.length <= MAX_ALL_LABEL
        ? allLabel
        : DEFAULT_OPTIONS.allLabel,
  };
}
