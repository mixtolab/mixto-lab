/**
 * The deadline of a read someone is waiting for, from a source or a file, and how to stop waiting even
 * if the reader ignores the signal. Used by both previews and by the loads.
 */
import { SourceError } from "@mixto/connectors";

/**
 * The most a preview takes: open the source and read its first page. It is a screen that waits, not
 * a load: the same deadline as reading the catalog of a source.
 */
export const RESOURCE_PREVIEW_TIMEOUT_MS = 60_000;

/**
 * The signal of a read with a deadline: it is cut when `ms` are up (with a source error of class
 * `timeout`) or when whoever asked cuts, whichever happens first. `stop` releases the clock.
 */
export function deadlineOf(
  given: AbortSignal | undefined,
  ms: number,
  after: (ms: number, fire: () => void) => () => void = systemClock,
) {
  const deadline = new AbortController();
  const stop = after(Math.max(1, Math.floor(ms)), () =>
    deadline.abort(new SourceError("timeout", "The read took longer than allowed")),
  );
  return {
    signal: given === undefined ? deadline.signal : AbortSignal.any([given, deadline.signal]),
    stop,
  };
}

/**
 * The system clock. It does not hold the process: a pending deadline does not keep it from ending.
 */
function systemClock(ms: number, fire: () => void): () => void {
  const timer = setTimeout(fire, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Waits for something from the connector without going past the signal. If the signal is cut
 * before, it fails with its reason without waiting for the connector (it may never answer), and
 * whatever arrives later is released with `late`: a session or a result nobody is going to use is
 * closed.
 */
export async function untilCut<T>(
  signal: AbortSignal,
  start: () => Promise<T>,
  late: (value: T) => void,
): Promise<T> {
  signal.throwIfAborted();
  const work = start();
  let onAbort = () => {};
  const cut = new Promise<never>((_, reject) => {
    onAbort = () => {
      work.then(late, () => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, cut]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
