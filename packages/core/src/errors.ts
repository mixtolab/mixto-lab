/**
 * Typed errors. Every error that crosses a boundary (API, task, connector) is an AppError with a
 * stable code. The message is for whoever operates the installation; the interface translates the
 * code.
 */
export const ERROR_CODES = {
  config_invalid: 500,
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  // The request was fine and the data source failed. The detail says what class of failure it was
  // (`@mixto/connectors`, `SourceError`).
  source_error: 424,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export type ErrorDetails = Readonly<Record<string, unknown>>;

/**
 * The mark of an `AppError`. `Symbol.for` hands the same one to every copy of this module.
 *
 * It is needed because the app runs this module more than once in the same process: the screens and
 * the API routes are built separately and each brings its own copy, but they share objects that
 * live in the process (the connector registry, the network gateway). An error thrown by an object
 * created in one copy reaches code in the other, where `instanceof` against its own class would say
 * it is not an `AppError`, and a 404 would come out as a 500. That is why an error is recognized by
 * its mark and not by the identity of the class.
 */
const APP_ERROR_BRAND = Symbol.for("mixto.core.AppError");

/** True if the value carries the mark, whether this copy of the module or another put it there. */
export function hasErrorBrand(value: unknown, brand: symbol): boolean {
  return typeof value === "object" && value !== null && Reflect.get(value, brand) === true;
}

/**
 * Puts the mark on the prototype of an error class, so that its instances inherit it without it
 * appearing among their properties.
 */
export function brandErrorClass(prototype: object, brand: symbol): void {
  Object.defineProperty(prototype, brand, { value: true });
}

export class AppError extends Error {
  /**
   * `instanceof AppError` looks at the mark, so it works across copies of the module. A child class
   * that does not declare its own is recognized as usual, by its prototype.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    // biome-ignore-start lint/complexity/noThisInStatic: `this` is the class being asked about, which may be a child.
    return this === AppError
      ? hasErrorBrand(value, APP_ERROR_BRAND)
      : Function.prototype[Symbol.hasInstance].call(this, value);
    // biome-ignore-end lint/complexity/noThisInStatic: end.
  }

  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ErrorDetails;

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: ErrorDetails; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_CODES[code];
    this.details = options.details ?? {};
  }
}

brandErrorClass(AppError.prototype, APP_ERROR_BRAND);

export function isAppError(value: unknown): value is AppError {
  return hasErrorBrand(value, APP_ERROR_BRAND);
}

/** Public form of an error: it never includes the cause or the stack trace. */
export interface PublicError {
  code: ErrorCode;
  message: string;
  details?: ErrorDetails;
}

export function toPublicError(error: unknown): PublicError {
  if (isAppError(error) && error.status < 500) {
    return Object.keys(error.details).length > 0
      ? { code: error.code, message: error.message, details: error.details }
      : { code: error.code, message: error.message };
  }
  return { code: "internal", message: "Internal error" };
}
