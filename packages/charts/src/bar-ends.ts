/** The rounded tip of a bar, by the side it grows to (ADR 0198): four corners, from top left. */
import { chartScale } from "@mixto/core";

const R = chartScale.barRadius;
export const UP = [R, R, 0, 0];
export const DOWN = [0, 0, R, R];
export const SIDEWAYS = [0, R, R, 0];
export const BACKWARDS = [R, 0, 0, R];

/** What a bar measures. On a time axis the value goes in a pair with its instant. */
export function barAmount(item: unknown, lying: boolean): number | null {
  const given = item !== null && typeof item === "object" && "value" in item ? item.value : item;
  const value: unknown = Array.isArray(given) ? given[lying ? 0 : 1] : given;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
