/**
 * Gathers into a single block a body that arrives in chunks, without going over a cap.
 *
 * It copies each chunk on receiving it and keeps none. Keeping them (`chunks.push`) only bounds the
 * bytes, not the memory: the size of each chunk is chosen by the sender, and each one costs
 * hundreds of bytes even if it brings a single one, so a few MiB one byte at a time take up more
 * than a GiB (ADR 0222). The same happens when adding text chunk by chunk.
 *
 * The block grows to double, so copying costs the same as the total, and it never reserves more
 * than the cap.
 */

/** What is reserved with the first chunk, so as not to grow many times in an ordinary body. */
const FIRST_BLOCK_BYTES = 64 * 1024;

export class ByteCollector {
  private block = new Uint8Array(0);
  private length = 0;

  constructor(private readonly maxBytes: number) {}

  /** How many bytes it has. */
  get size(): number {
    return this.length;
  }

  /**
   * Copies the chunk. If with it it does not fit in the cap, it copies nothing and answers `false`.
   * It asks whether it fits (`<=`) and not whether it went over: with a cap that is not a number
   * nothing fits.
   */
  add(chunk: Uint8Array): boolean {
    const needed = this.length + chunk.byteLength;
    if (!(needed <= this.maxBytes)) return false;
    if (needed > this.block.length) {
      const wanted = Math.max(needed, this.block.length * 2, FIRST_BLOCK_BYTES);
      const grown = new Uint8Array(Math.min(wanted, this.maxBytes));
      grown.set(this.block.subarray(0, this.length));
      this.block = grown;
    }
    this.block.set(chunk, this.length);
    this.length = needed;
    return true;
  }

  /** What was gathered, in an array of the exact size. */
  bytes(): Uint8Array<ArrayBuffer> {
    return this.length === this.block.length ? this.block : this.block.slice(0, this.length);
  }
}
