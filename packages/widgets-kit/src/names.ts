/**
 * How a name of the data looks (ADR 0311): the drawing and the color whoever builds the page gave
 * it, so that a store or a category is recognized before it is read, and is the same in every
 * widget. Read in the browser without Zod; its schema is in `names-schema.ts`.
 *
 * Nothing comes from what the name says: one that is not in the list keeps its initials and the
 * color its text always gets.
 */
import { ACCENTS, type Accent, choice, option } from "./choices";

/** The drawings a name may take: those of `Glyph`, in the interface library. */
export const GLYPHS = [
  "store",
  "building",
  "house",
  "factory",
  "truck",
  "globe",
  "pin",
  "waves",
  "mountain",
  "sun",
  "snow",
  "leaf",
  "sprout",
  "hammer",
  "pot",
  "lamp",
  "shirt",
  "package",
  "cart",
  "tag",
  "phone",
  "headset",
  "users",
  "briefcase",
  "heart",
  "money",
  "wallet",
  "receipt",
  "percent",
  "target",
  "calendar",
  "chart",
] as const;
export type GlyphChoice = (typeof GLYPHS)[number];

/** Cap of names with a look of their own, and the length of each one. */
export const MAX_NAMES = 50;
export const MAX_NAME_LENGTH = 200;

export interface NameLook {
  /** The value as it comes in the data. */
  readonly value: string;
  /** `null`: its initials. */
  readonly icon: GlyphChoice | null;
  readonly accent: Accent;
}

export const glyphOf = (value: unknown): GlyphChoice | null =>
  GLYPHS.find((name) => name === value) ?? null;

export function readLooks(given: unknown): readonly NameLook[] {
  if (!Array.isArray(given)) return [];
  return given.slice(0, MAX_NAMES).flatMap((one) => {
    const value = option(one, "value");
    if (typeof value !== "string" || value === "" || value.length > MAX_NAME_LENGTH) return [];
    return [
      {
        value,
        icon: glyphOf(option(one, "icon")),
        accent: choice(ACCENTS, option(one, "accent"), "chart1"),
      },
    ];
  });
}

/** The look of a value, or `null` if whoever built the page gave it none. */
export function lookOf(names: readonly NameLook[], value: unknown): NameLook | null {
  if (value === null || value === undefined) return null;
  const key = String(value);
  return names.find((name) => name.value === key) ?? null;
}
