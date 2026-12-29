/**
 * A body that delivers `bytes` one at a time and reuses the same array for all. Whoever copies each
 * chunk on receiving it reads what was sent; whoever keeps the chunks to join them at the end reads
 * the last byte repeated. That way a test notices, without measuring memory, a reader that keeps
 * them (ADR 0222).
 */
export function reusedChunkBody(bytes: Uint8Array): ReadableStream<Uint8Array> {
  const chunks = reusedChunks(bytes);
  return new ReadableStream(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done === true) controller.close();
        else controller.enqueue(next.value);
      },
    },
    // Without running ahead at all: a chunk is asked when the reader has finished with the previous
    // one.
    { highWaterMark: 0 },
  );
}

export async function* reusedChunks(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  const chunk = new Uint8Array(1);
  for (const byte of bytes) {
    chunk[0] = byte;
    yield chunk;
  }
}
