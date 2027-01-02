/**
 * Carries what fails in the Postgres library to the seven error classes of the contract.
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

/** An error the server brings, with its five-character code (SQLSTATE). */
export function sqlStateOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code: unknown = Reflect.get(error, "code");
  const severity: unknown = Reflect.get(error, "severity");
  // A server error brings its severity; network ones bring a code like `ECONNREFUSED`.
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && typeof severity === "string"
    ? code
    : undefined;
}

function networkCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

const CERTIFICATE_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
]);

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
  readonly help?: SourceErrorHelp;
}

function byStateCode(code: string, text: string): Classified {
  // No rule of the server lets this account in without encrypting. It says so in the only place where
  // the two cases differ, and it is always in English (`errmsg` of its log of entries).
  if (code === "28000" && /\b(no encryption|SSL off)\b/.test(text)) {
    return {
      errorClass: "configuration",
      message: "The server only accepts encrypted connections",
      help: ENCRYPTION_REQUIRED_HELP,
    };
  }
  if (code === "28P01" || code === "28000") {
    return { errorClass: "authentication", message: "The server rejected the credential" };
  }
  if (code === "42501") {
    return { errorClass: "permission", message: "The credential is not allowed to read that" };
  }
  // 25006: writing in a read-only transaction. 25001: changing the session mode.
  if (code === "25006" || code === "25001") {
    return { errorClass: "permission", message: "The session is read-only" };
  }
  if (code === "3D000") {
    return { errorClass: "configuration", message: "The database does not exist" };
  }
  if (code === "57014") {
    return { errorClass: "timeout", message: "The source took too long" };
  }
  if (code === "40001" || code === "40P01") {
    return { errorClass: "unavailable", message: "The source could not finish the query" };
  }
  if (code.startsWith("53") || code.startsWith("54")) {
    return { errorClass: "limit_exceeded", message: "The source ran out of a resource" };
  }
  if (code.startsWith("08") || code.startsWith("57P") || code.startsWith("58")) {
    return { errorClass: "unavailable", message: "The source is not available" };
  }
  // 42: syntax and access rules (also a table or column that does not exist). 22: a value that does
  // not match its type. 2F, 0A, 44: what the source does not understand of the query.
  if (/^(42|22|2F|0A|44|26|34|3F)/.test(code)) {
    return { errorClass: "syntax", message: "The source could not run the query" };
  }
  return { errorClass: "unavailable", message: "The source failed" };
}

function byNetworkError(error: unknown, text: string): Classified | undefined {
  const code = networkCodeOf(error);
  if (code !== undefined && CERTIFICATE_CODES.has(code)) {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
      help: UNVERIFIED_CERTIFICATE_HELP,
    };
  }
  if (/does not support SSL/i.test(text)) {
    return {
      errorClass: "configuration",
      message: "The server does not support encryption",
      help: NOT_ENCRYPTED_HELP,
    };
  }
  if (/timeout expired|timed out/i.test(text) || code === "ETIMEDOUT") {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (
    code !== undefined &&
    /^(ECONN|ENOTFOUND|EAI_|EHOSTUNREACH|ENETUNREACH|EPIPE|ECONNRESET)/.test(code)
  ) {
    return { errorClass: "unavailable", message: "The server could not be reached" };
  }
  if (
    /terminated|ended|closed|not queryable|Client has encountered a connection error/i.test(text)
  ) {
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
  const state = sqlStateOf(error);
  const found = state !== undefined ? byStateCode(state, text) : byNetworkError(error, text);
  const { errorClass, message, help }: Classified = found ?? {
    errorClass: "unavailable",
    message: "The source failed",
  };
  // The original error is not kept as cause: a server error brings fields with data of the source
  // (the detail of a row, the internal query) that no one should drag around in the log.
  const converted = new SourceError(errorClass, message, {
    sourceMessage: text,
    ...(help === undefined ? {} : { help }),
  });
  if (state !== undefined) FROM_SERVER.add(converted);
  return converted;
}

/**
 * True if the error is a response of the server: it was reached and it was the one that said no.
 * The connection test uses it to know up to which step it got.
 */
export function answeredByServer(error: unknown): boolean {
  return error !== null && typeof error === "object" && FROM_SERVER.has(error);
}
