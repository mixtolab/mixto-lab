/**
 * Un cuerpo que entrega `bytes` de a uno y reusa el mismo arreglo para todos. Quien copia cada
 * trozo al recibirlo lee lo que se mandó; quien guarda los trozos para juntarlos al final lee el
 * último byte repetido. Así una prueba nota, sin medir memoria, un lector que los guarda (ADR
 * 0222).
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
    // Sin adelantar nada: un trozo se pide cuando quien lee ya terminó con el anterior.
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
