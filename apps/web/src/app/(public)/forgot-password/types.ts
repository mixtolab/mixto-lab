/** State of the form for asking for the link. The typed email never goes back to the screen. */
export type ForgotState =
  | { status: "idle" }
  | { status: "invalid" }
  | { status: "blocked"; minutes: number }
  /** The installation sends no mail: an administrator generates the link. */
  | { status: "unavailable" }
  | { status: "sent" };
