/**
 * The load of a file as a response that tells how it advances (F1 task 17, ADR 0040): a line of
 * JSON per step (`application/x-ndjson`), and at the end `done` with the table or `error`. That way
 * the screen shows the real progress without saving anything between requests, and it serves the
 * same with several instances or without a server of its own.
 *
 * What fails before the load starts (whoever asks cannot, the file does not exist, a name does not
 * serve) comes out like any other route, with its HTTP code. What fails afterwards comes out as the
 * last line, because the response already started.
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

/** How often, at least, a progress line comes out. */
const PROGRESS_EVERY_MS = 150;

/** The load of an uploaded file, as a response that tells how it advances. */
export async function loadAsStream(
  deps: FileDeps,
  actor: Actor,
  input: Omit<LoadRequest, "onProgress">,
): Promise<Response> {
  return streamLoad((onProgress) => loadUpload(deps, actor, { ...input, onProgress }));
}

/**
 * The same for any load that reports its progress: `start` launches it and delivers what
 * `onProgress` asks of it. The load of a file and that of a resource use it (ADR 0091).
 */
export async function streamLoad(
  start: (onProgress: (progress: LoadProgress) => void) => Promise<LoadedTable>,
): Promise<Response> {
  return streamProgress<LoadProgress>(async (onProgress) => ({ table: await start(onProgress) }));
}

/**
 * The mold of both: any work that reports its progress and ends in something. What `start` delivers
 * goes in the last line, next to `done`. The refresh of a saved dataset uses it too (ADR 0269).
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
      // Whoever asked left: nobody reads the response anymore.
    }
  };

  let begun: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  let lastLine = 0;
  const run = start((progress) => {
    const now = Date.now();
    // The first one and those that change phase always come out; the rest, no more often than this.
    if (now - lastLine >= PROGRESS_EVERY_MS || lastLine === 0) {
      lastLine = now;
      write({ type: "progress", ...progress });
    }
    begun();
  });
  // If it failed before starting, the error goes on its way to the route.
  await Promise.race([started, run.then(() => undefined)]);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      target = controller;
      for (const line of early) controller.enqueue(encoder.encode(line));
      const finish = () => {
        try {
          controller.close();
        } catch {
          // It was already closed.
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
      // Let nobody along the way gather the lines until the end: the progress would be seen all at
      // once.
      "x-accel-buffering": "no",
    },
  });
}
