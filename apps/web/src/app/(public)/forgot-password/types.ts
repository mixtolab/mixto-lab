/** Estado del formulario de pedir el enlace. El correo escrito nunca vuelve a la pantalla. */
export type ForgotState =
  | { status: "idle" }
  | { status: "invalid" }
  | { status: "blocked"; minutes: number }
  /** La instalación no envía correos: el enlace lo genera un administrador. */
  | { status: "unavailable" }
  | { status: "sent" };
