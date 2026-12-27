/**
 * Leer las partes de un archivo zip que está entero en memoria: el índice (el directorio central)
 * y el contenido de una parte, descomprimido de a pedazos. Es lo que necesita el lector de libros
 * de Excel (`workbook.ts`): un libro es un zip de partes XML.
 *
 * Lo que se acepta es lo que escribe una planilla, y nada más: sin zip64 (un libro de más de 4 GB
 * no se lee en memoria de todos modos), sin cifrado, en un solo disco, guardado tal cual o con
 * deflate. Todo lo demás se rechaza con un mensaje que lo dice, nunca se adivina.
 *
 * Un zip puede decir que una parte pesa poco y descomprimir gigabytes (una "bomba"). Por eso:
 * - El tamaño de cada parte sale del índice, se compara con un tope antes de empezar y se vuelve a
 *   contar mientras se descomprime: si lo que sale pasa lo que dijo el índice o el tope, se corta.
 * - Lo comprimido se empuja de a `INFLATE_INPUT_BYTES`. Cada empuje entrega de una vez todo lo que
 *   descomprime (así trabaja `fflate`), y deflate no da más de unas mil veces lo que entra: lo más
 *   que se tiene en memoria de un empuje son unos pocos megabytes, nunca el tamaño declarado.
 * - Al final se revisa el CRC-32 de la parte: un archivo dañado no da una tabla equivocada.
 */
import { Inflate } from "fflate";

/** Cuánto de lo comprimido se descomprime de una vez. Ver arriba. */
export const INFLATE_INPUT_BYTES = 4 * 1024;
/** Cuánto entrega de una vez una parte guardada sin comprimir. */
const STORED_PIECE_BYTES = 64 * 1024;
/** Lo más largo que es el final del índice: 22 bytes y un comentario de hasta 65535. */
const MAX_END_RECORD_BYTES = 22 + 0xffff;
/** Las partes de un zip que se leen, como mucho. Un libro trae decenas. */
export const MAX_ZIP_ENTRIES = 10_000;

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

const STORED = 0;
const DEFLATED = 8;

/** Por qué no se pudo leer el zip. Quien lo usa lo pasa a su propio error. */
export type ZipProblem =
  /** No es un zip. */
  | "not_zip"
  /** Es un zip, pero de una forma que este lector no lee (zip64, cifrado, varios discos...). */
  | "unsupported"
  /** Es un zip dañado: sus datos no cuadran con lo que dice su índice. */
  | "damaged"
  /** Una parte pesa, descomprimida, más que el tope. */
  | "too_large";

export class ZipError extends Error {
  constructor(
    readonly problem: ZipProblem,
    readonly detail: string,
  ) {
    super(`zip: ${problem}: ${detail}`);
    this.name = "ZipError";
  }
}

/** Una parte del zip, como la describe su índice. */
export interface ZipEntry {
  /** El nombre tal como viene, con `/` entre carpetas. */
  readonly name: string;
  readonly method: typeof STORED | typeof DEFLATED;
  readonly compressedSize: number;
  /** Lo que pesa descomprimida, según el índice. */
  readonly size: number;
  readonly crc: number;
  /** Dónde empiezan sus datos dentro del archivo. */
  readonly dataStart: number;
}

function u16(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function u32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16)) +
    (bytes[at + 3] ?? 0) * 0x1000000
  );
}

/** Dónde empieza el final del índice, buscándolo desde atrás. */
function endRecordAt(bytes: Uint8Array): number {
  const last = bytes.byteLength - 22;
  const first = Math.max(0, bytes.byteLength - MAX_END_RECORD_BYTES);
  for (let at = last; at >= first; at -= 1) {
    if (u32(bytes, at) !== END_OF_CENTRAL_DIRECTORY) continue;
    // El comentario tiene que llegar justo al final: si no, la firma era parte de otra cosa.
    if (at + 22 + u16(bytes, at + 20) === bytes.byteLength) return at;
  }
  throw new ZipError("not_zip", "there is no end of central directory");
}

const NAME_UTF8 = 1 << 11;
const ENCRYPTED = 1;

/** El nombre de una parte: en UTF-8 si lo dice su marca; si no, cada byte es un carácter. */
function nameOf(bytes: Uint8Array, flags: number): string {
  if (flags & NAME_UTF8) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new ZipError("damaged", "a name is not valid UTF-8");
    }
  }
  return String.fromCharCode(...bytes);
}

/**
 * Las partes del zip, por su nombre en minúsculas (los nombres de las partes de un libro no
 * distinguen mayúsculas). Dos partes con el mismo nombre son un zip que no se lee: cuál vale
 * dependería del lector.
 */
export function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  if (bytes.byteLength < 22) throw new ZipError("not_zip", "it is shorter than an empty zip");
  const end = endRecordAt(bytes);
  const disk = u16(bytes, end + 4);
  const directoryDisk = u16(bytes, end + 6);
  const onDisk = u16(bytes, end + 8);
  const count = u16(bytes, end + 10);
  const directorySize = u32(bytes, end + 12);
  const directoryStart = u32(bytes, end + 16);
  if (
    count === 0xffff ||
    directorySize === 0xffffffff ||
    directoryStart === 0xffffffff ||
    (end >= 20 && u32(bytes, end - 20) === ZIP64_END_LOCATOR)
  ) {
    throw new ZipError("unsupported", "it is a zip64 archive");
  }
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== count) {
    throw new ZipError("unsupported", "it spans more than one disk");
  }
  if (count > MAX_ZIP_ENTRIES) {
    throw new ZipError("unsupported", `it has more than ${MAX_ZIP_ENTRIES} parts`);
  }
  if (directoryStart + directorySize > end) {
    throw new ZipError("damaged", "the central directory is outside the file");
  }

  const entries = new Map<string, ZipEntry>();
  let at = directoryStart;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || u32(bytes, at) !== CENTRAL_DIRECTORY_ENTRY) {
      throw new ZipError("damaged", "an entry of the central directory is not where it should be");
    }
    const flags = u16(bytes, at + 8);
    const method = u16(bytes, at + 10);
    const crc = u32(bytes, at + 16) >>> 0;
    const compressedSize = u32(bytes, at + 20);
    const size = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const startDisk = u16(bytes, at + 34);
    const localStart = u32(bytes, at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end) throw new ZipError("damaged", "an entry of the central directory is cut");
    const name = nameOf(bytes.subarray(at + 46, at + 46 + nameLength), flags);
    at = next;

    if (flags & ENCRYPTED) throw new ZipError("unsupported", "a part is encrypted");
    if (
      compressedSize === 0xffffffff ||
      size === 0xffffffff ||
      localStart === 0xffffffff ||
      startDisk === 0xffff
    ) {
      throw new ZipError("unsupported", "a part uses zip64 sizes");
    }
    if (method !== STORED && method !== DEFLATED) {
      throw new ZipError("unsupported", `a part is compressed with method ${method}`);
    }
    if (method === STORED && compressedSize !== size) {
      throw new ZipError("damaged", "a stored part has two different sizes");
    }
    // Los datos empiezan después de la cabecera local, que tiene sus propios largos.
    if (localStart + 30 > directoryStart || u32(bytes, localStart) !== LOCAL_FILE_HEADER) {
      throw new ZipError("damaged", "a part is not where the central directory says");
    }
    const dataStart = localStart + 30 + u16(bytes, localStart + 26) + u16(bytes, localStart + 28);
    if (dataStart + compressedSize > directoryStart) {
      throw new ZipError("damaged", "a part goes past the start of the central directory");
    }
    const key = name.toLowerCase();
    if (entries.has(key)) throw new ZipError("damaged", "two parts have the same name");
    entries.set(key, { name, method, compressedSize, size, crc, dataStart });
  }
  return entries;
}

// ── CRC-32 ─────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Suma `bytes` a un CRC-32 en curso. Se empieza con `0`. */
export function crc32(crc: number, bytes: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ── El contenido de una parte ──────────────────────────────────────────────────────────

/**
 * El contenido de una parte, descomprimido, de a pedazos. Lo que sale se cuenta: si pasa lo que
 * dice el índice o `maxBytes`, se corta con `damaged` o `too_large`. Al terminar revisa que haya
 * salido justo lo que dice el índice y que el CRC-32 coincida.
 */
export function* entryContent(
  bytes: Uint8Array,
  entry: ZipEntry,
  maxBytes: number,
): Generator<Uint8Array> {
  if (entry.size > maxBytes) {
    throw new ZipError("too_large", `the part "${entry.name}" is larger than ${maxBytes} bytes`);
  }
  const data = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
  let crc = 0;
  let total = 0;
  if (entry.method === STORED) {
    for (let from = 0; from < data.byteLength; from += STORED_PIECE_BYTES) {
      const piece = data.subarray(from, from + STORED_PIECE_BYTES);
      crc = crc32(crc, piece);
      yield piece;
    }
    total = data.byteLength;
  } else {
    let out: Uint8Array[] = [];
    let ended = false;
    const inflater = new Inflate((chunk, final) => {
      out.push(chunk);
      if (final) ended = true;
    });
    for (let from = 0; ; from += INFLATE_INPUT_BYTES) {
      const last = from + INFLATE_INPUT_BYTES >= data.byteLength;
      try {
        inflater.push(data.subarray(from, from + INFLATE_INPUT_BYTES), last);
      } catch (cause) {
        throw new ZipError(
          "damaged",
          `the part "${entry.name}" does not inflate: ${String(cause)}`,
        );
      }
      const ready = out;
      out = [];
      for (const chunk of ready) {
        if (chunk.byteLength === 0) continue;
        total += chunk.byteLength;
        if (total > entry.size) {
          throw new ZipError("damaged", `the part "${entry.name}" is larger than its index says`);
        }
        crc = crc32(crc, chunk);
        yield chunk;
      }
      if (last) break;
    }
    if (!ended) throw new ZipError("damaged", `the part "${entry.name}" ends too soon`);
  }
  if (total !== entry.size) {
    throw new ZipError("damaged", `the part "${entry.name}" is not the size its index says`);
  }
  if (crc !== entry.crc) {
    throw new ZipError("damaged", `the part "${entry.name}" does not match its checksum`);
  }
}
