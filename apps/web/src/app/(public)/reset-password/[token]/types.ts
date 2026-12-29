import type { FieldErrors } from "@/lib/workspace-settings";

/** State of the form for choosing another password. The password never goes back to the screen. */
export interface ResetState {
  errors: FieldErrors;
}
