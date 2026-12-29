/**
 * Lleva lo que falla en el controlador de SQL Server a las siete clases de error del contrato.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se le mandó a la fuente: ni la consulta,
 * ni nombres, ni valores. El mensaje original de la fuente va aparte (`sourceMessage`) y solo lo
 * ve quien administra la conexión.
 */
import { isSourceError, SourceError, type SourceErrorClass } from "@mixto/connectors";

function read(error: unknown, key: string): unknown {
  return error !== null && typeof error === "object" ? Reflect.get(error, key) : undefined;
}

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
}

const REJECTED: Classified = {
  errorClass: "authentication",
  message: "The server rejected the credential",
};
const NOT_ALLOWED: Classified = {
  errorClass: "permission",
  message: "The credential is not allowed to read that",
};
const NO_DATABASE: Classified = {
  errorClass: "configuration",
  message: "The database does not exist or the user cannot open it",
};
const NO_RESOURCE: Classified = {
  errorClass: "limit_exceeded",
  message: "The source ran out of a resource",
};
const TOO_BIG: Classified = {
  errorClass: "limit_exceeded",
  message: "The query is bigger than the source accepts",
};
const BUSY: Classified = {
  errorClass: "unavailable",
  message: "The source could not finish the query",
};
const BAD_QUERY: Classified = {
  errorClass: "syntax",
  message: "The source could not run the query",
};

/**
 * Los números de error del servidor que no son un problema de la consulta. El orden importa: si
 * hay varios (una entrada fallida trae el motivo y después "login failed"), manda el primero de
 * esta lista.
 */
const BY_NUMBER: readonly (readonly [number, Classified])[] = [
  // La base que se pide no existe o la cuenta no entra en ella.
  [4060, NO_DATABASE],
  [911, NO_DATABASE],
  // Entrada fallida, cuenta bloqueada o contraseña vencida.
  [18456, REJECTED],
  [18452, REJECTED],
  [18486, REJECTED],
  [18487, REJECTED],
  [18488, REJECTED],
  // Sin permiso sobre el objeto, la columna o la base.
  [229, NOT_ALLOWED],
  [230, NOT_ALLOWED],
  [262, NOT_ALLOWED],
  [297, NOT_ALLOWED],
  [300, NOT_ALLOWED],
  [916, NOT_ALLOWED],
  [3906, { errorClass: "permission", message: "The session is read-only" }],
  // Sin memoria, sin disco, demasiadas conexiones o el tope de un servicio administrado.
  [701, NO_RESOURCE],
  [802, NO_RESOURCE],
  [1101, NO_RESOURCE],
  [1105, NO_RESOURCE],
  [8645, NO_RESOURCE],
  [10928, NO_RESOURCE],
  [10929, NO_RESOURCE],
  [17809, NO_RESOURCE],
  [9002, NO_RESOURCE],
  // La consulta es más grande de lo que el servidor admite: demasiado anidada, o con cuentas demasiado largas.
  [125, TOO_BIG],
  [191, TOO_BIG],
  [8621, TOO_BIG],
  [8623, TOO_BIG],
  [8631, TOO_BIG],
  [8632, TOO_BIG],
  // Se acabó lo que se podía esperar un candado: es el plazo de la consulta (`beginStatement`), que el
  // servidor cuenta aparte. Dé la hora quien la dé primero, es la misma falla.
  [1222, { errorClass: "timeout", message: "The source took too long" }],
  // Un interbloqueo, el servidor apagándose o moviéndose.
  [1205, BUSY],
  [6005, BUSY],
  [40197, BUSY],
  [40501, BUSY],
  [40613, BUSY],
];

/** Los errores que contestó el servidor: si son varios (dos columnas que no existen), el controlador los junta. */
function answersOf(error: unknown): readonly unknown[] {
  return error instanceof AggregateError ? error.errors : [error];
}

function numbersOf(error: unknown): number[] {
  return answersOf(error).flatMap((answer) => {
    const number = read(answer, "number");
    return typeof number === "number" && number > 0 ? [number] : [];
  });
}

/** El número de error del servidor, si el error trae uno (una consulta que falló). */
export function serverNumberOf(error: unknown): number | undefined {
  return numbersOf(error)[0];
}

function byNumber(numbers: readonly number[]): Classified | undefined {
  for (const [number, classified] of BY_NUMBER) {
    if (numbers.includes(number)) return classified;
  }
  // Lo demás que contesta el servidor es algo que no pudo hacer con la consulta.
  return numbers.length === 0 ? undefined : BAD_QUERY;
}

function byCode(error: unknown, text: string): Classified | undefined {
  const code = read(error, "code");
  if (code === "ELOGIN") return REJECTED;
  if (code === "EENCRYPT") {
    return { errorClass: "configuration", message: "The server and the encryption do not match" };
  }
  if (/certificate|self.signed|altnames/i.test(text)) {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
    };
  }
  if (code === "ETIMEOUT") {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (code === "ESOCKET" || code === "ECONNCLOSED" || code === "ECLOSE" || code === "ENOTOPEN") {
    return { errorClass: "unavailable", message: "The server could not be reached" };
  }
  return undefined;
}

/** Los errores que nacieron de una respuesta del servidor, y no de la red ni del controlador. */
const FROM_SERVER = new WeakSet<object>();

/**
 * Convierte cualquier falla en un error de la fuente. `numbers` son los números de error que el
 * servidor mandó antes de que fallara (al entrar, el controlador no los deja en el error).
 */
export function toSourceError(error: unknown, numbers: readonly number[] = []): SourceError {
  if (isSourceError(error) && error instanceof SourceError) return error;
  const texts = answersOf(error).flatMap((answer) =>
    answer instanceof Error && answer.message !== "" ? [answer.message] : [],
  );
  const text = texts.length > 0 ? texts.join("\n") : "The source failed";
  const all = [...numbersOf(error), ...numbers];
  const found = byNumber(all) ?? byCode(error, text);
  const { errorClass, message } = found ?? {
    errorClass: "unavailable" as const,
    message: "The source failed",
  };
  // No se guarda el error original como causa: trae la consulta y datos de la fuente que nadie
  // debe arrastrar por el registro.
  const converted = new SourceError(errorClass, message, { sourceMessage: text });
  if (all.length > 0) FROM_SERVER.add(converted);
  return converted;
}

/**
 * Cierto si el error es una respuesta del servidor: se llegó hasta él y fue él quien dijo que no.
 * La prueba de conexión lo usa para saber hasta qué paso se avanzó.
 */
export function answeredByServer(error: unknown): boolean {
  return error !== null && typeof error === "object" && FROM_SERVER.has(error);
}

export function lostConnection(): SourceError {
  return new SourceError("unavailable", "The connection to the server was lost");
}

export function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}
