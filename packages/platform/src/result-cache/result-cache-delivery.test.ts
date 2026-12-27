/**
 * Lo que reciben los que esperan un cálculo (ADR 0130), con dos instancias de la caché de
 * resultados sobre la caché en memoria y sobre la de Postgres. Con Redis corre en
 * `result-cache-delivery-redis.test.ts`, que necesita el servicio.
 */
import { readFile } from "node:fs/promises";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createMemoryCache } from "../cache/memory";
import { createPostgresCache } from "../cache/postgres";
import type { Cache, JsonValue } from "../cache/types";
import { createManualClock } from "../testing/clock";
import { describeResultCacheDelivery } from "../testing/result-cache-delivery";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await test.db.execute(sql`truncate cache_entry`);
});

// La caché en memoria es de un proceso: las dos instancias la comparten, que es lo más que se
// puede en un proceso. Lo que separa a las instancias de verdad lo prueban Postgres y Redis.
describeResultCacheDelivery("en memoria", async () => {
  const clock = createManualClock();
  const cache = createMemoryCache({ now: clock.now });
  return { cache, peer: cache, clock };
});

describeResultCacheDelivery("en Postgres", async () => {
  const clock = createManualClock();
  return {
    cache: createPostgresCache(test.db, { now: clock.now }),
    peer: createPostgresCache(test.db, { now: clock.now }),
    clock,
  };
});

/** El mismo adaptador, con cada operación `turns` vueltas del ciclo de eventos más tarde. */
function lagging(cache: Cache, turns: number): Cache {
  const late = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let turn = 0; turn < turns; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return work();
  };
  return {
    get: <T extends JsonValue = JsonValue>(key: string) => late(() => cache.get<T>(key)),
    set: (key, value, options) => late(() => cache.set(key, value, options)),
    setIfAbsent: (key, value, options) => late(() => cache.setIfAbsent(key, value, options)),
    renewIfOwner: (key, owner, options) => late(() => cache.renewIfOwner(key, owner, options)),
    releaseIfOwner: (key, owner) => late(() => cache.releaseIfOwner(key, owner)),
    delete: (key) => late(() => cache.delete(key)),
    prune: () => late(() => cache.prune()),
  };
}

// La suite no puede depender de cuánto tarda el servicio ni la máquina. Aquí
// la segunda instancia va siempre atrás: cada operación suya deja pasar 50 vueltas del ciclo de
// eventos, y las de la primera, ninguna. Así las respuestas de las dos llegan en otro orden sin
// sumar tiempo propio. Antes eran 30 ms de verdad por operación, y la prueba de la entrega que
// vive poco gastaba en esas pausas 3,2 de sus 5 s (ADR 0168). Lo que esperan las pruebas lo
// dicen los hechos (`crowd`), no una pausa. Con las vueltas, una pausa nueva ya no fallaría aquí
// por lenta: eso lo mira la prueba de abajo, que no depende de la máquina.
// La lista es cerrada: una línea con reloj nueva en la suite pone esta prueba en rojo, y quien la
// agrega tiene que decir aquí por qué no puede esperar un hecho.
it("las esperas con reloj de la suite de entrega son solo las declaradas", async () => {
  const suite = await readFile(
    new URL("../testing/result-cache-delivery.ts", import.meta.url),
    "utf8",
  );
  const timed = suite
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\b(sleep|setTimeout|setInterval)\s*[(=]/.test(line));
  expect(timed).toEqual([
    // La función con que espera la de abajo. El plazo de cinco cálculos ya no duerme: lo
    // cuenta un reloj que mueve la prueba (ADR 0168).
    "const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));",
    // Una ventana para que pase lo que no debe pasar: si la máquina va lenta detecta menos, no falla.
    "await sleep(60);",
    // La entrega tardía ya no espera con vueltas de 10 ms a que se borre: afirma que se pidió el
    // borrado y espera esa operación (ADR 0168).
  ]);
});
describeResultCacheDelivery("en memoria, con la segunda instancia lenta", async () => {
  const clock = createManualClock();
  const cache = createMemoryCache({ now: clock.now });
  return { cache, peer: lagging(cache, 50), clock };
});
