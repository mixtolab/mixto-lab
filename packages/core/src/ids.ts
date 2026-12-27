/**
 * Identificadores UUID v7 (RFC 9562): ordenables por tiempo. Dentro de un mismo milisegundo
 * se usa un contador de 12 bits para que sigan en orden creciente.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_MS = 2 ** 48 - 1;

/**
 * Crea un generador con su propio reloj y su propio contador. Si el reloj retrocede, el
 * generador sigue desde el último instante usado, para no perder el orden.
 *
 * La app usa uno solo (`uuidv7`), atado al reloj real. Las pruebas crean el suyo con un reloj
 * fijo, sin tocar el de la app.
 */
export function createUuidv7Generator(clock: () => number = Date.now): () => string {
  let lastMs = -1;
  let counter = 0;

  return () => {
    const now = clock();
    if (!Number.isInteger(now) || now < 0 || now > MAX_MS) {
      throw new RangeError(`Clock out of range for UUID v7: ${now}`);
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let ms = now;
    if (ms <= lastMs) {
      ms = lastMs;
      counter += 1;
      if (counter > 0xfff) {
        ms += 1;
        counter = 0;
      }
    } else {
      counter = (bytes[6] ?? 0) & 0x07; // arranque aleatorio bajo, deja espacio para crecer
    }
    lastMs = ms;
    // 48 bits de tiempo
    for (let i = 5; i >= 0; i -= 1) {
      bytes[i] = ms % 256;
      ms = Math.floor(ms / 256);
    }
    bytes[6] = 0x70 | ((counter >> 8) & 0x0f);
    bytes[7] = counter & 0xff;
    bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}

/** Identificador nuevo, con la hora del reloj real. */
export const uuidv7: () => string = createUuidv7Generator();

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Milisegundos desde 1970 guardados en un UUID v7. */
export function uuidv7Time(id: string): number {
  if (!isUuid(id) || id[14] !== "7") throw new TypeError(`Not a UUID v7: ${id}`);
  return Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);
}
