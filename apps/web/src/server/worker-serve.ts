/**
 * The thread side of the `worker-pool.ts` group: it receives a job, delivers its parts one by one
 * and announces it finished. An error the job does not expect comes out as `fail` with its message:
 * the group terminates the thread and whoever asked receives an error, not a fallen process.
 */
import { parentPort } from "node:worker_threads";
import type { WorkerEnvelope } from "./worker-pool";

function isEnvelope(value: unknown): value is WorkerEnvelope {
  return (
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    "transferred" in value &&
    Array.isArray(value.transferred) &&
    value.transferred.every((buffer: unknown) => buffer instanceof ArrayBuffer) &&
    "turn" in value &&
    value.turn instanceof SharedArrayBuffer &&
    "sliceMs" in value &&
    typeof value.sliceMs === "number"
  );
}

/**
 * Serves jobs on the current thread. `job` receives the request as the group copied it and delivers
 * each part with `emit`. Between one part and the next it looks at `turnOver()`: if it says yes,
 * someone is waiting for this thread and the job returns right there (the group considers it
 * finished and whoever asked goes on with what is left on another turn). `turnOver()` says yes only
 * if the group asked for the turn and the slice has already taken `sliceMs`: that way copying the
 * request again does not eat up the slice. Between one job and another the thread keeps nothing:
 * what arrived transferred (`TurnRequest`) it detaches on finishing the slice, whether it ends well
 * or with an error.
 */
export function serveJobs(
  job: (request: unknown, emit: (value: unknown) => void, turnOver: () => boolean) => void,
): void {
  const port = parentPort;
  if (port === null) throw new Error("serveJobs only runs inside a worker thread");
  port.on("message", (envelope: unknown) => {
    try {
      if (!isEnvelope(envelope)) throw new Error("The job envelope is malformed");
      const turn = new Int32Array(envelope.turn);
      const since = performance.now();
      const turnOver = () =>
        Atomics.load(turn, 0) === 1 && performance.now() - since >= envelope.sliceMs;
      try {
        job(envelope.request, (value) => port.postMessage({ t: "part", value }), turnOver);
      } finally {
        // What arrived transferred is released before announcing: when the group knows the slice
        // ended, its memory is no longer in the thread (ADR 0189, second round).
        for (const buffer of envelope.transferred) {
          if (!buffer.detached) buffer.transfer(0);
        }
      }
      port.postMessage({ t: "done" });
    } catch (error) {
      port.postMessage({ t: "fail", message: error instanceof Error ? error.message : "failed" });
    }
  });
}
