/**
 * Errores tipados. Todo error que cruza un límite (API, tarea, conector) es un AppError con un
 * código estable. El mensaje es para quien opera la instalación; la interfaz traduce el código.
 */
export const ERROR_CODES = {
  config_invalid: 500,
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  // La petición estaba bien y falló la fuente de datos. El detalle dice de qué clase fue la
  // falla (`@mixto/connectors`, `SourceError`).
  source_error: 424,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export type ErrorDetails = Readonly<Record<string, unknown>>;

/**
 * La marca de un `AppError`. `Symbol.for` entrega la misma a cada copia de este módulo.
 *
 * Hace falta porque la app corre este módulo más de una vez en el mismo proceso: las pantallas y
 * las rutas de la API se arman por separado y cada una trae su copia, pero comparten objetos que
 * viven en el proceso (el registro de conectores, la puerta a la red). Un error lanzado por un
 * objeto creado en una copia llega a código de la otra, donde `instanceof` contra su propia
 * clase diría que no es un `AppError`, y un 404 saldría como 500. Por eso un error se reconoce
 * por su marca y no por la identidad de la clase.
 */
const APP_ERROR_BRAND = Symbol.for("mixto.core.AppError");

/** Cierto si el valor lleva la marca, la haya puesto esta copia del módulo u otra. */
export function hasErrorBrand(value: unknown, brand: symbol): boolean {
  return typeof value === "object" && value !== null && Reflect.get(value, brand) === true;
}

/**
 * Pone la marca en el prototipo de una clase de error, para que la hereden sus instancias sin
 * que aparezca entre sus propiedades.
 */
export function brandErrorClass(prototype: object, brand: symbol): void {
  Object.defineProperty(prototype, brand, { value: true });
}

export class AppError extends Error {
  /**
   * `instanceof AppError` mira la marca, así vale entre copias del módulo. Una clase hija que
   * no declare la suya se reconoce como siempre, por su prototipo.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    // biome-ignore-start lint/complexity/noThisInStatic: `this` es la clase por la que se pregunta, que puede ser una hija.
    return this === AppError
      ? hasErrorBrand(value, APP_ERROR_BRAND)
      : Function.prototype[Symbol.hasInstance].call(this, value);
    // biome-ignore-end lint/complexity/noThisInStatic: fin.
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

/** Forma pública de un error: nunca incluye la causa ni la traza. */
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
