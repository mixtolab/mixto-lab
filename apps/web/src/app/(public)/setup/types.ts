import type { FieldErrors } from "@/lib/workspace-settings";

/**
 * State of the first-run form between submissions: errors per field (language keys) and what was
 * typed, so as not to lose it. Passwords never go back to the screen.
 */
export interface SetupState {
  errors: FieldErrors;
  values: Record<string, string> | null;
}
