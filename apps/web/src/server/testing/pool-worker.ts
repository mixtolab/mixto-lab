// Un hilo de prueba para el grupo (`worker-pool.test.ts`). Usa el mismo `serveJobs` que los hilos de
// la app, así la prueba mira también el lado del hilo. Cada petición dice qué hace.
import { serveJobs } from "../worker-serve";

interface Request {
  readonly do: string;
  readonly values?: readonly unknown[];
  readonly flag?: SharedArrayBuffer;
  /** Para `buffer`: un búfer que llegó transferido. */
  readonly buffer?: ArrayBuffer;
  /** Para `steps`: desde qué paso sigue y cuántos son. */
  readonly from?: number;
  readonly count?: number;
}

/** El último búfer que llegó transferido: el tramo siguiente dice si `serveJobs` lo soltó. */
let previous: ArrayBuffer | undefined;

const isRequest = (value: unknown): value is Request =>
  typeof value === "object" && value !== null && "do" in value && typeof value.do === "string";

serveJobs((request, emit, turnOver) => {
  if (!isRequest(request)) throw new Error("unknown");
  switch (request.do) {
    case "echo":
      for (const value of request.values ?? []) emit(value);
      return;
    case "hold": {
      // Se detiene hasta que quien prueba sube la bandera (compartida), sin esperas de reloj.
      const flag = new Int32Array(request.flag ?? new SharedArrayBuffer(4));
      emit("started");
      Atomics.wait(flag, 0, 0);
      return;
    }
    case "long": {
      // Un trabajo largo hecho de pasos: no termina mientras la bandera esté baja, y entre paso y
      // paso devuelve el turno si el grupo se lo pide. Entrega una parte al empezar cada tramo.
      const flag = new Int32Array(request.flag ?? new SharedArrayBuffer(4));
      emit("tramo");
      while (Atomics.load(flag, 0) === 0) {
        if (turnOver()) return;
      }
      emit("fin");
      return;
    }
    case "steps": {
      // Un trabajo de pasos que quien pide sigue: entrega el número de cada paso y, entre paso y
      // paso, devuelve el turno si el grupo se lo pide. Quien pide sabe por dónde va.
      const count = request.count ?? 0;
      for (let step = request.from ?? 0; step < count; step += 1) {
        emit(step);
        if (step < count - 1 && turnOver()) return;
      }
      return;
    }
    case "never":
      // No contesta nunca: lo corta el plazo, o quien pidió.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      return;
    case "allocate": {
      const kept: number[][] = [];
      for (;;) kept.push(new Array<number>(100_000).fill(kept.length));
    }
    case "buffer": {
      // Entrega su primer byte y si el búfer del tramo anterior quedó desprendido.
      const buffer = request.buffer ?? new ArrayBuffer(0);
      emit({
        first: new Uint8Array(buffer)[0] ?? null,
        previousDetached: previous?.detached ?? null,
      });
      previous = buffer;
      if (request.values !== undefined) throw new Error("boom");
      return;
    }
    case "throw":
      throw new Error("boom");
    case "done-then-exit":
      setImmediate(() => process.exit(0));
      return;
    default:
      throw new Error("unknown");
  }
});
