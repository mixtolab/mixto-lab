/**
 * UUID v7 identifiers (RFC 9562): sortable by time. Within the same millisecond a 12-bit counter is
 * used so that they keep increasing.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_MS = 2 ** 48 - 1;

/**
 * Creates a generator with its own clock and its own counter. If the clock goes back, the generator
 * carries on from the last instant used, so as not to lose the order.
 *
 * The app uses only one (`uuidv7`), tied to the real clock. Tests create their own with a fixed
 * clock, without touching the app's.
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
      counter = (bytes[6] ?? 0) & 0x07; // low random start, leaves room to grow
    }
    lastMs = ms;
    // 48 bits of time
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

/** New identifier, with the time of the real clock. */
export const uuidv7: () => string = createUuidv7Generator();

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Milliseconds since 1970 stored in a UUID v7. */
export function uuidv7Time(id: string): number {
  if (!isUuid(id) || id[14] !== "7") throw new TypeError(`Not a UUID v7: ${id}`);
  return Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);
}
