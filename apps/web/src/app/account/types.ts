import type { FieldErrors } from "@/lib/workspace-settings";

/** Estado del formulario de cambiar la contraseña. Ninguna contraseña vuelve a la pantalla. */
export interface PasswordState {
  errors: FieldErrors;
  /** Bloqueado por intentos fallidos: cuántos minutos faltan. */
  blockedMinutes?: number;
  /** La contraseña cambió: cuántas otras sesiones se cerraron. */
  sessionsClosed?: number;
}

/**
 * Estado de volver a identificarse con la contraseña para ver y cerrar sesiones (ADR 0117).
 * Ninguna contraseña vuelve a la pantalla.
 */
export interface IdentifyState {
  errors: FieldErrors;
  /** Bloqueado por intentos fallidos en esta sesión: cuántos minutos faltan. */
  blockedMinutes?: number;
}

/** Estado de cerrar una sesión o las demás. */
export interface SessionsState {
  errors: FieldErrors;
  /** Cuántas se cerraron. */
  closed?: number;
}
