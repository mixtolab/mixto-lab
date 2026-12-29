/**
 * Joins classes, without the empty ones. It does not resolve conflicts: each component builds its
 * own whole.
 */
export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
