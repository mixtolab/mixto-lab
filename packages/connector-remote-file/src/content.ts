/**
 * A file that lives outside, seen as the content of an upload (`UploadedContent`): that way the
 * same reading as an uploaded file reads it, without a copy.
 *
 * Each time the content is asked for it is downloaded again. The text reading walks it twice when
 * it has to infer the types (once to look at them, another to deliver the rows), and between one
 * download and the other the file may change. That is why all the downloads of a read have to give
 * the same bytes, and that is checked before delivering them:
 *
 * - The file is looked at in blocks of `BLOCK_BYTES`, and of each block its fingerprint (SHA-256)
 *   is kept. The first download that reaches a block sets its fingerprint, and also where the file
 *   ends if it reaches the end.
 * - A download that goes through a block that already has a fingerprint holds it until it has it
 *   whole, compares it and only then delivers it. If it does not match, if it brings more than the
 *   file had or if it ends earlier, it fails with `unavailable` without delivering that block.
 *
 * That way what the reading receives is always what the first download had, even if the second is
 * cut before the end (when it already has the requested rows). Whoever loads receives the error and
 * the previous table is left whole (the load swaps the table only if it finishes, ADR 0091): a
 * table with the types of one file and the rows of another is never left.
 */
import { createHash } from "node:crypto";
import { SourceError, type UploadedContent } from "@mixto/connectors";
import type { Download } from "./provider";

/** The size of a block: the most a download holds before delivering. */
export const BLOCK_BYTES = 256 * 1024;

function changed(): SourceError {
  return new SourceError("unavailable", "The file changed while it was being read", {
    sourceMessage: "two downloads of the file during the same read were not the same: try again",
  });
}

export interface RemoteContent extends UploadedContent {
  /** How many downloads were requested, for tests. */
  readonly downloads: number;
}

function digestOf(parts: readonly Uint8Array[]): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
}

/**
 * The file as content. `name` is the file name (never the address: it may be a secret) and
 * `download` downloads it whole, once per call.
 */
export function remoteContent(name: string, download: () => Promise<Download>): RemoteContent {
  /** The fingerprint of each block, as seen by the first download that closed it. */
  const blocks: (string | undefined)[] = [];
  /** How many blocks the file has, if a download reached the end. */
  let blockCount: number | null = null;
  let size = 0;
  let downloads = 0;

  return {
    name,
    get size() {
      return size;
    },
    get downloads() {
      return downloads;
    },
    async *stream() {
      downloads += 1;
      const opened = await download();
      if (blockCount === null && opened.size !== null) size = opened.size;
      let index = 0;
      let bytes = 0;
      // The block being gathered: its pieces, how many bytes it has and whether it already had a
      // fingerprint when starting it (then it is held until compared; if not, each piece goes out
      // on arriving).
      let held: Uint8Array[] = [];
      let heldBytes = 0;
      let checked = false;
      /** Closes the block: sets its fingerprint or compares it. It throws if the file changed. */
      const close = (): Uint8Array[] => {
        const digest = digestOf(held);
        const known = blocks[index];
        if (known === undefined) blocks[index] = digest;
        else if (known !== digest) throw changed();
        const out = held;
        held = [];
        heldBytes = 0;
        index += 1;
        return out;
      };
      for await (const chunk of opened.body) {
        bytes += chunk.byteLength;
        let rest = chunk;
        while (rest.byteLength > 0) {
          if (heldBytes === 0) {
            // One block more than the file had: it grew between one download and another.
            if (blockCount !== null && index >= blockCount) throw changed();
            checked = blocks[index] !== undefined;
          }
          const room = BLOCK_BYTES - heldBytes;
          const piece = rest.byteLength <= room ? rest : rest.subarray(0, room);
          rest = rest.byteLength <= room ? new Uint8Array(0) : rest.subarray(room);
          held.push(piece);
          heldBytes += piece.byteLength;
          if (!checked) yield piece;
          if (heldBytes === BLOCK_BYTES) {
            const out = close();
            if (checked) yield* out;
          }
        }
      }
      // The end: what is left is the last block, shorter.
      if (heldBytes > 0) {
        const out = close();
        if (checked) yield* out;
      }
      if (blockCount === null) {
        blockCount = index;
        size = bytes;
      } else if (index !== blockCount) {
        // It ended earlier: the file shrank.
        throw changed();
      }
    },
  };
}
