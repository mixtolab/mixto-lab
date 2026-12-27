import type { FieldErrors } from "@/lib/workspace-settings";

/** Estado del formulario de elegir otra contraseña. La contraseña nunca vuelve a la pantalla. */
export interface ResetState {
  errors: FieldErrors;
}
