/**
 * Reading the parts of a zip file that is whole in memory: the index (the central directory) and
 * the content of a part, decompressed in pieces. It is what the Excel workbook reader needs
 * (`workbook.ts`): a workbook is a zip of XML parts.
 *
 * What is accepted is what a spreadsheet writes, and nothing more: no zip64 (a workbook of more
 * than 4 GB is not read into memory anyway), no encryption, on a single disk, stored as is or with
 * deflate. Everything else is rejected with a message that says it, never guessed.
 *
 * A zip may say a part weighs little and decompress gigabytes (a "bomb"). That is why:
 * - The size of each part comes from the index, is compared with a cap before starting and is
 *   counted again while decompressing: if what comes out goes past what the index said or the cap,
 *   it is cut.
 * - The compressed is pushed `INFLATE_INPUT_BYTES` at a time. Each push delivers at once all it
 *   decompresses (that is how `fflate` works), and deflate gives no more than about a thousand
 *   times what goes in: the most held in memory of a push is a few megabytes, never the declared
 *   size.
 * - At the end the CRC-32 of the part is checked: a damaged file does not give a wrong table.
 */
import { Inflate } from "fflate";

/** How much of the compressed is decompressed at once. See above. */
export const INFLATE_INPUT_BYTES = 4 * 1024;
/** How much a part stored without compression delivers at once. */
const STORED_PIECE_BYTES = 64 * 1024;
/** The longest the end of the index is: 22 bytes and a comment of up to 65535. */
const MAX_END_RECORD_BYTES = 22 + 0xffff;
/** The parts of a zip that are read, at most. A workbook brings dozens. */
export const MAX_ZIP_ENTRIES = 10_000;

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

const STORED = 0;
const DEFLATED = 8;

/** Why the zip could not be read. Whoever uses it passes it to their own error. */
export type ZipProblem =
  /** It is not a zip. */
  | "not_zip"
  /** It is a zip, but in a way this reader does not read (zip64, encrypted, multiple disks...). */
  | "unsupported"
  /** It is a damaged zip: its data does not add up with what its index says. */
  | "damaged"
  /** A part weighs, decompressed, more than the cap. */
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

/** A part of the zip, as its index describes it. */
export interface ZipEntry {
  /** The name as it comes, with `/` between folders. */
  readonly name: string;
  readonly method: typeof STORED | typeof DEFLATED;
  readonly compressedSize: number;
  /** What it weighs decompressed, according to the index. */
  readonly size: number;
  readonly crc: number;
  /** Where its data starts inside the file. */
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

/** Where the end of the index starts, looking for it from the back. */
function endRecordAt(bytes: Uint8Array): number {
  const last = bytes.byteLength - 22;
  const first = Math.max(0, bytes.byteLength - MAX_END_RECORD_BYTES);
  for (let at = last; at >= first; at -= 1) {
    if (u32(bytes, at) !== END_OF_CENTRAL_DIRECTORY) continue;
    // The comment has to reach right to the end: if not, the signature was part of something else.
    if (at + 22 + u16(bytes, at + 20) === bytes.byteLength) return at;
  }
  throw new ZipError("not_zip", "there is no end of central directory");
}

const NAME_UTF8 = 1 << 11;
const ENCRYPTED = 1;

/** The name of a part: in UTF-8 if its mark says so; if not, each byte is a character. */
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
 * The parts of the zip, by their name in lowercase (the names of the parts of a workbook are case
 * insensitive). Two parts with the same name are a zip that is not read: which one holds would
 * depend on the reader.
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
    // The data starts after the local header, which has its own lengths.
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

/** Adds `bytes` to a CRC-32 in progress. It starts with `0`. */
export function crc32(crc: number, bytes: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ── The content of a part ──────────────────────────────────────────────────────────

/**
 * The content of a part, decompressed, in pieces. What comes out is counted: if it goes past what
 * the index says or `maxBytes`, it is cut with `damaged` or `too_large`. On finishing it checks
 * that exactly what the index says came out and that the CRC-32 matches.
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
