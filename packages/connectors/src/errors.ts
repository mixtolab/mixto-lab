/**
 * The seven error classes of a data source. Each connector translates its source's errors to one of
 * them and attaches the original message. The interface and the agent react to the class, never to
 * the text.
 *
 * - `configuration`: the connection data is wrong or points to something that does not exist (an
 *   unknown database, an address badly written or not permitted, an invalid option).
 * - `authentication`: the source rejected the credential.
 * - `permission`: the credential is good, but it cannot do this (read that table, write).
 * - `syntax`: the source rejected the query: it is badly written or names something that does not
 *   exist.
 * - `limit_exceeded`: a limit was passed: that of the query, a quota or a cap of the source.
 * - `timeout`: the source or the network did not answer in time.
 * - `unavailable`: the source could not be reached, or the source failed on its own.
 *
 * What a connector throws and is not a `SourceError` is treated as a connector failure: it comes
 * out as an internal error, without detail.
 *
 * An error carries two texts, and they are not seen by the same people:
 * - `message`: written by the connector, in English, and fixed. It brings no names or values of the
 *   source. It goes out through the API to anyone who receives the error, along with the class.
 * - `sourceMessage`: the message as the source gave it. It may name tables and columns, and even
 *   bring the value of a row ("not a number: ..."). That is why it does not go out on its own: it
 *   is not in the public shape of the error. The route that serves someone with permission to see
 *   it (whoever edits the query or administers the connection) adds it with `toSourceErrorData`,
 *   after asking with `can`. Whoever only looks at a page receives the class and the fixed message.
 *
 * Besides, it can carry `help`: what whoever administers the connection can do, for a problem the
 * connector recognizes (ADR 0234). The connector writes it, in each language, like the texts of its
 * manifest; `code` are commands to copy, without language. The screen shows it in place of the
 * general text of the class, to whoever can see the source message, and it travels along with it.
 *
 * Neither of the two may bring a secret. Here the passwords written inside an address are hidden;
 * whoever calls the connector also removes the connection secrets before the error goes anywhere.
 */
import { AppError, brandErrorClass, hasErrorBrand, isAppError, scrub } from "@mixto/core";
import type { LocalizedText } from "./text";

export const SOURCE_ERROR_CLASSES = [
  "configuration",
  "authentication",
  "permission",
  "syntax",
  "limit_exceeded",
  "timeout",
  "unavailable",
] as const;

export type SourceErrorClass = (typeof SOURCE_ERROR_CLASSES)[number];

export function isSourceErrorClass(value: unknown): value is SourceErrorClass {
  return typeof value === "string" && (SOURCE_ERROR_CLASSES as readonly string[]).includes(value);
}

/** Cap of the original message of the source. What is left over is cut. */
export const MAX_SOURCE_MESSAGE_LENGTH = 4000;

/** What whoever administers the connection can do about a problem the connector recognizes. */
export interface SourceErrorHelp {
  readonly text: LocalizedText;
  /** Commands to copy as they are. They carry no secrets and are not translated. */
  readonly code?: string;
}

export interface SourceErrorOptions {
  /** The message as the source gave it. Only whoever has permission sees it: it is not public. */
  sourceMessage?: string;
  help?: SourceErrorHelp;
  cause?: unknown;
}

/**
 * A whole source error, in the form of data: that way it travels in a diagnosis, is stored in the
 * history or is written in the log. It brings the original message, so it is only given to whoever
 * can see it.
 */
export interface SourceErrorData {
  readonly errorClass: SourceErrorClass;
  /** Fixed message of the connector, in English. It brings no names or values of the source. */
  readonly message: string;
  readonly sourceMessage?: string;
  readonly help?: SourceErrorHelp;
}

function clip(text: string): string {
  const clean = scrub(text);
  return clean.length > MAX_SOURCE_MESSAGE_LENGTH
    ? `${clean.slice(0, MAX_SOURCE_MESSAGE_LENGTH)}…`
    : clean;
}

/** The brand of a `SourceError`, the same in each copy of this module (see `AppError`). */
const SOURCE_ERROR_BRAND = Symbol.for("mixto.connectors.SourceError");

export class SourceError extends AppError {
  /** `instanceof SourceError` looks at the brand, so it holds between copies of the module. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    // biome-ignore-start lint/complexity/noThisInStatic: `this` is the class asked about, which may be a child.
    return this === SourceError
      ? hasErrorBrand(value, SOURCE_ERROR_BRAND)
      : Function.prototype[Symbol.hasInstance].call(this, value);
    // biome-ignore-end lint/complexity/noThisInStatic: end.
  }

  readonly errorClass: SourceErrorClass;
  /**
   * The source message. It goes here and not in `details`, which is what goes out through the API.
   */
  readonly sourceMessage: string | undefined;
  readonly help: SourceErrorHelp | undefined;

  constructor(errorClass: SourceErrorClass, message: string, options: SourceErrorOptions = {}) {
    const sourceMessage =
      options.sourceMessage === undefined || options.sourceMessage === ""
        ? undefined
        : clip(options.sourceMessage);
    super("source_error", clip(message), {
      details: { errorClass },
      ...(options.cause === undefined ? {} : { cause: options.cause }),
    });
    this.name = "SourceError";
    this.errorClass = errorClass;
    this.sourceMessage = sourceMessage;
    this.help = options.help;
  }
}

brandErrorClass(SourceError.prototype, SOURCE_ERROR_BRAND);

/** The class of a source error, or null if it is another error. */
export function sourceErrorClass(error: unknown): SourceErrorClass | null {
  if (!isAppError(error) || error.code !== "source_error") return null;
  const value = error.details.errorClass;
  return isSourceErrorClass(value) ? value : null;
}

export function isSourceError(error: unknown): error is AppError & { code: "source_error" } {
  return sourceErrorClass(error) !== null;
}

/**
 * The whole error as data, with the original message. Null if it is not from the source. It is for
 * a diagnosis, the history, the log, or the response to whoever has permission to see it.
 */
export function toSourceErrorData(error: unknown): SourceErrorData | null {
  const errorClass = sourceErrorClass(error);
  if (errorClass === null || !isAppError(error)) return null;
  const sourceMessage: unknown = "sourceMessage" in error ? error.sourceMessage : undefined;
  const help = "help" in error ? helpOf(error.help) : undefined;
  return {
    errorClass,
    message: error.message,
    ...(typeof sourceMessage === "string" ? { sourceMessage } : {}),
    ...(help === undefined ? {} : { help }),
  };
}

/** The help, if it has the shape the type promises: the error may come from another copy. */
function helpOf(value: unknown): SourceErrorHelp | undefined {
  if (value === null || typeof value !== "object" || !("text" in value)) return undefined;
  return value as SourceErrorHelp;
}

/** Builds the error again from its data, for example on reading a job that failed. */
export function sourceErrorFromData(data: SourceErrorData): SourceError {
  return new SourceError(data.errorClass, data.message, {
    ...(data.sourceMessage === undefined ? {} : { sourceMessage: data.sourceMessage }),
    ...(data.help === undefined ? {} : { help: data.help }),
  });
}
