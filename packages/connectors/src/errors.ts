/**
 * Las siete clases de error de una fuente de datos. Cada conector traduce los errores de su
 * fuente a una de ellas y adjunta el mensaje original. La interfaz y el agente reaccionan a la
 * clase, nunca al texto.
 *
 * - `configuration`: los datos de la conexión están mal o apuntan a algo que no existe (una
 *   base desconocida, una dirección mal escrita o no permitida, una opción inválida).
 * - `authentication`: la fuente rechazó la credencial.
 * - `permission`: la credencial vale, pero no puede hacer esto (leer esa tabla, escribir).
 * - `syntax`: la fuente rechazó la consulta: está mal escrita o nombra algo que no existe.
 * - `limit_exceeded`: se pasó un límite: el de la consulta, una cuota o un tope de la fuente.
 * - `timeout`: la fuente o la red no respondieron a tiempo.
 * - `unavailable`: no se pudo llegar a la fuente, o la fuente falló por su cuenta.
 *
 * Lo que un conector lanza y no es un `SourceError` se trata como una falla del conector: sale
 * como error interno, sin detalle.
 *
 * Un error lleva dos textos, y no los ve la misma gente:
 * - `message`: lo escribe el conector, en inglés, y es fijo. No trae nombres ni valores de la
 *   fuente. Sale por la API a cualquiera que reciba el error, junto con la clase.
 * - `sourceMessage`: el mensaje tal como lo dio la fuente. Puede nombrar tablas y columnas, y
 *   hasta traer el valor de una fila ("no es un número: ..."). Por eso no sale solo: no va en
 *   la forma pública del error. La ruta que atiende a alguien con permiso para verlo (quien
 *   edita la consulta o administra la conexión) lo agrega con `toSourceErrorData`, después de
 *   preguntar con `can`. Quien solo mira una página recibe la clase y el mensaje fijo.
 *
 * Además puede llevar `help`: qué puede hacer quien administra la conexión, para un problema que
 * el conector reconoce (ADR 0234). Lo escribe el conector, en cada idioma, como los textos de su
 * manifiesto; `code` son órdenes para copiar, sin idioma. La pantalla lo muestra en lugar del
 * texto general de la clase, a quien puede ver el mensaje de la fuente y viaja junto a él.
 *
 * Ninguno de los dos puede traer un secreto. Aquí se ocultan las contraseñas escritas dentro de
 * una dirección; quien llama al conector quita además los secretos de la conexión antes de que
 * el error salga a cualquier parte.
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

/** Tope del mensaje original de la fuente. Lo que sobra se corta. */
export const MAX_SOURCE_MESSAGE_LENGTH = 4000;

/** Qué puede hacer quien administra la conexión ante un problema que el conector reconoce. */
export interface SourceErrorHelp {
  readonly text: LocalizedText;
  /** Órdenes para copiar tal cual. No llevan secretos ni se traducen. */
  readonly code?: string;
}

export interface SourceErrorOptions {
  /** El mensaje tal como lo dio la fuente. Solo lo ve quien tiene permiso: no es público. */
  sourceMessage?: string;
  help?: SourceErrorHelp;
  cause?: unknown;
}

/**
 * Un error de la fuente completo, en forma de datos: así viaja en un diagnóstico, se guarda en
 * el historial o se escribe en el registro. Trae el mensaje original, así que solo se le
 * entrega a quien puede verlo.
 */
export interface SourceErrorData {
  readonly errorClass: SourceErrorClass;
  /** Mensaje fijo del conector, en inglés. No trae nombres ni valores de la fuente. */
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

/** La marca de un `SourceError`, la misma en cada copia de este módulo (ver `AppError`). */
const SOURCE_ERROR_BRAND = Symbol.for("mixto.connectors.SourceError");

export class SourceError extends AppError {
  /** `instanceof SourceError` mira la marca, así vale entre copias del módulo. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    // biome-ignore-start lint/complexity/noThisInStatic: `this` es la clase por la que se pregunta, que puede ser una hija.
    return this === SourceError
      ? hasErrorBrand(value, SOURCE_ERROR_BRAND)
      : Function.prototype[Symbol.hasInstance].call(this, value);
    // biome-ignore-end lint/complexity/noThisInStatic: fin.
  }

  readonly errorClass: SourceErrorClass;
  /** El mensaje de la fuente. Va aquí y no en `details`, que es lo que sale por la API. */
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

/** La clase de un error de la fuente, o null si es otro error. */
export function sourceErrorClass(error: unknown): SourceErrorClass | null {
  if (!isAppError(error) || error.code !== "source_error") return null;
  const value = error.details.errorClass;
  return isSourceErrorClass(value) ? value : null;
}

export function isSourceError(error: unknown): error is AppError & { code: "source_error" } {
  return sourceErrorClass(error) !== null;
}

/**
 * El error completo como datos, con el mensaje original. Null si no es de la fuente. Es para un
 * diagnóstico, el historial, el registro, o la respuesta a quien tiene permiso para verlo.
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

/** La ayuda, si tiene la forma que promete el tipo: el error puede venir de otra copia. */
function helpOf(value: unknown): SourceErrorHelp | undefined {
  if (value === null || typeof value !== "object" || !("text" in value)) return undefined;
  return value as SourceErrorHelp;
}

/** Vuelve a armar el error desde sus datos, por ejemplo al leer un trabajo que falló. */
export function sourceErrorFromData(data: SourceErrorData): SourceError {
  return new SourceError(data.errorClass, data.message, {
    ...(data.sourceMessage === undefined ? {} : { sourceMessage: data.sourceMessage }),
    ...(data.help === undefined ? {} : { help: data.help }),
  });
}
