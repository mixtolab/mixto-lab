// A test thread for the group (`worker-pool.test.ts`). It uses the same `serveJobs` as the app
// threads, so the test also looks at the thread side. Each request says what it does.
import { serveJobs } from "../worker-serve";

interface Request {
  readonly do: string;
  readonly values?: readonly unknown[];
  readonly flag?: SharedArrayBuffer;
  /** For `buffer`: a buffer that arrived transferred. */
  readonly buffer?: ArrayBuffer;
  /** For `steps`: from which step it goes on and how many there are. */
  readonly from?: number;
  readonly count?: number;
}

/**
 * The last buffer that arrived transferred: the next stretch says whether `serveJobs` released it.
 */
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
      // It stops until whoever tests raises the (shared) flag, without clock waits.
      const flag = new Int32Array(request.flag ?? new SharedArrayBuffer(4));
      emit("started");
      Atomics.wait(flag, 0, 0);
      return;
    }
    case "long": {
      // A long job made of steps: it does not finish while the flag is low, and between step and
      // step it returns the turn if the group asks. It delivers a part on starting each stretch.
      const flag = new Int32Array(request.flag ?? new SharedArrayBuffer(4));
      emit("tramo");
      while (Atomics.load(flag, 0) === 0) {
        if (turnOver()) return;
      }
      emit("fin");
      return;
    }
    case "steps": {
      // A job of steps that whoever asks follows: it delivers the number of each step and, between
      // step and step, returns the turn if the group asks. Whoever asks knows where it is.
      const count = request.count ?? 0;
      for (let step = request.from ?? 0; step < count; step += 1) {
        emit(step);
        if (step < count - 1 && turnOver()) return;
      }
      return;
    }
    case "never":
      // Never answers: the deadline cuts it, or whoever asked.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      return;
    case "allocate": {
      const kept: number[][] = [];
      for (;;) kept.push(new Array<number>(100_000).fill(kept.length));
    }
    case "buffer": {
      // Delivers its first byte and whether the previous stretch's buffer was left detached.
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
