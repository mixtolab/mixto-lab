/**
 * The deadline of a read someone is waiting for, from a source or a file, and how to stop waiting even
 * if the reader ignores the signal. Used by both previews and by the loads.
 */
import { SourceError } from "@mixto/connectors";

/**
 * Lo más que tarda una vista previa: abrir la fuente y leer su primera página. Es una pantalla
 * que espera, no una carga: el mismo plazo que leer el catálogo de una fuente.
 */
export const RESOURCE_PREVIEW_TIMEOUT_MS = 60_000;

/**
 * La señal de una lectura con plazo: se corta al cumplirse `ms` (con un error de la fuente de
 * clase `timeout`) o cuando corta quien pidió, lo que pase primero. `stop` suelta el reloj.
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

/** El reloj del sistema. No retiene el proceso: un plazo pendiente no impide que termine. */
function systemClock(ms: number, fire: () => void): () => void {
  const timer = setTimeout(fire, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Espera algo del conector sin pasar de la señal. Si la señal se corta antes, falla con su motivo
 * sin esperar al conector (puede no contestar nunca), y lo que llegue después se suelta con
 * `late`: una sesión o un resultado que nadie va a usar se cierra.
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
