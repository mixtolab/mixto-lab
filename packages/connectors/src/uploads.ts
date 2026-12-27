/**
 * Lo que sube una persona (ADR 0100): qué extensión tiene un archivo, qué dice de ella
 * el conector en `resource.upload` (si es texto y en qué codificaciones) y cómo decide la
 * plataforma que el comienzo de un archivo es texto.
 *
 * La misma regla la usan la plataforma, al completar una subida, y la suite de conformidad, para
 * comprobar que lo que sube la fuente de prueba calza con lo declarado. Por eso vive aquí, una
 * sola vez, y no en la app.
 */
import type { UploadDeclaration } from "./manifest";

/**
 * Las codificaciones de texto que la plataforma conoce: las del estándar de codificación de la web
 * (WHATWG Encoding), con su nombre, que es lo que lee el decodificador de texto de la plataforma.
 * Falta solo `replacement`, que no lee nada. Un conector declara las suyas con estos nombres, no
 * con otro nombre de la misma codificación (`latin1`, `utf8`).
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
 * El problema de una codificación que no está en `TEXT_ENCODINGS`, para el mensaje del
 * manifiesto. Si es otro nombre de una que sí está, dice cuál escribir.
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
 * La extensión de un nombre de archivo: lo que sigue al último punto, en minúsculas. Un nombre
 * sin punto no tiene extensión (`""`). Es la que se compara con `resource.upload.extensions`.
 */
export function uploadExtensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  return at < 0 ? "" : name.slice(at + 1).toLowerCase();
}

/**
 * Qué es un archivo subido para su conector:
 * - `text: true`: el conector lo declara texto. La plataforma revisa que el comienzo lo sea en
 *   alguna de sus codificaciones (`looksLikeText`) antes de guardarlo.
 * - `text: false`: el conector lo acepta y no lo declara texto (un libro de cálculo, que es un
 *   zip). La plataforma no revisa si es texto: lo que trae queda a cargo del conector.
 */
export type UploadKind =
  | { readonly text: true; readonly encodings: readonly TextEncoding[] }
  | { readonly text: false };

/**
 * Qué es, según lo que declara el conector, un archivo con este nombre. `undefined` si el
 * conector no acepta su extensión.
 */
export function uploadKindOf(upload: UploadDeclaration, name: string): UploadKind | undefined {
  const extension = uploadExtensionOf(name);
  if (!upload.extensions.includes(extension)) return undefined;
  const declared = upload.text.find((entry) => entry.extension === extension);
  return declared === undefined ? { text: false } : { text: true, encodings: declared.encodings };
}

// ── Si el comienzo es texto (ADR 0079) ──────────────────────────────────────

/** Cuánto del comienzo se mira. Lo que sigue lo revisa el conector al leer. */
export const TEXT_SNIFF_BYTES = 8 * 1024;

/**
 * Caracteres de control que ningún texto lleva: U+0000 a U+0008, U+000E a U+0019 y U+001C a
 * U+001F. Quedan permitidos tab, LF, VT, FF, CR, SUB (U+001A, fin de archivo de DOS) y ESC.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: justo lo que se busca
const FORBIDDEN_CONTROLS = /[\u0000-\u0008\u000E-\u0019\u001C-\u001F]/;

/**
 * Si estos bytes, el comienzo de un archivo, son texto en alguna de estas codificaciones. Al
 * completar una subida todavía no se sabe con cuál se leerá: se elige después, en la vista
 * previa. Por eso basta con que una sirva. Un carácter de varios bytes cortado al final de lo que
 * se mira no cuenta como inválido (la lectura es "en continuo"). Una codificación que el
 * decodificador no conoce no sirve, y se pasa a la siguiente.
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

/** Junta, de los trozos en orden, el comienzo que se va a mirar (a lo más `TEXT_SNIFF_BYTES`). */
export class HeadCollector {
  private readonly chunks: Uint8Array[] = [];
  private length = 0;

  /** Cuántos bytes más hacen falta. */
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
