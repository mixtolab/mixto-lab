/**
 * Los topes de las descargas de imágenes (ADR 0212), con descargas de mentira que quedan abiertas
 * hasta que la prueba las suelta: cuántas corren por persona y en total, la fila, la junta de
 * pedidos iguales y el corte cuando ya nadie espera.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { FetchedImage } from "./image-fetch";
import { ImageFetches, type ImageFetchLimits } from "./image-fetch-slots";

const IMAGE: FetchedImage = { type: "image/png", body: Uint8Array.from([1, 2, 3]) };

const limits = (over: Partial<ImageFetchLimits>): ImageFetchLimits => ({
  perPerson: 2,
  perProcess: 3,
  waitingPerPerson: 10,
  waitingPerProcess: 10,
  waitMs: 60_000,
  ...over,
});

interface Open {
  readonly person: string;
  readonly signal: AbortSignal;
  readonly finish: () => void;
}

/** Descargas de mentira: cada una queda abierta hasta `finish`, o hasta que la cortan. */
function downloads() {
  const open = new Map<string, Open>();
  const started: string[] = [];
  let peak = 0;
  const peakOf = new Map<string, number>();
  const task = (key: string, person: string) => (signal: AbortSignal) =>
    new Promise<FetchedImage>((resolve, reject) => {
      started.push(key);
      open.set(key, {
        person,
        signal,
        finish: () => {
          open.delete(key);
          resolve(IMAGE);
        },
      });
      peak = Math.max(peak, open.size);
      const mine = [...open.values()].filter((d) => d.person === person).length;
      peakOf.set(person, Math.max(peakOf.get(person) ?? 0, mine));
      signal.addEventListener(
        "abort",
        () => {
          open.delete(key);
          reject(new Error("cortada"));
        },
        { once: true },
      );
    });
  const finish = async (key: string) => {
    open.get(key)?.finish();
    await settle();
  };
  return { open, started, task, finish, peak: () => peak, peakOf };
}

/**
 * Deja correr lo que quedó pendiente: los lugares que se liberan y las descargas que arrancan. Todo
 * eso son promesas, sin reloj ni red, así que basta con vaciar la cola de promesas unas cuantas
 * vueltas (más de las que encadena `ImageFetches`). Si alguna vez no alcanzara, la prueba fallaría
 * siempre igual, no a veces.
 */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return isAppError(error) ? error.code : "other";
  }
}

describe("una sola descarga por imagen", () => {
  it("dos pedidos iguales a la vez esperan la misma descarga, y el que se suma no ocupa lugar", async () => {
    const fetches = new ImageFetches(limits({ perPerson: 1, perProcess: 1 }));
    const d = downloads();
    const first = fetches.run("foto", "ana", undefined, d.task("foto", "ana"));
    const second = fetches.run("foto", "beto", undefined, d.task("foto", "beto"));
    await settle();
    expect(d.started).toEqual(["foto"]);
    expect(fetches.state).toEqual({ running: 1, queued: 0, shared: 1 });
    await d.finish("foto");
    expect(await first).toBe(IMAGE);
    expect(await second).toBe(IMAGE);
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
    // Terminada, la llave queda libre: un pedido nuevo sale otra vez.
    const third = fetches.run("foto", "ana", undefined, d.task("foto", "ana"));
    await settle();
    expect(d.started).toEqual(["foto", "foto"]);
    await d.finish("foto");
    expect(await third).toBe(IMAGE);
  });

  it("un rechazo de la descarga llega a todos los que la esperan", async () => {
    const fetches = new ImageFetches(limits({}));
    const failing = () => Promise.reject(new Error("no se pudo"));
    const results = await Promise.allSettled([
      fetches.run("rota", "ana", undefined, failing),
      fetches.run("rota", "beto", new AbortController().signal, failing),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
  });
});

describe("topes por persona y por proceso", () => {
  it("corren a lo más dos de una persona y tres en total; la fila da el lugar a quien cabe", async () => {
    const fetches = new ImageFetches(limits({ perPerson: 2, perProcess: 3 }));
    const d = downloads();
    const all = [
      ...["a1", "a2", "a3", "a4"].map((k) => fetches.run(k, "ana", undefined, d.task(k, "ana"))),
      fetches.run("b1", "beto", undefined, d.task("b1", "beto")),
      fetches.run("c1", "carla", undefined, d.task("c1", "carla")),
    ];
    await settle();
    // Ana llena sus dos; Beto entra aunque Ana tenga dos en la fila delante; Carla espera el total.
    expect(d.started).toEqual(["a1", "a2", "b1"]);
    expect(fetches.state).toMatchObject({ running: 3, queued: 3 });
    await d.finish("b1");
    // El lugar de Beto: Ana sigue en su tope, así que va a Carla.
    expect(d.started).toEqual(["a1", "a2", "b1", "c1"]);
    await d.finish("a1");
    expect(d.started.at(-1)).toBe("a3");
    for (const key of ["a2", "c1", "a3"]) await d.finish(key);
    await d.finish("a4");
    expect((await Promise.all(all)).every((image) => image === IMAGE)).toBe(true);
    expect(d.started).toHaveLength(6);
    expect(d.peak()).toBe(3);
    expect(d.peakOf.get("ana")).toBe(2);
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
  });

  it("con la fila de la persona llena, la siguiente falla de inmediato con rate_limited", async () => {
    const fetches = new ImageFetches(limits({ perPerson: 1, waitingPerPerson: 1 }));
    const d = downloads();
    const running = fetches.run("a1", "ana", undefined, d.task("a1", "ana"));
    const waiting = fetches.run("a2", "ana", undefined, d.task("a2", "ana"));
    expect(await codeOf(fetches.run("a3", "ana", undefined, d.task("a3", "ana")))).toBe(
      "rate_limited",
    );
    // Otra persona sí entra.
    const other = fetches.run("b1", "beto", undefined, d.task("b1", "beto"));
    await settle();
    expect(d.started).toEqual(["a1", "b1"]);
    for (const key of ["a1", "b1", "a2"]) await d.finish(key);
    expect(await Promise.all([running, waiting, other])).toHaveLength(3);
  });

  it("con la fila del proceso llena, la siguiente falla de inmediato con rate_limited", async () => {
    const fetches = new ImageFetches(limits({ perProcess: 1, waitingPerProcess: 1 }));
    const d = downloads();
    const running = fetches.run("a1", "ana", undefined, d.task("a1", "ana"));
    const waiting = fetches.run("b1", "beto", undefined, d.task("b1", "beto"));
    expect(await codeOf(fetches.run("c1", "carla", undefined, d.task("c1", "carla")))).toBe(
      "rate_limited",
    );
    await d.finish("a1");
    await d.finish("b1");
    expect(await Promise.all([running, waiting])).toHaveLength(2);
  });

  it("la que espera de más su turno falla con rate_limited, sin salir a la red", async () => {
    const fetches = new ImageFetches(limits({ perProcess: 1, waitMs: 20 }));
    const d = downloads();
    const running = fetches.run("a1", "ana", undefined, d.task("a1", "ana"));
    expect(await codeOf(fetches.run("b1", "beto", undefined, d.task("b1", "beto")))).toBe(
      "rate_limited",
    );
    expect(d.started).toEqual(["a1"]);
    await d.finish("a1");
    await running;
  });
});

describe("se corta cuando nadie la espera", () => {
  it("quien se va deja de esperar; el último corta la descarga y la llave queda libre", async () => {
    const fetches = new ImageFetches(limits({}));
    const d = downloads();
    const ana = new AbortController();
    const beto = new AbortController();
    const forAna = fetches.run("foto", "ana", ana.signal, d.task("foto", "ana"));
    const forBeto = fetches.run("foto", "beto", beto.signal, d.task("foto", "beto"));
    await settle();
    const download = d.open.get("foto");
    ana.abort();
    expect(await codeOf(forAna)).toBe("source_error");
    expect(download?.signal.aborted).toBe(false);
    beto.abort();
    expect(await codeOf(forBeto)).toBe("source_error");
    expect(download?.signal.aborted).toBe(true);
    await settle();
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
    const again = fetches.run("foto", "ana", undefined, d.task("foto", "ana"));
    await settle();
    expect(d.started).toEqual(["foto", "foto"]);
    await d.finish("foto");
    expect(await again).toBe(IMAGE);
  });

  it("la que espera turno y ya nadie la espera sale de la fila sin salir a la red", async () => {
    const fetches = new ImageFetches(limits({ perProcess: 1 }));
    const d = downloads();
    const running = fetches.run("a1", "ana", undefined, d.task("a1", "ana"));
    const viewer = new AbortController();
    const queued = fetches.run("b1", "beto", viewer.signal, d.task("b1", "beto"));
    await settle();
    expect(fetches.state).toMatchObject({ running: 1, queued: 1 });
    viewer.abort();
    expect(await codeOf(queued)).toBe("source_error");
    await settle();
    expect(fetches.state).toEqual({ running: 1, queued: 0, shared: 1 });
    await d.finish("a1");
    await running;
    expect(d.started).toEqual(["a1"]);
  });

  it("un pedido que ya se fue no empieza nada", async () => {
    const fetches = new ImageFetches(limits({}));
    const d = downloads();
    const gone = new AbortController();
    gone.abort();
    expect(await codeOf(fetches.run("foto", "ana", gone.signal, d.task("foto", "ana")))).toBe(
      "source_error",
    );
    await settle();
    expect(d.started).toEqual([]);
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
  });
});
