import type { FieldErrors } from "@/lib/workspace-settings";

/** First the account of whoever opens the installation, then their space. */
export type SetupStep = "account" | "space";

/**
 * State of the first-run form between submissions: which step follows, errors per field (language
 * keys) and what was typed, so as not to lose it. Passwords never go back to the screen.
 */
export interface SetupState {
  step: SetupStep;
  errors: FieldErrors;
  values: Record<string, string> | null;
}
