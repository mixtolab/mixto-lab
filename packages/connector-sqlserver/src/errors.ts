/**
 * Carries what fails in the SQL Server driver to the seven error classes of the contract.
 *
 * The fixed message is ours and repeats nothing of what was sent to the source: not the query, not
 * names, not values. The original message of the source goes apart (`sourceMessage`) and only
 * whoever administers the connection sees it.
 */
import {
  ENCRYPTION_REQUIRED_HELP,
  isSourceError,
  NOT_ENCRYPTED_HELP,
  SourceError,
  type SourceErrorClass,
  type SourceErrorHelp,
  UNVERIFIED_CERTIFICATE_HELP,
} from "@mixto/connectors";

function read(error: unknown, key: string): unknown {
  return error !== null && typeof error === "object" ? Reflect.get(error, key) : undefined;
}

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
  readonly help?: SourceErrorHelp;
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
 * The server error numbers that are not a problem of the query. The order matters: if there are
 * several (a failed login brings the reason and then "login failed"), the first of this list rules.
 */
const BY_NUMBER: readonly (readonly [number, Classified])[] = [
  // The requested database does not exist or the account does not get into it.
  [4060, NO_DATABASE],
  [911, NO_DATABASE],
  // Failed login, locked account or expired password.
  [18456, REJECTED],
  [18452, REJECTED],
  [18486, REJECTED],
  [18487, REJECTED],
  [18488, REJECTED],
  // Without permission on the object, the column or the database.
  [229, NOT_ALLOWED],
  [230, NOT_ALLOWED],
  [262, NOT_ALLOWED],
  [297, NOT_ALLOWED],
  [300, NOT_ALLOWED],
  [916, NOT_ALLOWED],
  [3906, { errorClass: "permission", message: "The session is read-only" }],
  // Out of memory, out of disk, too many connections or the cap of a managed service.
  [701, NO_RESOURCE],
  [802, NO_RESOURCE],
  [1101, NO_RESOURCE],
  [1105, NO_RESOURCE],
  [8645, NO_RESOURCE],
  [10928, NO_RESOURCE],
  [10929, NO_RESOURCE],
  [17809, NO_RESOURCE],
  [9002, NO_RESOURCE],
  // The query is larger than the server admits: too nested, or with calculations too long.
  [125, TOO_BIG],
  [191, TOO_BIG],
  [8621, TOO_BIG],
  [8623, TOO_BIG],
  [8631, TOO_BIG],
  [8632, TOO_BIG],
  // What could be waited for a lock ran out: it is the query deadline (`beginStatement`), which the
  // server counts apart. Whoever gives the time first, it is the same failure.
  [1222, { errorClass: "timeout", message: "The source took too long" }],
  // A deadlock, the server shutting down or moving.
  [1205, BUSY],
  [6005, BUSY],
  [40197, BUSY],
  [40501, BUSY],
  [40613, BUSY],
];

/**
 * The errors the server answered: if there are several (two columns that do not exist), the driver joins
 * them.
 */
function answersOf(error: unknown): readonly unknown[] {
  return error instanceof AggregateError ? error.errors : [error];
}

function numbersOf(error: unknown): number[] {
  return answersOf(error).flatMap((answer) => {
    const number = read(answer, "number");
    return typeof number === "number" && number > 0 ? [number] : [];
  });
}

/** The server error number, if the error brings one (a query that failed). */
export function serverNumberOf(error: unknown): number | undefined {
  return numbersOf(error)[0];
}

function byNumber(numbers: readonly number[]): Classified | undefined {
  for (const [number, classified] of BY_NUMBER) {
    if (numbers.includes(number)) return classified;
  }
  // Anything else the server answers is something it could not do with the query.
  return numbers.length === 0 ? undefined : BAD_QUERY;
}

function byCode(error: unknown, text: string): Classified | undefined {
  const code = read(error, "code");
  if (code === "ELOGIN") return REJECTED;
  if (code === "EENCRYPT") {
    return {
      errorClass: "configuration",
      message: "The server and the encryption do not match",
      ...(/did not negotiate/i.test(text) ? { help: NOT_ENCRYPTED_HELP } : {}),
      ...(/requires encryption/i.test(text) ? { help: ENCRYPTION_REQUIRED_HELP } : {}),
    };
  }
  if (/certificate|self.signed|altnames/i.test(text)) {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
      help: UNVERIFIED_CERTIFICATE_HELP,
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

/** The errors born from a response of the server, and not from the network or the driver. */
const FROM_SERVER = new WeakSet<object>();

/**
 * Turns any failure into a source error. `numbers` are the error numbers the server sent before it
 * failed (on logging in, the driver does not leave them in the error).
 */
export function toSourceError(error: unknown, numbers: readonly number[] = []): SourceError {
  if (isSourceError(error) && error instanceof SourceError) return error;
  const texts = answersOf(error).flatMap((answer) =>
    answer instanceof Error && answer.message !== "" ? [answer.message] : [],
  );
  const text = texts.length > 0 ? texts.join("\n") : "The source failed";
  const all = [...numbersOf(error), ...numbers];
  const found = byNumber(all) ?? byCode(error, text);
  const { errorClass, message, help }: Classified = found ?? {
    errorClass: "unavailable",
    message: "The source failed",
  };
  // The original error is not kept as cause: it brings the query and data of the source that no one
  // should drag around in the log.
  const converted = new SourceError(errorClass, message, {
    sourceMessage: text,
    ...(help === undefined ? {} : { help }),
  });
  if (all.length > 0) FROM_SERVER.add(converted);
  return converted;
}

/**
 * True if the error is a response of the server: it was reached and it was the one that said no.
 * The connection test uses it to know up to which step it got.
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
