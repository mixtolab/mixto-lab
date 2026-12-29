import type { FieldErrors } from "@/lib/workspace-settings";

/** State of the form for accepting an invitation. The password never goes back to the screen. */
export interface AcceptState {
  errors: FieldErrors;
  name?: string;
}
