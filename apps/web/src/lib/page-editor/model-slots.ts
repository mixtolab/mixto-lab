/** Which measures and cuts of a model a slot accepts, and how often a date enters it (ADR 0246). */
import type { EditorModelField, EditorModelLevel, EditorSlot } from "./model";

/** How many fields a new widget starts with in a slot: those it cannot be without, or its first one. */
export const startsWith = ({ min, proposed }: EditorSlot): number =>
  proposed === true ? Math.max(min, 1) : min;

/** The levels of a date that give a value of a type the slot accepts. */
export function levelsFor(
  slot: Pick<EditorSlot, "types">,
  field: EditorModelField,
): readonly EditorModelLevel[] {
  return field.levels.filter((level) => slot.types.includes(level.type));
}

/** The date as is, without a level, serves in the slot. */
export const rawFits = (slot: Pick<EditorSlot, "types">, field: EditorModelField): boolean =>
  !field.levelRequired && slot.types.includes(field.type);

/** Whether a slot accepts a metric or a cutoff. */
export const fitsModelSlot = (
  slot: Pick<EditorSlot, "roles" | "types" | "compares">,
  field: EditorModelField,
): boolean =>
  field.hidden !== true &&
  (field.compares !== true || slot.compares === true) &&
  slot.roles.includes(field.role) &&
  (rawFits(slot, field) || levelsFor(slot, field).length > 0);

/** The level a date enters with: whatever is needed, by month if possible. */
export function levelOf(
  slot: Pick<EditorSlot, "types">,
  field: EditorModelField,
  chosen: string | undefined,
): string {
  const levels = levelsFor(slot, field);
  if (chosen !== undefined && levels.some((level) => level.name === chosen)) return chosen;
  if (rawFits(slot, field)) return "";
  return (levels.find((level) => level.name === "month") ?? levels[0])?.name ?? "";
}
