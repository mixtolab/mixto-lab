/**
 * Carries what fails in the MySQL library to the seven error classes of the contract.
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

/** The server error number, if the error is a response of its own (brings `sqlState`). */
export function serverErrorOf(error: unknown): { errno: number; sqlState: string } | undefined {
  const errno = read(error, "errno");
  const sqlState = read(error, "sqlState");
  return typeof errno === "number" && typeof sqlState === "string" && sqlState !== ""
    ? { errno, sqlState }
    : undefined;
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
const READ_ONLY: Classified = { errorClass: "permission", message: "The session is read-only" };
const TOO_SLOW: Classified = { errorClass: "timeout", message: "The source took too long" };
const NO_RESOURCE: Classified = {
  errorClass: "limit_exceeded",
  message: "The source ran out of a resource",
};
const NOT_AVAILABLE: Classified = {
  errorClass: "unavailable",
  message: "The source is not available",
};
const BAD_QUERY: Classified = {
  errorClass: "syntax",
  message: "The source could not run the query",
};

/** The server error numbers that are not a problem of the query. */
const BY_ERRNO: ReadonlyMap<number, Classified> = new Map([
  // Access denied (also with system authentication) and expired password.
  [1045, REJECTED],
  [1698, REJECTED],
  [1820, REJECTED],
  [1862, REJECTED],
  // The database, the table, the column, a privilege or a routine not permitted; and a machine that
  // cannot connect.
  [1044, NOT_ALLOWED],
  [1130, NOT_ALLOWED],
  [1142, NOT_ALLOWED],
  [1143, NOT_ALLOWED],
  [1227, NOT_ALLOWED],
  [1370, NOT_ALLOWED],
  // Writing in a read-only transaction, or on a server that does not write.
  [1290, READ_ONLY],
  [1792, READ_ONLY],
  [1836, READ_ONLY],
  [1049, { errorClass: "configuration", message: "The database does not exist" }],
  // The server, or that account, only lets in whoever encrypts (`require_secure_transport`).
  [
    3159,
    {
      errorClass: "configuration",
      message: "The server only accepts encrypted connections",
      help: ENCRYPTION_REQUIRED_HELP,
    },
  ],
  // Cut off by its deadline (MySQL, MariaDB) or by a cut request.
  [1317, TOO_SLOW],
  [1969, TOO_SLOW],
  [3024, TOO_SLOW],
  // Too many connections, out of memory or out of disk.
  [1021, NO_RESOURCE],
  [1037, NO_RESOURCE],
  [1038, NO_RESOURCE],
  [1040, NO_RESOURCE],
  [1041, NO_RESOURCE],
  [1114, NO_RESOURCE],
  [1203, NO_RESOURCE],
  [1226, NO_RESOURCE],
  // Shutting down, or a lock that did not let it finish.
  [1053, NOT_AVAILABLE],
  [1205, { errorClass: "unavailable", message: "The source could not finish the query" }],
  [1213, { errorClass: "unavailable", message: "The source could not finish the query" }],
]);

function byServerError(errno: number, sqlState: string): Classified {
  const known = BY_ERRNO.get(errno);
  if (known) return known;
  if (sqlState.startsWith("08") || sqlState.startsWith("40")) return NOT_AVAILABLE;
  // Anything else the server answers is something it could not do with the query (badly written, a
  // value that does not match, a function that does not admit those types).
  return BAD_QUERY;
}

function byClientError(error: unknown, text: string): Classified | undefined {
  const code = read(error, "code");
  if (code === "HANDSHAKE_NO_SSL_SUPPORT") {
    return {
      errorClass: "configuration",
      message: "The server does not support encryption",
      help: NOT_ENCRYPTED_HELP,
    };
  }
  if (code === "HANDSHAKE_SSL_ERROR") {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
      help: UNVERIFIED_CERTIFICATE_HELP,
    };
  }
  if (code === "AUTH_SWITCH_PLUGIN_ERROR" || /mysql_clear_password/.test(text)) {
    return {
      errorClass: "configuration",
      message: "The server asks for a way of signing in that is not supported",
    };
  }
  if (code === "ETIMEDOUT" || code === "PROTOCOL_SEQUENCE_TIMEOUT") {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (
    typeof code === "string" &&
    /^(ECONN|ENOTFOUND|EAI_|EHOSTUNREACH|ENETUNREACH|EPIPE)/.test(code)
  ) {
    return { errorClass: "unavailable", message: "The server could not be reached" };
  }
  if (code === "PROTOCOL_CONNECTION_LOST" || /closed state|connection lost/i.test(text)) {
    return { errorClass: "unavailable", message: "The connection to the server was lost" };
  }
  return undefined;
}

/** The errors born from a response of the server, and not from the network or the library. */
const FROM_SERVER = new WeakSet<object>();

/**
 * Turns any failure into a source error. What already is one passes as is; what is not recognized
 * is treated as a source that is not available, with the original message apart.
 */
export function toSourceError(error: unknown): SourceError {
  if (isSourceError(error) && error instanceof SourceError) return error;
  const text = error instanceof Error ? error.message : "The source failed";
  const server = serverErrorOf(error);
  const found = server ? byServerError(server.errno, server.sqlState) : byClientError(error, text);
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
  if (server) FROM_SERVER.add(converted);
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

/** The query is not a read: it is not run. */
export function notARead(): SourceError {
  return new SourceError("permission", "The session is read-only", {
    sourceMessage: "Only a read can run here: select, with, show, describe, values or table",
  });
}
