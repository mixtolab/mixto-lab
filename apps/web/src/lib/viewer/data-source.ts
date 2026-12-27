/**
 * De dónde saca el visor los datos. La interfaz es `WidgetDataSource`; la del producto es
 * `httpDataSource`, contra la ruta que cumple la tarea 8. Quién corta cada espera y en cuánto:
 * el silencio de la respuesta (sin ningún byte, ni siquiera una línea vacía) la corta el visor a
 * los `DATA_IDLE_MS`, y la respuesta entera, a los `DATA_TOTAL_MS`. Al cortar, aborta la petición
 * y los widgets que no recibieron su parte quedan en error, con «Intentar de nuevo».
 */
import {
  DATA_CONTENT_TYPE,
  parsePart,
  type WidgetDataPart,
  type WidgetDataRequest,
} from "./protocol";

export const DATA_IDLE_MS = 120_000;
export const DATA_TOTAL_MS = 600_000;
/** Tope de una línea de la respuesta. Una más larga corta la lectura como respuesta mal formada. */
export const DATA_MAX_LINE_CHARS = 16 * 1024 * 1024;

/** Por qué una petición terminó sin entregar lo que faltaba. */
export type DataFailure =
  /** La respuesta llegó completa y no traía la parte del widget. */
  | "missing"
  /** Pasó el plazo. */
  | "timeout"
  /** No se pudo pedir, o se cortó la conexión. */
  | "network"
  /** Una línea que no es una parte, o demasiado larga. */
  | "invalid"
  /** La página cambió mientras estaba abierta (409). */
  | "stale_page"
  /** Sin permiso (401 o 403). */
  | "forbidden"
  /** Cualquier otra respuesta que no es 200. */
  | "failed";

export interface WidgetDataSource {
  /**
   * Pide los datos y llama a `onPart` con cada parte cuando llega. Resuelve al terminar: `null` si
   * la respuesta terminó bien (los widgets sin parte son `missing` para quien llama), o la falla.
   * Si `signal` se aborta, resuelve `null` y no llama más.
   */
  load(
    request: WidgetDataRequest,
    onPart: (part: WidgetDataPart) => void,
    signal: AbortSignal,
  ): Promise<DataFailure | null>;
}

export interface HttpDataOptions {
  readonly fetch?: typeof fetch;
  readonly idleMs?: number;
  readonly totalMs?: number;
  readonly maxLineChars?: number;
}

export function httpDataSource(url: string, options: HttpDataOptions = {}): WidgetDataSource {
  const {
    idleMs = DATA_IDLE_MS,
    totalMs = DATA_TOTAL_MS,
    maxLineChars = DATA_MAX_LINE_CHARS,
  } = options;
  return {
    async load(request, onPart, signal) {
      const cut = new AbortController();
      const abort = () => cut.abort();
      signal.addEventListener("abort", abort);
      let timedOut = false;
      const expire = () => {
        timedOut = true;
        cut.abort();
      };
      const total = setTimeout(expire, totalMs);
      let idle = setTimeout(expire, idleMs);
      const alive = () => {
        clearTimeout(idle);
        idle = setTimeout(expire, idleMs);
      };
      try {
        if (signal.aborted) return null;
        const send = options.fetch ?? fetch;
        const response = await send(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: DATA_CONTENT_TYPE },
          body: JSON.stringify(request),
          signal: cut.signal,
        });
        if (response.status === 401 || response.status === 403) return "forbidden";
        if (response.status === 409) return "stale_page";
        if (response.status !== 200 || !response.body) return "failed";
        const reader = response.body.getReader();
        // El corte tiene que soltar la lectura aunque quien entrega el cuerpo no mire la señal.
        const stop = () => void reader.cancel().catch(() => {});
        cut.signal.addEventListener("abort", stop);
        // Un corte que llegó antes de enganchar el aviso no lo dispara.
        if (cut.signal.aborted) stop();
        const decoder = new TextDecoder();
        let pending = "";
        const deliver = (line: string): boolean => {
          if (line.trim() === "") return true;
          const part = parsePart(line);
          if (!part) return false;
          if (!signal.aborted) onPart(part);
          return true;
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (cut.signal.aborted) break;
          if (done) {
            pending += decoder.decode();
            return deliver(pending) ? null : "invalid";
          }
          alive();
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split("\n");
          pending = lines.pop() ?? "";
          if (pending.length > maxLineChars || !lines.every(deliver)) {
            stop();
            return "invalid";
          }
        }
        return signal.aborted ? null : "timeout";
      } catch {
        if (signal.aborted) return null;
        return timedOut ? "timeout" : "network";
      } finally {
        clearTimeout(total);
        clearTimeout(idle);
        signal.removeEventListener("abort", abort);
        // Se salga por donde se salga, no queda una petición abierta: en una respuesta que no es
        // 200, o mal formada, el cuerpo que no se leyó la dejaría viva.
        cut.abort();
      }
    },
  };
}
