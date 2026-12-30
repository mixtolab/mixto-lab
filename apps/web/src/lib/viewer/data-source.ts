/**
 * Where the viewer takes the data from. The interface is `WidgetDataSource`; the product's is
 * `httpDataSource`, against the route task 8 fulfills. Who cuts each wait and after how long: the
 * silence of the response (without any byte, not even an empty line) is cut by the viewer after
 * `DATA_IDLE_MS`, and the whole response, after `DATA_TOTAL_MS`. On cutting, it aborts the request
 * and the widgets that did not receive their part are left in error, with «Intentar de nuevo».
 */
import {
  DATA_CONTENT_TYPE,
  parsePart,
  type WidgetDataPart,
  type WidgetDataRequest,
} from "./protocol";

export const DATA_IDLE_MS = 120_000;
export const DATA_TOTAL_MS = 600_000;
/** Cap of a response line. A longer one cuts the read as a malformed response. */
export const DATA_MAX_LINE_CHARS = 16 * 1024 * 1024;

/** Why a request ended without delivering what was missing. */
export type DataFailure =
  /** The response arrived complete and did not bring the widget's part. */
  | "missing"
  /** The deadline passed. */
  | "timeout"
  /** It could not be asked, or the connection was cut. */
  | "network"
  /** A line that is not a part, or too long. */
  | "invalid"
  /** The page changed while it was open (409). */
  | "stale_page"
  /** No permission (401 or 403). */
  | "forbidden"
  /** Any other response that is not 200. */
  | "failed";

export interface WidgetDataSource {
  /**
   * Asks for the data and calls `onPart` with each part when it arrives. It resolves on finishing:
   * `null` if the response ended well (widgets without a part are `missing` for the caller), or the
   * failure. If `signal` is aborted, it resolves `null` and calls no more.
   */
  load(
    request: WidgetDataRequest,
    onPart: (part: WidgetDataPart) => void,
    signal: AbortSignal,
  ): Promise<DataFailure | null>;
}

export interface HttpDataOptions {
  /** What is sent, if it is not the request as is: that of a draft goes with its document. */
  readonly body?: ((request: WidgetDataRequest) => unknown) | undefined;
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
          body: JSON.stringify(options.body ? options.body(request) : request),
          signal: cut.signal,
        });
        if (response.status === 401 || response.status === 403) return "forbidden";
        if (response.status === 409) return "stale_page";
        if (response.status !== 200 || !response.body) return "failed";
        const reader = response.body.getReader();
        // The cut has to release the read even if whoever delivers the body does not look at the
        // signal.
        const stop = () => void reader.cancel().catch(() => {});
        cut.signal.addEventListener("abort", stop);
        // A cut that arrived before hooking the notice does not fire it.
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
        // Whichever way it exits, no request is left open: in a response that is not 200, or
        // malformed, the unread body would leave it alive.
        cut.abort();
      }
    },
  };
}
