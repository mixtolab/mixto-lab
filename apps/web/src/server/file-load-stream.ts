/**
 * La carga de un archivo como una respuesta que va contando cómo avanza (tarea 17 de F1, ADR
 * 0040): una línea de JSON por avance (`application/x-ndjson`), y al final `done` con la tabla o
 * `error`. Así la pantalla muestra el avance real sin guardar nada entre peticiones, y sirve igual
 * con varias instancias o sin servidor propio.
 *
 * Lo que falla antes de que la carga empiece (quien pide no puede, el archivo no existe, un
 * nombre no sirve) sale como cualquier otra ruta, con su código HTTP. Lo que falla después sale
 * como la última línea, porque la respuesta ya empezó.
 */
import { toSourceErrorData } from "@mixto/connectors";
import { type Actor, toPublicError } from "@mixto/core";
import { NO_STORE } from "./api";
import {
  type FileDeps,
  type LoadedTable,
  type LoadProgress,
  type LoadRequest,
  loadUpload,
} from "./files";

/** Cada cuánto, como mínimo, sale una línea de avance. */
const PROGRESS_EVERY_MS = 150;

/** La carga de un archivo subido, como respuesta que va contando cómo avanza. */
export async function loadAsStream(
  deps: FileDeps,
  actor: Actor,
  input: Omit<LoadRequest, "onProgress">,
): Promise<Response> {
  return streamLoad((onProgress) => loadUpload(deps, actor, { ...input, onProgress }));
}

/**
 * Lo mismo para cualquier carga que avise de su avance: `start` la lanza y entrega lo que
 * `onProgress` le pide. La usan la carga de un archivo y la de un recurso (ADR 0091).
 */
export async function streamLoad(
  start: (onProgress: (progress: LoadProgress) => void) => Promise<LoadedTable>,
): Promise<Response> {
  return streamProgress<LoadProgress>(async (onProgress) => ({ table: await start(onProgress) }));
}

/**
 * El molde de las dos: cualquier trabajo que avise de su avance y termine en algo. Lo que entrega
 * `start` va en la última línea, junto a `done`. Lo usa también el refresco de un dataset guardado
 * (ADR 0269).
 */
export async function streamProgress<P extends object>(
  start: (onProgress: (progress: P) => void) => Promise<Readonly<Record<string, unknown>>>,
): Promise<Response> {
  const encoder = new TextEncoder();
  let target: ReadableStreamDefaultController<Uint8Array> | null = null;
  const early: string[] = [];
  const write = (value: unknown) => {
    const line = `${JSON.stringify(value)}\n`;
    if (target === null) {
      early.push(line);
      return;
    }
    try {
      target.enqueue(encoder.encode(line));
    } catch {
      // Quien pidió se fue: nadie lee ya la respuesta.
    }
  };

  let begun: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  let lastLine = 0;
  const run = start((progress) => {
    const now = Date.now();
    // El primero y los que cambian de fase salen siempre; los demás, no más seguido que esto.
    if (now - lastLine >= PROGRESS_EVERY_MS || lastLine === 0) {
      lastLine = now;
      write({ type: "progress", ...progress });
    }
    begun();
  });
  // Si falló antes de empezar, el error sigue su camino hacia la ruta.
  await Promise.race([started, run.then(() => undefined)]);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      target = controller;
      for (const line of early) controller.enqueue(encoder.encode(line));
      const finish = () => {
        try {
          controller.close();
        } catch {
          // Ya estaba cerrada.
        }
      };
      run.then(
        (result) => {
          write({ type: "done", ...result });
          finish();
        },
        (error: unknown) => {
          write({ type: "error", error: toPublicError(error), source: toSourceErrorData(error) });
          finish();
        },
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      ...NO_STORE,
      "content-type": "application/x-ndjson; charset=utf-8",
      // Que nadie en el camino junte las líneas hasta el final: el avance se vería de golpe.
      "x-accel-buffering": "no",
    },
  });
}
