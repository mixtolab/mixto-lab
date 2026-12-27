import type { FieldErrors } from "@/lib/workspace-settings";

/**
 * Estado del formulario de primer arranque entre envíos: errores por campo (claves de idioma)
 * y lo escrito, para no perderlo. Las contraseñas nunca vuelven a la pantalla.
 */
export interface SetupState {
  errors: FieldErrors;
  values: Record<string, string> | null;
}
