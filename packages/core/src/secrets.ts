/**
 * Encryption of stored secrets (connection passwords, service keys). What is stored in the database
 * is a sealed text: whoever reads the database cannot read the secret, and a text that was altered
 * or moved elsewhere is rejected on opening.
 *
 * - AES-256-GCM, with a random 96-bit number for each sealing.
 * - The master key comes from the configuration. Each key has an identifier that travels in the
 *   sealed text: that way today's key and the earlier ones coexist while rotating.
 * - From the master key one key per use is derived (HKDF-SHA256). The master key never encrypts
 *   directly, and two different uses do not share a key.
 * - Each sealing is tied to a context (what it is and whose): a sealed text copied to another row
 *   or another field does not open.
 *
 * Format: `mxs1.<key>.<number>.<data>`, with the number and the data in base64url without padding.
 * The data is the encrypted text followed by the 128-bit authentication tag. The format is fixed:
 * changing it requires a new prefix and continuing to open the previous one.
 */
import { AppError } from "./errors";

/** The key already ready to encrypt, with whatever type the environment it runs in gives it. */
type WorkingKey = Awaited<ReturnType<typeof crypto.subtle.deriveKey>>;

const FORMAT = "mxs1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PURPOSE = /^[a-z0-9][a-z0-9._/-]{0,63}$/;
const DERIVATION_LABEL = "mixto/secret-box/v1:";
/** Cap of the plain text. This is for secrets, not for files. */
export const SECRET_MAX_BYTES = 1024 * 1024;
const CONTEXT_MAX_LENGTH = 512;
/** A random 32-byte key has many distinct values; an example filler, few. */
const MIN_DISTINCT_BYTES = 8;

// ── Keys ──────────────────────────────────────────────────────────────────────────────

export interface SecretKey {
  readonly id: string;
  readonly material: Uint8Array;
}

/** The key that seals and those that only open what is already stored. */
export interface SecretKeyring {
  readonly current: SecretKey;
  readonly readOnly: readonly SecretKey[];
}

export interface SecretKeyProblem {
  /** Which of the two texts has the problem. */
  source: "current" | "readOnly";
  problem: string;
}

export type SecretKeyringResult =
  | { ok: true; keyring: SecretKeyring }
  | { ok: false; problems: SecretKeyProblem[] };

const HOW_TO_GENERATE = "generate one with: openssl rand -base64 32";

function bytesFromBase64(text: string): Uint8Array | null {
  // It accepts standard base64 or base64url, with or without padding.
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (normalized === "" || !/^[A-Za-z0-9+/]+$/.test(normalized)) return null;
  if (normalized.length % 4 === 1) return null;
  try {
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes strict base64url: without padding and with only one way of writing each value. */
function fromBase64Url(text: string): Uint8Array | null {
  if (!BASE64URL.test(text)) return null;
  const bytes = bytesFromBase64(text);
  if (!bytes || toBase64Url(bytes) !== text) return null;
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return difference === 0;
}

/** Reads a key written as `identifier:base64`. It never returns the key in the problem. */
function readKey(text: string): { key: SecretKey } | { problem: string } {
  const separator = text.indexOf(":");
  if (separator < 0) return { problem: `must look like <id>:<base64 key>; ${HOW_TO_GENERATE}` };
  const id = text.slice(0, separator).trim();
  if (!KEY_ID.test(id)) {
    return {
      problem:
        "has an invalid key id: use 1 to 32 lowercase letters, digits, - or _ (for example k1)",
    };
  }
  const material = bytesFromBase64(text.slice(separator + 1).trim());
  if (!material) return { problem: `key "${id}" is not valid base64; ${HOW_TO_GENERATE}` };
  if (material.length !== KEY_BYTES) {
    return {
      problem: `key "${id}" must be exactly ${KEY_BYTES} bytes, got ${material.length}; ${HOW_TO_GENERATE}`,
    };
  }
  if (new Set(material).size < MIN_DISTINCT_BYTES) {
    return {
      problem: `key "${id}" looks like a placeholder, not a random key; ${HOW_TO_GENERATE}`,
    };
  }
  return { key: { id, material } };
}

/**
 * Reads the keys of the configuration: `current` is `identifier:base64` and `readOnly` a
 * comma-separated list with the same form. It returns the problems without throwing, so that the
 * startup names them all together. No problem includes the value of a key.
 */
export function readSecretKeyring(current: string, readOnly?: string): SecretKeyringResult {
  const problems: SecretKeyProblem[] = [];
  const keys: { source: SecretKeyProblem["source"]; key: SecretKey }[] = [];
  const entries: { source: SecretKeyProblem["source"]; text: string }[] = [
    { source: "current", text: current.trim() },
    ...(readOnly ?? "")
      .split(",")
      .map((text) => text.trim())
      .filter((text) => text !== "")
      .map((text) => ({ source: "readOnly" as const, text })),
  ];
  for (const { source, text } of entries) {
    const read = readKey(text);
    if ("problem" in read) {
      problems.push({ source, problem: read.problem });
      continue;
    }
    const twin = keys.find(({ key }) => key.id === read.key.id);
    const copy = keys.find(({ key }) => sameBytes(key.material, read.key.material));
    if (twin) problems.push({ source, problem: `repeats the key id "${read.key.id}"` });
    else if (copy) {
      problems.push({
        source,
        problem: `key "${read.key.id}" is the same key as "${copy.key.id}": a new id needs a new key`,
      });
    } else keys.push({ source, key: read.key });
  }
  const [first, ...rest] = keys;
  if (problems.length > 0 || !first || first.source !== "current") {
    return { ok: false, problems };
  }
  return { ok: true, keyring: { current: first.key, readOnly: rest.map(({ key }) => key) } };
}

/**
 * Like `readSecretKeyring`, but it throws. For whoever already validated the configuration at
 * startup.
 */
export function secretKeyringFrom(current: string, readOnly?: string): SecretKeyring {
  const result = readSecretKeyring(current, readOnly);
  if (result.ok) return result.keyring;
  const lines = result.problems.map((p) => `${p.source} ${p.problem}`).join("; ");
  throw new AppError("config_invalid", `Invalid secret keys: ${lines}`, {
    details: { problems: result.problems },
  });
}

// ── Errors ─────────────────────────────────────────────────────────────────────────────

/**
 * Why a sealed text did not open. It goes in `details.reason` of the error.
 * - `malformed`: it does not have the form of a sealed text.
 * - `unknown_key`: a key that this installation does not have configured sealed it.
 * - `rejected`: the authenticity check failed: it was altered, it is asked for with another context
 *   or the key configured with that identifier is not the one that sealed it.
 */
export type SecretErrorReason = "malformed" | "unknown_key" | "rejected";

const REASONS: ReadonlySet<string> = new Set<SecretErrorReason>([
  "malformed",
  "unknown_key",
  "rejected",
]);

export function secretErrorReason(error: unknown): SecretErrorReason | null {
  if (!(error instanceof AppError)) return null;
  const { kind, reason } = error.details;
  return kind === "secret" && typeof reason === "string" && REASONS.has(reason)
    ? (reason as SecretErrorReason)
    : null;
}

/**
 * The error never carries the sealed text or the secret: only the reason and, if useful, the key.
 */
function secretError(reason: SecretErrorReason, message: string, keyId?: string): AppError {
  return new AppError("internal", message, {
    details: { kind: "secret", reason, ...(keyId === undefined ? {} : { keyId }) },
  });
}

// ── Sealing and opening ──────────────────────────────────────────────────────────────────────

export interface SecretBox {
  /** Identifier of the key that seals today. */
  readonly currentKeyId: string;
  /** The keys this box knows how to open: today's and those that only open, in that order. */
  readonly keyIds: readonly string[];
  /**
   * Seals a secret. `context` says what it is and whose (for example workspace, record and field):
   * the same one has to be given on opening. It is not secret, but it has to be stable.
   */
  seal(plaintext: string, context: string): Promise<string>;
  /** Opens a sealed text. Throws an error with its reason (`secretErrorReason`). */
  open(sealed: string, context: string): Promise<string>;
  /** Identifier of the key that sealed this text. Throws `malformed` if it is not a sealing. */
  keyIdOf(sealed: string): string;
  /** True if today's key sealed it: there is no need to seal it again. */
  isCurrent(sealed: string): boolean;
  /**
   * To rotate: opens with the key that sealed it and seals again with today's. If it is already
   * with today's, it returns it unchanged after checking that it opens.
   */
  reseal(sealed: string, context: string): Promise<string>;
}

export interface SecretBoxOptions {
  keyring: SecretKeyring;
  /**
   * What this box is used for, for example `stored-secrets`. Each use derives its own key: what is
   * sealed for one use does not open in another.
   */
  purpose: string;
}

interface Parsed {
  keyId: string;
  nonce: Uint8Array<ArrayBuffer>;
  data: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();
// `ignoreBOM` makes the byte order mark, if the secret starts with one, come back as is: without
// that it would be lost on opening and the secret would come out different from how it went in.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Says whether a text can be turned into bytes without losing anything. A text with a lone half of
 * a pair (half of a two-piece character) cannot: on turning it into bytes that half is changed into
 * another character, and two different texts would end up equal.
 */
function isWholeText(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0xd800 || code > 0xdfff) continue;
    const next = text.charCodeAt(i + 1);
    if (code > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return false;
    i += 1;
  }
  return true;
}

function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return copy;
}

function parse(sealed: string): Parsed {
  const malformed = () => secretError("malformed", "Sealed secret is malformed");
  if (typeof sealed !== "string") throw malformed();
  const parts = sealed.split(".");
  const [format, keyId, nonceText, dataText] = parts;
  if (parts.length !== 4 || format !== FORMAT) throw malformed();
  if (keyId === undefined || !KEY_ID.test(keyId)) throw malformed();
  const nonce = fromBase64Url(nonceText ?? "");
  const data = fromBase64Url(dataText ?? "");
  if (!nonce || nonce.length !== NONCE_BYTES) throw malformed();
  if (!data || data.length < TAG_BYTES) throw malformed();
  return { keyId, nonce: owned(nonce), data: owned(data) };
}

/** Says whether a text has the form of a sealed secret. It does not check that it opens. */
export function isSealedSecret(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    parse(value);
    return true;
  } catch {
    return false;
  }
}

/** What is authenticated along with the text: format, key and context. */
function additionalData(keyId: string, context: string): Uint8Array<ArrayBuffer> {
  return owned(encoder.encode(`${FORMAT}.${keyId}.${context}`));
}

function assertContext(context: string): void {
  if (typeof context !== "string" || context === "" || context.length > CONTEXT_MAX_LENGTH) {
    throw new AppError("internal", "A secret needs a context between 1 and 512 characters");
  }
  // Two different contexts cannot end up being the same bytes.
  if (!isWholeText(context)) {
    throw new AppError("internal", "A secret context must be well-formed text");
  }
}

export function createSecretBox({ keyring, purpose }: SecretBoxOptions): SecretBox {
  if (!PURPOSE.test(purpose)) {
    throw new AppError("internal", "A secret box needs a purpose like stored-secrets");
  }
  const keys = new Map<string, SecretKey>();
  for (const key of [keyring.current, ...keyring.readOnly]) {
    if (!KEY_ID.test(key.id) || key.material.length !== KEY_BYTES || keys.has(key.id)) {
      throw new AppError("internal", "Invalid secret keyring");
    }
    keys.set(key.id, key);
  }
  const currentKeyId = keyring.current.id;
  const derived = new Map<string, Promise<WorkingKey>>();

  /**
   * Key of this use, derived from the master one. It cannot be taken out of the encryption process.
   */
  function workingKey(keyId: string): Promise<WorkingKey> | null {
    const known = keys.get(keyId);
    if (!known) return null;
    let pending = derived.get(keyId);
    if (!pending) {
      pending = (async () => {
        const master = await crypto.subtle.importKey("raw", owned(known.material), "HKDF", false, [
          "deriveKey",
        ]);
        return crypto.subtle.deriveKey(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: new Uint8Array(new ArrayBuffer(0)),
            info: owned(encoder.encode(`${DERIVATION_LABEL}${purpose}`)),
          },
          master,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        );
      })();
      derived.set(keyId, pending);
    }
    return pending;
  }

  async function seal(plaintext: string, context: string): Promise<string> {
    assertContext(context);
    if (typeof plaintext !== "string") throw new AppError("internal", "A secret must be text");
    // What is opened has to be exactly what was sealed.
    if (!isWholeText(plaintext)) {
      throw new AppError("validation_failed", "Secret is not well-formed text", {
        details: { field: "secret", problem: "malformed_text" },
      });
    }
    const bytes = owned(encoder.encode(plaintext));
    if (bytes.length > SECRET_MAX_BYTES) {
      throw new AppError("validation_failed", "Secret is too large", {
        details: { field: "secret", problem: "too_long", max: SECRET_MAX_BYTES },
      });
    }
    const key = await workingKey(currentKeyId);
    if (!key) throw new AppError("internal", "Invalid secret keyring");
    const nonce = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(NONCE_BYTES)));
    const data = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: additionalData(currentKeyId, context),
        tagLength: TAG_BYTES * 8,
      },
      key,
      bytes,
    );
    return `${FORMAT}.${currentKeyId}.${toBase64Url(nonce)}.${toBase64Url(new Uint8Array(data))}`;
  }

  async function open(sealed: string, context: string): Promise<string> {
    assertContext(context);
    const { keyId, nonce, data } = parse(sealed);
    const pending = workingKey(keyId);
    if (!pending) {
      throw secretError(
        "unknown_key",
        `Sealed secret was sealed with key "${keyId}", which is not configured`,
        keyId,
      );
    }
    const key = await pending;
    const rejected = () =>
      secretError(
        "rejected",
        "Sealed secret failed its authenticity check: it was altered, is being opened with another context, or the configured key is not the one that sealed it",
        keyId,
      );
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: nonce,
          additionalData: additionalData(keyId, context),
          tagLength: TAG_BYTES * 8,
        },
        key,
        data,
      );
    } catch {
      throw rejected();
    }
    try {
      return decoder.decode(plain);
    } catch {
      throw rejected();
    }
  }

  const keyIdOf = (sealed: string): string => parse(sealed).keyId;
  const isCurrent = (sealed: string): boolean => keyIdOf(sealed) === currentKeyId;

  async function reseal(sealed: string, context: string): Promise<string> {
    const plaintext = await open(sealed, context);
    return isCurrent(sealed) ? sealed : seal(plaintext, context);
  }

  const keyIds = Object.freeze([...keys.keys()]);
  return Object.freeze({ currentKeyId, keyIds, seal, open, keyIdOf, isCurrent, reseal });
}
