/**
 * The name of a file within the place the person chose (a folder of a link, the prefix of an object
 * store), checked without touching the network. A name that cannot be read without ambiguity does
 * not reach the source: that way no name written in a resource leaves the chosen place.
 *
 * Rules: parts separated by `/`, none empty, none `.` or `..`, without `\` and without control
 * characters (the contract already rejects them in a single-line field; here they are looked at
 * anyway). A name never starts with `/`. It cannot go up a folder for a server that decodes it too
 * much either (`..%2F`), with the same rule as the API connector.
 */
import { SourceError } from "@mixto/connectors";
import { climbs } from "@mixto/source-kit/climbs";

/** The longest a name can be, in UTF-8 bytes (the cap of a key of a store). */
export const MAX_NAME_BYTES = 1024;

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

/** The parts of a relative name, already checked. It throws `configuration` if it is no good. */
export function nameParts(text: string, what: string): string[] {
  if (text === "") throw invalid(`Write the ${what}`);
  if (Buffer.byteLength(text, "utf8") > MAX_NAME_BYTES) {
    throw invalid(`The ${what} is longer than allowed`);
  }
  if (CONTROL.test(text) || text.includes("\\")) {
    throw invalid(`The ${what} cannot carry a backslash or control characters`);
  }
  if (text.startsWith("/")) throw invalid(`The ${what} cannot start with /`);
  const parts = text.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw invalid(`The ${what} cannot have empty parts, . or ..`);
    }
  }
  if (climbs(text)) {
    throw invalid(`The ${what} cannot go up a folder, not even with encoded slashes or dots`);
  }
  return parts;
}

/** The last part of a name: the format is known from it by the extension. */
export function baseName(parts: readonly string[]): string {
  return parts[parts.length - 1] ?? "";
}

/**
 * Encodes a part of a path as the signature of an object store asks (and it serves for any
 * address): every byte except `A-Z a-z 0-9 - _ . ~` goes as `%XX`, with the letter in uppercase.
 * `encodeURIComponent` leaves `! ' ( ) *` unencoded, which the signature does ask encoded.
 */
export function encodePart(part: string): string {
  return encodeURIComponent(part).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
