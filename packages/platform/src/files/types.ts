/**
 * Contract of the file store. Every implementation (disk, S3 and those that come later) meets the
 * same and proves it by passing the conformance suite of `@mixto/platform/testing`.
 *
 * The keys form a tree of folders and files with rules that hold the same on any file system and on
 * any service:
 * - Only lowercase, digits, `_` and `-`, separated by `/`. That way no key collides with another on
 *   a disk that does not distinguish capitals.
 * - The last segment is the file name and carries at least one dot (`report.csv`); folders carry no
 *   dots. That way a key is never both a file and a folder.
 * - Nothing starts with a dot or with `/`, there are no empty segments or `..`: a key cannot get
 *   out of its store.
 * - Up to 512 characters, 16 segments and 128 characters per segment (disks usually accept up to
 *   255 per name).
 *
 * Whoever stores something of a workspace puts the workspace in the key.
 */
import { AppError } from "@mixto/core";

export interface FileInfo {
  key: string;
  /** Size in bytes. */
  size: number;
}

export interface FileStore {
  /** Stores or replaces the file. Whoever reads never sees a half-written file. */
  put(key: string, body: Uint8Array): Promise<void>;
  /** The content of the file, or `undefined` if it does not exist. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Deletes the file. Deleting one that does not exist is not an error. */
  delete(key: string): Promise<void>;
  /**
   * The files inside a folder and its subfolders, ordered by key. The folder goes with `/` at the
   * end (`exports/`); empty lists the whole store.
   */
  list(folder?: string): Promise<FileInfo[]>;
  /**
   * Deletes the leftovers of interrupted writes (a process that crashed in the middle of `put`)
   * older than `before`, and says how many it deleted. Only the stores that can leave leftovers
   * have it: disk does; S3 does not, because each file is uploaded in one go.
   */
  prune?(before: Date): Promise<number>;
}

export const MAX_FILE_KEY_LENGTH = 512;
export const MAX_FILE_KEY_SEGMENTS = 16;
export const MAX_FILE_KEY_SEGMENT_LENGTH = 128;

const FOLDER = /^[a-z0-9][a-z0-9_-]*$/;
const FILE = /^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)+$/;

function invalid(reason: string, message: string): AppError {
  return new AppError("validation_failed", message, { details: { reason } });
}

export function isFileKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_FILE_KEY_LENGTH) return false;
  const segments = key.split("/");
  if (segments.length > MAX_FILE_KEY_SEGMENTS) return false;
  if (segments.some((s) => s.length > MAX_FILE_KEY_SEGMENT_LENGTH)) return false;
  const name = segments.pop() ?? "";
  return FILE.test(name) && segments.every((s) => FOLDER.test(s));
}

export function assertFileKey(key: string): void {
  if (!isFileKey(key)) {
    throw invalid(
      "invalid_file_key",
      "File key must be lowercase folders and a file name with an extension, like reports/2030/summary.csv",
    );
  }
}

/** Validates the folder of `list` and returns it normalized ("" or ending in `/`). */
export function assertFolder(folder: string | undefined): string {
  const value = folder ?? "";
  if (value === "") return "";
  const segments = value.split("/");
  const last = segments.pop();
  const ok =
    last === "" &&
    value.length <= MAX_FILE_KEY_LENGTH &&
    segments.length < MAX_FILE_KEY_SEGMENTS &&
    segments.every((s) => FOLDER.test(s) && s.length <= MAX_FILE_KEY_SEGMENT_LENGTH);
  if (!ok) {
    throw invalid(
      "invalid_file_folder",
      "Folder must be empty or lowercase folders ending with a slash, like reports/2030/",
    );
  }
  return value;
}
