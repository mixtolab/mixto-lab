import type { FieldErrors } from "@/lib/workspace-settings";

/** State of the form of the name. */
export interface NameState {
  errors: FieldErrors;
  /** It changed: how it was left. */
  saved?: string;
}

/** State of the change-password form. No password goes back to the screen. */
export interface PasswordState {
  errors: FieldErrors;
  /** Blocked for failed attempts: how many minutes are left. */
  blockedMinutes?: number;
  /** The password changed: how many other sessions were closed. */
  sessionsClosed?: number;
  /** The account had none and now it does. */
  created?: true;
}

/** State of removing a provider from what one signs in with. */
export interface DisconnectState {
  error?: "only_way_in" | "unexpected";
  /** It was removed: how many other sessions were closed. */
  sessionsClosed?: number;
}

/**
 * State of identifying again with the password to see and close sessions (ADR 0117). No password
 * goes back to the screen.
 */
export interface IdentifyState {
  errors: FieldErrors;
  /** Blocked for failed attempts on this session: how many minutes are left. */
  blockedMinutes?: number;
}

/** State of closing a session or the others. */
export interface SessionsState {
  errors: FieldErrors;
  /** How many were closed. */
  closed?: number;
}
