/**
 * El lado del hilo del grupo de `worker-pool.ts`: recibe un trabajo, entrega sus partes una por una
 * y avisa que acabó. Un error que el trabajo no espera sale como `fail` con su mensaje: el grupo
 * termina el hilo y quien pidió recibe un error, no un proceso caído.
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
 * Atiende trabajos en el hilo actual. `job` recibe la petición tal como la copió el grupo y entrega
 * cada parte con `emit`. Entre una parte y la siguiente mira `turnOver()`: si dice que sí, alguien
 * espera este hilo y el trabajo vuelve ahí mismo (el grupo lo da por acabado y quien pidió sigue
 * con lo que falta en otra vuelta). `turnOver()` dice que sí solo si el grupo pidió el turno y el
 * tramo ya lleva `sliceMs`: así volver a copiar la petición no se come el tramo. Entre trabajo y
 * trabajo el hilo no guarda nada: lo que llegó transferido (`TurnRequest`) lo desprende al terminar
 * el tramo, termine bien o con error.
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
        // Lo que llegó transferido se suelta antes de avisar: cuando el grupo sabe que el tramo
        // terminó, su memoria ya no está en el hilo (ADR 0189, segunda ronda).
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
