/**
 * The options of the granularity picker, read in the browser without Zod. The lists are the same
 * ones the schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** The granularities of a page variable, in order: the same as those of `@mixto/core`. */
export const GRAINS = ["hour", "day", "week", "month", "quarter", "year"] as const;
export type Grain = (typeof GRAINS)[number];

/** The ones it offers from factory: those of the F2 catalog (hour, day, week and month). */
export const DEFAULT_GRAINS: readonly Grain[] = ["hour", "day", "week", "month"];

export interface GranularityOptions {
  /** Which ones it offers. They are shown in the order of `GRAINS`, each once. */
  readonly grains: readonly Grain[];
  readonly showLabel: boolean;
}

export const DEFAULT_OPTIONS: GranularityOptions = { grains: DEFAULT_GRAINS, showLabel: true };

/** A list of granularities: if it brings one that is not from the list, the whole factory one. */
function grainsOf(value: unknown): readonly Grain[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.grains;
  const grains = value.filter((item): item is Grain => GRAINS.some((grain) => grain === item));
  return grains.length === value.length ? grains : DEFAULT_OPTIONS.grains;
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): GranularityOptions {
  return {
    grains: grainsOf(option(options, "grains")),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
  };
}

/** The ones shown: in the usual order and without repeats. */
export const shownGrains = (grains: readonly Grain[]): readonly Grain[] =>
  GRAINS.filter((grain) => grains.includes(grain));
