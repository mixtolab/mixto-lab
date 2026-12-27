/**
 * Cuántas imágenes trae el servidor a la vez (ADR 0212). Cada descarga sale a la red hasta
 * `IMAGE_TIMEOUT_MS` y guarda hasta `IMAGE_MAX_BYTES` en memoria: sin tope, una página con muchas
 * direcciones distintas, o muchas filas pedidas en paralelo, lanzaría todas a la vez.
 *
 * Lo que promete, dentro de un proceso:
 *
 * - **Una sola descarga por imagen.** Dos pedidos de la misma llave (el espacio y la dirección) que
 *   llegan a la vez esperan la misma descarga. El que se suma no ocupa lugar: no sale a la red.
 * - **Topes.** A lo más `perPerson` descargas de una misma persona y `perProcess` en total. La que
 *   no cabe espera su turno en fila, a lo más `waitMs`; el turno va a la primera de la fila cuya
 *   persona tiene lugar. Con la fila llena (`waitingPerPerson`, `waitingPerProcess`), o pasado
 *   `waitMs`, falla con `rate_limited`: no se pierde nada, el navegador puede pedirla otra vez.
 * - **Se corta cuando nadie la espera.** Cada pedido que se va (su señal) deja de esperar; el último
 *   corta la descarga, esté en la fila o en la red, y la llave queda libre para una nueva.
 *
 * Los topes son de cada proceso: con varios procesos, cada uno tiene los suyos. Por persona es por
 * quien pide (`userId`); la descarga que se comparte cuenta para quien la empezó.
 */
import { AppError } from "@mixto/core";
import { type FetchedImage, imageFailure } from "./image-fetch";

export interface ImageFetchLimits {
  /** Descargas de una persona a la vez. */
  readonly perPerson: number;
  /** Descargas del proceso a la vez. Por la memoria: cada una guarda hasta 5 MiB (dos veces). */
  readonly perProcess: number;
  /** Descargas de una persona esperando turno. */
  readonly waitingPerPerson: number;
  /** Descargas del proceso esperando turno. */
  readonly waitingPerProcess: number;
  /** Lo más que una descarga espera su turno, en ms. */
  readonly waitMs: number;
}

export const IMAGE_FETCH_LIMITS: ImageFetchLimits = Object.freeze({
  perPerson: 4,
  perProcess: 12,
  waitingPerPerson: 100,
  waitingPerProcess: 400,
  waitMs: 15_000,
});

/** Quien pidió se fue antes de tener la imagen. Nadie recibe esta respuesta. */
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
  /** Cuántos pedidos con señal esperan esta descarga. */
  waiting: number;
  /** Si algún pedido la espera sin señal: entonces no se corta nunca por abandono. */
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

  /** Cuántas corren, cuántas esperan turno y cuántas llaves hay en curso. */
  get state(): { readonly running: number; readonly queued: number; readonly shared: number } {
    return { running: this.#running, queued: this.#queue.length, shared: this.#shared.size };
  }

  /**
   * La imagen de `key`: la descarga en curso si la hay, o una nueva con `task`, cuando tenga lugar.
   * `task` recibe la señal de la descarga, que se corta cuando ya no la espera nadie.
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
      // También deja atendido el rechazo de la descarga: cada pedido recibe el suyo aparte.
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

  /** Da los lugares libres a la fila, en orden, saltando a quien ya está en su tope. */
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
      // A la cola, y se reparte otra vez: quien espera en la fila porque su persona está en su tope
      // no le quita el lugar libre a otra persona que sí cabe.
      this.#queue.push(waiter);
      this.#next();
    });
  }
}

const holder = globalThis as typeof globalThis & { __mixtoImageFetches?: ImageFetches };

/** Los topes de las descargas de imágenes, uno por proceso. */
export function getImageFetches(): ImageFetches {
  if (holder.__mixtoImageFetches === undefined) holder.__mixtoImageFetches = new ImageFetches();
  return holder.__mixtoImageFetches;
}
