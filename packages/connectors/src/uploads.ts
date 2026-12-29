/**
 * What a person uploads (ADR 0100): what extension a file has, what the connector says about it in
 * `resource.upload` (whether it is text and in which encodings) and how the platform decides that
 * the beginning of a file is text.
 *
 * The same rule is used by the platform, on completing an upload, and by the conformance suite, to
 * check that what the test source uploads matches what was declared. That is why it lives here,
 * only once, and not in the app.
 */
import type { UploadDeclaration } from "./manifest";

/**
 * The text encodings the platform knows: those of the web encoding standard (WHATWG Encoding), with
 * their name, which is what the platform's text decoder reads. Only `replacement` is missing, which
 * reads nothing. A connector declares its own with these names, not with another name of the same
 * encoding (`latin1`, `utf8`).
 */
export const TEXT_ENCODINGS = [
  "utf-8",
  "ibm866",
  "iso-8859-2",
  "iso-8859-3",
  "iso-8859-4",
  "iso-8859-5",
  "iso-8859-6",
  "iso-8859-7",
  "iso-8859-8",
  "iso-8859-8-i",
  "iso-8859-10",
  "iso-8859-13",
  "iso-8859-14",
  "iso-8859-15",
  "iso-8859-16",
  "koi8-r",
  "koi8-u",
  "macintosh",
  "windows-874",
  "windows-1250",
  "windows-1251",
  "windows-1252",
  "windows-1253",
  "windows-1254",
  "windows-1255",
  "windows-1256",
  "windows-1257",
  "windows-1258",
  "x-mac-cyrillic",
  "gbk",
  "gb18030",
  "big5",
  "euc-jp",
  "iso-2022-jp",
  "shift_jis",
  "euc-kr",
  "utf-16be",
  "utf-16le",
  "x-user-defined",
] as const;
export type TextEncoding = (typeof TEXT_ENCODINGS)[number];

export function isTextEncoding(value: unknown): value is TextEncoding {
  return typeof value === "string" && (TEXT_ENCODINGS as readonly string[]).includes(value);
}

/**
 * The problem of an encoding that is not in `TEXT_ENCODINGS`, for the manifest message. If it is
 * another name of one that is, it says which to write.
 */
export function unknownEncodingProblem(name: string): string {
  let canonical: string | undefined;
  try {
    canonical = new TextDecoder(name).encoding;
  } catch {
    canonical = undefined;
  }
  return canonical !== undefined && isTextEncoding(canonical) && canonical !== name
    ? `"${name}" is another name for "${canonical}": write "${canonical}"`
    : `"${name}" is not an encoding the platform knows (see TEXT_ENCODINGS)`;
}

/**
 * The extension of a file name: what follows the last dot, in lowercase. A name without a dot has
 * no extension (`""`). It is the one compared with `resource.upload.extensions`.
 */
export function uploadExtensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  return at < 0 ? "" : name.slice(at + 1).toLowerCase();
}

/**
 * What an uploaded file is for its connector:
 * - `text: true`: the connector declares it text. The platform checks that the beginning is so in
 *   some of its encodings (`looksLikeText`) before storing it.
 * - `text: false`: the connector accepts it and does not declare it text (a workbook, which is a
 *   zip). The platform does not check whether it is text: what it brings is the connector's charge.
 */
export type UploadKind =
  | { readonly text: true; readonly encodings: readonly TextEncoding[] }
  | { readonly text: false };

/**
 * What a file with this name is, according to what the connector declares. `undefined` if the
 * connector does not accept its extension.
 */
export function uploadKindOf(upload: UploadDeclaration, name: string): UploadKind | undefined {
  const extension = uploadExtensionOf(name);
  if (!upload.extensions.includes(extension)) return undefined;
  const declared = upload.text.find((entry) => entry.extension === extension);
  return declared === undefined ? { text: false } : { text: true, encodings: declared.encodings };
}

// ── Whether the beginning is text (ADR 0079) ──────────────────────────────────────

/** How much of the beginning is looked at. What follows is checked by the connector on reading. */
export const TEXT_SNIFF_BYTES = 8 * 1024;

/**
 * Control characters no text carries: U+0000 to U+0008, U+000E to U+0019 and U+001C to U+001F. Tab,
 * LF, VT, FF, CR, SUB (U+001A, DOS end of file) and ESC stay allowed.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: exactly what is looked for
const FORBIDDEN_CONTROLS = /[\u0000-\u0008\u000E-\u0019\u001C-\u001F]/;

/**
 * Whether these bytes, the beginning of a file, are text in some of these encodings. On completing
 * an upload it is not yet known with which one it will be read: it is chosen later, in the preview.
 * That is why it is enough for one to work. A multi-byte character cut at the end of what is looked
 * at does not count as invalid (the reading is "streaming"). An encoding the decoder does not know
 * is no good, and the next one is tried.
 */
export function looksLikeText(head: Uint8Array, encodings: readonly string[]): boolean {
  for (const encoding of encodings) {
    let decoded: string;
    try {
      decoded = new TextDecoder(encoding, { fatal: true }).decode(head, { stream: true });
    } catch {
      continue;
    }
    if (!FORBIDDEN_CONTROLS.test(decoded)) return true;
  }
  return false;
}

/**
 * Gathers, from the chunks in order, the beginning that is going to be looked at (at most
 * `TEXT_SNIFF_BYTES`).
 */
export class HeadCollector {
  private readonly chunks: Uint8Array[] = [];
  private length = 0;

  /** How many more bytes are needed. */
  get missing(): number {
    return TEXT_SNIFF_BYTES - this.length;
  }

  add(bytes: Uint8Array): void {
    if (this.missing <= 0) return;
    const piece = bytes.subarray(0, this.missing);
    this.chunks.push(piece);
    this.length += piece.byteLength;
  }

  head(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out;
  }
}
