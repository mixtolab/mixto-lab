/** The options of the findings, read in the browser without Zod. `options.test.ts` checks both agree. */
import { ABBREVIATE, type Abbreviate, choice, option } from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";

/** One line for each thing worth telling, or a single sentence about all of them. */
export const LOOKS = ["list", "sentence"] as const;
export type FindingsLook = (typeof LOOKS)[number];

export const MAX_LIMIT = 10;

export interface FindingsOptions {
  readonly look: FindingsLook;
  /** How many lines the list has at most. */
  readonly limit: number;
  /** How each name looks. */
  readonly names: readonly NameLook[];
  readonly abbreviate: Abbreviate;
}

export const DEFAULT_OPTIONS: FindingsOptions = {
  look: "list",
  limit: 3,
  names: [],
  abbreviate: "never",
};

export function readOptions(options: unknown): FindingsOptions {
  const limit = option(options, "limit");
  return {
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    limit:
      typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT
        ? limit
        : DEFAULT_OPTIONS.limit,
    names: readLooks(option(options, "names")),
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
  };
}
