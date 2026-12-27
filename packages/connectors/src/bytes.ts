/**
 * Junta en un solo bloque un cuerpo que llega a trozos, sin pasar de un tope.
 *
 * Copia cada trozo al recibirlo y no guarda ninguno. Guardarlos (`chunks.push`) solo acota los
 * bytes, no la memoria: el tamaño de cada trozo lo elige quien manda, y cada uno cuesta cientos de
 * bytes aunque traiga uno solo, así que unos pocos MiB de a un byte ocupan más de un GiB (ADR
 * 0222). Lo mismo pasa al sumar texto trozo a trozo.
 *
 * El bloque crece al doble, así que copiar cuesta lo mismo que el total, y nunca reserva más que el
 * tope.
 */

/** Lo que se reserva con el primer trozo, para no crecer muchas veces en un cuerpo común. */
const FIRST_BLOCK_BYTES = 64 * 1024;

export class ByteCollector {
  private block = new Uint8Array(0);
  private length = 0;

  constructor(private readonly maxBytes: number) {}

  /** Cuántos bytes lleva. */
  get size(): number {
    return this.length;
  }

  /**
   * Copia el trozo. Si con él no cabe en el tope, no copia nada y responde `false`. Pregunta si
   * cabe (`<=`) y no si se pasó: con un tope que no es un número no cabe nada.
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

  /** Lo juntado, en un arreglo del tamaño justo. */
  bytes(): Uint8Array<ArrayBuffer> {
    return this.length === this.block.length ? this.block : this.block.slice(0, this.length);
  }
}
