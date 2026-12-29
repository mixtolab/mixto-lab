/**
 * How many images the server fetches at once (ADR 0212). Each download goes out to the network for
 * up to `IMAGE_TIMEOUT_MS` and keeps up to `IMAGE_MAX_BYTES` in memory: without a cap, a page with
 * many different addresses, or many rows asked for in parallel, would launch them all at once.
 *
 * What it promises, inside a process:
 *
 * - **A single download per image.** Two requests for the same key (the workspace and the address)
 *   that arrive at once wait for the same download. The one that joins takes no slot: it does not go
 *   out to the network.
 * - **Caps.** At most `perPerson` downloads of the same person and `perProcess` in total. The one
 *   that does not fit waits its turn in a queue, at most `waitMs`; the turn goes to the first in the
 *   queue whose person has a slot. With the queue full (`waitingPerPerson`, `waitingPerProcess`), or
 *   past `waitMs`, it fails with `rate_limited`: nothing is lost, the browser can ask for it again.
 * - **It is cut when nobody waits for it.** Each request that leaves (its signal) stops waiting; the
 *   last one cuts the download, whether it is in the queue or on the network, and the key is left
 *   free for a new one.
 *
 * The caps are per process: with several processes, each has its own. Per person is by who asks
 * (`userId`); the shared download counts for whoever started it.
 */
import { AppError } from "@mixto/core";
import { type FetchedImage, imageFailure } from "./image-fetch";

export interface ImageFetchLimits {
  /** Downloads of one person at once. */
  readonly perPerson: number;
  /** Downloads of the process at once. Because of memory: each one keeps up to 5 MiB (twice). */
  readonly perProcess: number;
  /** Downloads of one person waiting for a turn. */
  readonly waitingPerPerson: number;
  /** Downloads of the process waiting for a turn. */
  readonly waitingPerProcess: number;
  /** The most a download waits for its turn, in ms. */
  readonly waitMs: number;
}

export const IMAGE_FETCH_LIMITS: ImageFetchLimits = Object.freeze({
  perPerson: 4,
  perProcess: 12,
  waitingPerPerson: 100,
  waitingPerProcess: 400,
  waitMs: 15_000,
});

/** Whoever asked left before having the image. Nobody receives this answer. */
const gone = () => imageFailure("timeout");

const busy = () =>
  new AppError("rate_limited", "Too many images are being fetched", {
    details: { reason: "image_fetches_full" },
  });

interface Waiter {
  readonly person: string;
  readonly grant: () => void;
}

interface Shared {
  readonly promise: Promise<FetchedImage>;
  readonly controller: AbortController;
  /** How many requests with a signal wait for this download. */
  waiting: number;
  /** Whether some request waits for it without a signal: then it is never cut for abandonment. */
  held: boolean;
}

export class ImageFetches {
  readonly #limits: ImageFetchLimits;
  #running = 0;
  readonly #runningOf = new Map<string, number>();
  readonly #queue: Waiter[] = [];
  readonly #shared = new Map<string, Shared>();

  constructor(limits: ImageFetchLimits = IMAGE_FETCH_LIMITS) {
    this.#limits = limits;
  }

  /** How many are running, how many wait for a turn and how many keys are in course. */
  get state(): { readonly running: number; readonly queued: number; readonly shared: number } {
    return { running: this.#running, queued: this.#queue.length, shared: this.#shared.size };
  }

  /**
   * The image of `key`: the download in course if there is one, or a new one with `task`, when it
   * has a slot. `task` receives the download's signal, which is cut when nobody waits for it
   * anymore.
   */
  run(
    key: string,
    person: string,
    signal: AbortSignal | undefined,
    task: (signal: AbortSignal) => Promise<FetchedImage>,
  ): Promise<FetchedImage> {
    if (signal?.aborted) return Promise.reject(gone());
    let shared = this.#shared.get(key);
    if (shared === undefined) {
      const controller = new AbortController();
      const promise = this.#acquire(person, controller.signal).then(async (release) => {
        try {
          return await task(controller.signal);
        } finally {
          release();
        }
      });
      const entry: Shared = { promise, controller, waiting: 0, held: false };
      this.#shared.set(key, entry);
      // It also leaves the rejection of the download handled: each request receives its own apart.
      const forget = () => this.#forget(key, entry);
      promise.then(forget, forget);
      shared = entry;
    }
    return this.#await(key, shared, signal);
  }

  #forget(key: string, entry: Shared): void {
    if (this.#shared.get(key) === entry) this.#shared.delete(key);
  }

  #await(key: string, shared: Shared, signal: AbortSignal | undefined): Promise<FetchedImage> {
    if (signal === undefined) {
      shared.held = true;
      return shared.promise;
    }
    shared.waiting++;
    return new Promise((resolve, reject) => {
      const leave = () => {
        shared.waiting--;
        if (shared.waiting === 0 && !shared.held) {
          shared.controller.abort();
          this.#forget(key, shared);
        }
        reject(gone());
      };
      signal.addEventListener("abort", leave, { once: true });
      shared.promise.then(
        (image) => {
          signal.removeEventListener("abort", leave);
          resolve(image);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", leave);
          reject(error);
        },
      );
    });
  }

  #fits(person: string): boolean {
    return (
      this.#running < this.#limits.perProcess &&
      (this.#runningOf.get(person) ?? 0) < this.#limits.perPerson
    );
  }

  #take(person: string): () => void {
    this.#running++;
    this.#runningOf.set(person, (this.#runningOf.get(person) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#running--;
      const left = (this.#runningOf.get(person) ?? 1) - 1;
      if (left === 0) this.#runningOf.delete(person);
      else this.#runningOf.set(person, left);
      this.#next();
    };
  }

  /** Gives the free slots to the queue, in order, skipping whoever is already at their cap. */
  #next(): void {
    for (const waiter of [...this.#queue]) {
      if (this.#running >= this.#limits.perProcess) return;
      if (this.#fits(waiter.person)) waiter.grant();
    }
  }

  #acquire(person: string, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(gone());
    if (this.#queue.length === 0 && this.#fits(person)) return Promise.resolve(this.#take(person));
    const mine = this.#queue.filter((w) => w.person === person).length;
    if (
      this.#queue.length >= this.#limits.waitingPerProcess ||
      mine >= this.#limits.waitingPerPerson
    ) {
      return Promise.reject(busy());
    }
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        const at = this.#queue.indexOf(waiter);
        if (at >= 0) this.#queue.splice(at, 1);
      };
      const waiter: Waiter = {
        person,
        grant: () => {
          done();
          resolve(this.#take(person));
        },
      };
      const timer = setTimeout(() => {
        done();
        reject(busy());
      }, this.#limits.waitMs);
      const onAbort = () => {
        done();
        reject(gone());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      // To the queue, and it is shared out again: whoever waits in the queue because their person
      // is at their cap does not take the free slot from another person who does fit.
      this.#queue.push(waiter);
      this.#next();
    });
  }
}

const holder = globalThis as typeof globalThis & { __mixtoImageFetches?: ImageFetches };

/** The caps of the image downloads, one per process. */
export function getImageFetches(): ImageFetches {
  if (holder.__mixtoImageFetches === undefined) holder.__mixtoImageFetches = new ImageFetches();
  return holder.__mixtoImageFetches;
}
