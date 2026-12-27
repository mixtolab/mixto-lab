import type { FieldErrors } from "@/lib/workspace-settings";

/** Estado del formulario de aceptar una invitación. La contraseña nunca vuelve a la pantalla. */
export interface AcceptState {
  errors: FieldErrors;
  name?: string;
}
