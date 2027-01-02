/**
 * The donut options, read in the browser without Zod: those of its parts and those of its hoop. The
 * lists are the same ones the schema of `index.ts` uses; `options.test.ts` checks that both give the
 * same.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import { PARTS_DEFAULTS, type PartsOptions, readPartsOptions } from "./parts/options";

/** What version 1 had (ADR 0193). */
export const SHAPES_BEFORE = ["donut", "pie"] as const;
export const LEGEND_VALUES = ["both", "value", "share", "none"] as const;
export const SLICES_BEFORE = 6;
export const TOTAL_LABEL_MAX = 40;

/** A hoop, half of it, or a whole circle. `auto`: half of a hoop when the cell is low. */
export const SHAPES = ["auto", "donut", "half", "pie"] as const;
export type Shape = (typeof SHAPES)[number];

export const THICKNESS = ["thin", "medium", "thick"] as const;
export type Thickness = (typeof THICKNESS)[number];

export const SIZES = ["auto", "small", "large"] as const;
export type Size = (typeof SIZES)[number];

/**
 * What the strength of the color says: what was there, what came and what went away; the ones that
 * make half of it; or nothing, only the parts.
 */
export const SAYS = ["change", "half", "none"] as const;
export type Says = (typeof SAYS)[number];

/** How strong the colors are when they say nothing. */
export const STRENGTHS = ["soft", "full"] as const;
export type Strength = (typeof STRENGTHS)[number];

export interface DonutOptions extends PartsOptions {
  readonly shape: Shape;
  readonly thickness: Thickness;
  readonly size: Size;
  readonly says: Says;
  readonly strength: Strength;
  /** The share of each part, written in the hoop. */
  readonly showShares: boolean;
}

export const DEFAULT_OPTIONS: DonutOptions = {
  ...PARTS_DEFAULTS,
  shape: "auto",
  thickness: "medium",
  size: "auto",
  says: "change",
  strength: "soft",
  showShares: false,
};

/** The options the viewer delivers already validated, with their own value if one is missing. */
export function readOptions(options: unknown): DonutOptions {
  const of = DEFAULT_OPTIONS;
  return {
    ...readPartsOptions(options),
    shape: choice(SHAPES, option(options, "shape"), of.shape),
    thickness: choice(THICKNESS, option(options, "thickness"), of.thickness),
    size: choice(SIZES, option(options, "size"), of.size),
    says: choice(SAYS, option(options, "says"), of.says),
    strength: choice(STRENGTHS, option(options, "strength"), of.strength),
    showShares: flag(option(options, "showShares"), of.showShares),
  };
}
