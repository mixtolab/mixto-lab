/**
 * Carries what fails in the MongoDB driver to the error classes of the contract.
 *
 * The fixed message is ours and repeats nothing of what was sent to the source. The original goes
 * apart (`sourceMessage`) and only whoever administers the connection sees it.
 */
import {
  NOT_ENCRYPTED_HELP,
  SourceError,
  type SourceErrorClass,
  type SourceErrorHelp,
  UNVERIFIED_CERTIFICATE_HELP,
} from "@mixto/connectors";
import {
  MongoCompatibilityError,
  MongoNetworkTimeoutError,
  MongoServerError,
  type MongoServerSelectionError,
} from "mongodb";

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
const TOO_SLOW: Classified = { errorClass: "timeout", message: "The source took too long" };
const NO_RESOURCE: Classified = {
  errorClass: "limit_exceeded",
  message: "The source ran out of a resource",
};
const NOT_AVAILABLE: Classified = {
  errorClass: "unavailable",
  message: "The source is not available",
};
const INTERRUPTED: Classified = {
  errorClass: "unavailable",
  message: "The source could not finish the read",
};
const BAD_CERTIFICATE: Classified = {
  errorClass: "configuration",
  message: "The certificate of the server could not be verified",
  help: UNVERIFIED_CERTIFICATE_HELP,
};
const NOT_ENCRYPTED: Classified = {
  errorClass: "configuration",
  message: "The server does not support encryption",
  help: NOT_ENCRYPTED_HELP,
};
const UNREACHABLE: Classified = {
  errorClass: "unavailable",
  message: "The server could not be reached",
};

/** The server error numbers that are not a problem of what was asked. */
const BY_CODE: ReadonlyMap<number, Classified> = new Map([
  // Rejected credential: the server and, with another number, the managed service.
  [18, REJECTED],
  [8000, REJECTED],
  [13, NOT_ALLOWED],
  // Its deadline.
  [50, TOO_SLOW],
  [262, TOO_SLOW],
  [146, NO_RESOURCE],
  [292, NO_RESOURCE],
  // Cut off or with the cursor lost.
  [43, INTERRUPTED],
  [237, INTERRUPTED],
  [175, INTERRUPTED],
  [11601, INTERRUPTED],
  // Shutting down, or changing primary server.
  [6, NOT_AVAILABLE],
  [7, NOT_AVAILABLE],
  [89, NOT_AVAILABLE],
  [91, NOT_AVAILABLE],
  [189, NOT_AVAILABLE],
  [9001, NOT_AVAILABLE],
  [10107, NOT_AVAILABLE],
  [11600, NOT_AVAILABLE],
  [11602, NOT_AVAILABLE],
  [13435, NOT_AVAILABLE],
  [13436, NOT_AVAILABLE],
]);

/** The number the server answered with, if it was the one that failed. */
export function serverCodeOf(error: unknown): number | undefined {
  if (!(error instanceof MongoServerError)) return undefined;
  return typeof error.code === "number" ? error.code : 0;
}

/** The network and encryption codes of the error and of what caused it. */
function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const code: unknown = Reflect.get(current, "code");
    if (typeof code === "string") codes.push(code);
    current = Reflect.get(current, "cause");
  }
  return codes;
}

/** The other side closed the connection without saying why. */
export function wasCut(error: unknown): boolean {
  return codesOf(underlying(error)).some((code) => code === "ECONNRESET" || code === "EPIPE");
}

function classify(error: unknown): Classified {
  const code = serverCodeOf(error);
  if (code !== undefined) {
    return (
      BY_CODE.get(code) ?? {
        errorClass: "configuration",
        message: "The source could not run the read",
      }
    );
  }
  if (error instanceof MongoCompatibilityError) {
    return {
      errorClass: "configuration",
      message: "The version of the server is not supported",
    };
  }
  const codes = codesOf(error);
  if (codes.some((one) => /WRONG_VERSION_NUMBER|EPROTO|PACKET_LENGTH/.test(one))) {
    return NOT_ENCRYPTED;
  }
  if (codes.some((one) => /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|ERR_SSL/.test(one))) {
    return BAD_CERTIFICATE;
  }
  if (error instanceof MongoNetworkTimeoutError || codes.includes("ETIMEDOUT")) {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (codes.some((one) => /^(ECONN|ENOTFOUND|EAI_|EHOST|ENET|EPIPE|EADDR)/.test(one))) {
    return UNREACHABLE;
  }
  return NOT_AVAILABLE;
}

/** The real failure behind "there is no server". */
function underlying(error: unknown): unknown {
  const reason: unknown =
    error instanceof Error && error.name === "MongoServerSelectionError"
      ? (error as MongoServerSelectionError).reason
      : undefined;
  if (reason === undefined || !(reason instanceof Object)) return error;
  const servers: unknown = Reflect.get(reason, "servers");
  if (!(servers instanceof Map)) return error;
  for (const server of servers.values()) {
    const cause: unknown = Reflect.get(server, "error");
    if (cause instanceof Error) return cause;
  }
  return error;
}

/**
 * Turns any failure into a source error. What already is one passes as is; what is not recognized
 * is treated as a source that is not available, with the original message apart.
 */
export function toSourceError(error: unknown): SourceError {
  if (error instanceof SourceError) return error;
  const real = underlying(error);
  const { errorClass, message, help } = classify(real);
  // The original error is not kept as cause: it brings what was asked and data of the source.
  return new SourceError(errorClass, message, {
    sourceMessage: real instanceof Error ? real.message : "The source failed",
    ...(help === undefined ? {} : { help }),
  });
}
