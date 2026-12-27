/**
 * Cifrado de secretos guardados (contraseñas de conexiones, llaves de servicios). Lo que se
 * guarda en la base es un texto sellado: quien lea la base no puede leer el secreto, y un texto
 * alterado o movido de lugar se rechaza al abrirlo.
 *
 * - AES-256-GCM, con un número al azar de 96 bits por cada sellado.
 * - La llave maestra viene de la configuración. Cada llave tiene un identificador que viaja en
 *   el texto sellado: así conviven la llave de hoy y las anteriores mientras se rota.
 * - De la llave maestra se deriva una llave por uso (HKDF-SHA256). La llave maestra nunca
 *   cifra directo, y dos usos distintos no comparten llave.
 * - Cada sellado va atado a un contexto (qué es y de quién): un texto sellado copiado a otra
 *   fila u otro campo no abre.
 *
 * Formato: `mxs1.<llave>.<número>.<datos>`, con el número y los datos en base64url sin relleno.
 * Los datos son el texto cifrado seguido de la marca de autenticidad de 128 bits. El formato
 * queda fijo: cambiarlo exige un prefijo nuevo y seguir abriendo el anterior.
 */
import { AppError } from "./errors";

/** La llave ya lista para cifrar, con el tipo que le dé el entorno donde corra. */
type WorkingKey = Awaited<ReturnType<typeof crypto.subtle.deriveKey>>;

const FORMAT = "mxs1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PURPOSE = /^[a-z0-9][a-z0-9._/-]{0,63}$/;
const DERIVATION_LABEL = "mixto/secret-box/v1:";
/** Tope del texto en claro. Esto es para secretos, no para archivos. */
export const SECRET_MAX_BYTES = 1024 * 1024;
const CONTEXT_MAX_LENGTH = 512;
/** Una llave al azar de 32 bytes tiene muchos valores distintos; un relleno de ejemplo, pocos. */
const MIN_DISTINCT_BYTES = 8;

// ── Llaves ──────────────────────────────────────────────────────────────────────────────

export interface SecretKey {
  readonly id: string;
  readonly material: Uint8Array;
}

/** La llave que sella y las que solo abren lo ya guardado. */
export interface SecretKeyring {
  readonly current: SecretKey;
  readonly readOnly: readonly SecretKey[];
}

export interface SecretKeyProblem {
  /** Cuál de los dos textos tiene el problema. */
  source: "current" | "readOnly";
  problem: string;
}

export type SecretKeyringResult =
  | { ok: true; keyring: SecretKeyring }
  | { ok: false; problems: SecretKeyProblem[] };

const HOW_TO_GENERATE = "generate one with: openssl rand -base64 32";

function bytesFromBase64(text: string): Uint8Array | null {
  // Acepta base64 corriente o base64url, con o sin relleno.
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

/** Decodifica base64url estricto: sin relleno y con una sola forma de escribir cada valor. */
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

/** Lee una llave escrita como `identificador:base64`. Nunca devuelve la llave en el problema. */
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
 * Lee las llaves de la configuración: `current` es `identificador:base64` y `readOnly` una
 * lista separada por comas con la misma forma. Devuelve los problemas sin lanzar, para que el
 * arranque los nombre todos juntos. Ningún problema incluye el valor de una llave.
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

/** Como `readSecretKeyring`, pero lanza. Para quien ya validó la configuración al arrancar. */
export function secretKeyringFrom(current: string, readOnly?: string): SecretKeyring {
  const result = readSecretKeyring(current, readOnly);
  if (result.ok) return result.keyring;
  const lines = result.problems.map((p) => `${p.source} ${p.problem}`).join("; ");
  throw new AppError("config_invalid", `Invalid secret keys: ${lines}`, {
    details: { problems: result.problems },
  });
}

// ── Errores ─────────────────────────────────────────────────────────────────────────────

/**
 * Por qué no abrió un texto sellado. Va en `details.reason` del error.
 * - `malformed`: no tiene la forma de un texto sellado.
 * - `unknown_key`: lo selló una llave que esta instalación no tiene configurada.
 * - `rejected`: la comprobación de autenticidad falló: fue alterado, se pide con otro contexto
 *   o la llave configurada con ese identificador no es la que lo selló.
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

/** El error nunca lleva el texto sellado ni el secreto: solo el motivo y, si sirve, la llave. */
function secretError(reason: SecretErrorReason, message: string, keyId?: string): AppError {
  return new AppError("internal", message, {
    details: { kind: "secret", reason, ...(keyId === undefined ? {} : { keyId }) },
  });
}

// ── Sellar y abrir ──────────────────────────────────────────────────────────────────────

export interface SecretBox {
  /** Identificador de la llave con la que se sella hoy. */
  readonly currentKeyId: string;
  /** Las llaves que esta caja sabe abrir: la de hoy y las que solo abren, en ese orden. */
  readonly keyIds: readonly string[];
  /**
   * Sella un secreto. `context` dice qué es y de quién (por ejemplo espacio, registro y campo):
   * hay que dar el mismo al abrir. No es secreto, pero tiene que ser estable.
   */
  seal(plaintext: string, context: string): Promise<string>;
  /** Abre un texto sellado. Lanza un error con su motivo (`secretErrorReason`). */
  open(sealed: string, context: string): Promise<string>;
  /** Identificador de la llave que selló este texto. Lanza `malformed` si no es un sellado. */
  keyIdOf(sealed: string): string;
  /** Verdadero si lo selló la llave de hoy: no hace falta volver a sellarlo. */
  isCurrent(sealed: string): boolean;
  /**
   * Para rotar: abre con la llave que lo selló y vuelve a sellar con la de hoy. Si ya está con
   * la de hoy, lo devuelve igual después de comprobar que abre.
   */
  reseal(sealed: string, context: string): Promise<string>;
}

export interface SecretBoxOptions {
  keyring: SecretKeyring;
  /**
   * Para qué se usa esta caja, por ejemplo `stored-secrets`. Cada uso deriva su propia llave:
   * lo sellado para un uso no abre en otro.
   */
  purpose: string;
}

interface Parsed {
  keyId: string;
  nonce: Uint8Array<ArrayBuffer>;
  data: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();
// `ignoreBOM` hace que la marca de orden de bytes, si el secreto empieza con una, vuelva tal
// cual: sin eso se perdería al abrir y el secreto saldría distinto de como entró.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Dice si un texto se puede pasar a bytes sin perder nada. Un texto con medio par suelto (la
 * mitad de un carácter de dos piezas) no se puede: al pasarlo a bytes esa mitad se cambia por
 * otro carácter, y dos textos distintos quedarían iguales.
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

/** Dice si un texto tiene la forma de un secreto sellado. No comprueba que abra. */
export function isSealedSecret(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    parse(value);
    return true;
  } catch {
    return false;
  }
}

/** Lo que se autentica junto con el texto: formato, llave y contexto. */
function additionalData(keyId: string, context: string): Uint8Array<ArrayBuffer> {
  return owned(encoder.encode(`${FORMAT}.${keyId}.${context}`));
}

function assertContext(context: string): void {
  if (typeof context !== "string" || context === "" || context.length > CONTEXT_MAX_LENGTH) {
    throw new AppError("internal", "A secret needs a context between 1 and 512 characters");
  }
  // Dos contextos distintos no pueden terminar siendo los mismos bytes.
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

  /** Llave de este uso, derivada de la maestra. No se puede sacar del proceso de cifrado. */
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
    // Lo que se abre tiene que ser exactamente lo que se selló.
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
