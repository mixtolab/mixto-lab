/**
 * Suite de la fecha de lo guardado en la caché de resultados (ADR 0041). Cada adaptador de la
 * caché la corre con `describeResultCacheDating`: la caché de resultados se arma sobre él, con el
 * mismo reloj de la prueba, y todo el tiempo lo mueve la prueba, nunca una espera real (ADR 0042).
 *
 * Lo que afirma: lo guardado vale desde que se empezó a calcular, no desde que se terminó; y lo que
 * ya pasó su política (o el tope de vida) mientras se calculaba se entrega a quien lo pidió pero no
 * queda guardado. Un cálculo que termina dentro de su política se guarda y se sirve como siempre.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Cache, JsonValue } from "../cache/types";
import { createDiskFileStore } from "../files/disk";
import {
  createResultCache,
  type ResultCache,
  type ResultCacheOptions,
  type ResultKey,
  resultNames,
  type ServeRequest,
} from "../result-cache/result-cache";
import type { ManualClock } from "./clock";

export interface ResultCacheDatingTarget {
  /** El adaptador de la caché, armado con `clock` como reloj. */
  cache: Cache;
  clock: ManualClock;
  cleanup?: () => Promise<void>;
}

const SECOND = 1000;
const keyOf = (text: string): ResultKey => ({
  workspaceId: randomUUID(),
  digest: createHash("sha256").update(text).digest("hex"),
});
const after = (ms: number) => (at: Date) => new Date(at.getTime() + ms);

export function describeResultCacheDating(
  name: string,
  create: () => Promise<ResultCacheDatingTarget>,
): void {
  describe(`caché de resultados ${name}: la fecha de lo guardado`, () => {
    const cleanups: (() => Promise<void>)[] = [];
    afterEach(async () => {
      for (const done of cleanups.splice(0).reverse()) await done();
    });

    async function open(options: Partial<ResultCacheOptions> = {}) {
      const target = await create();
      const dir = await mkdtemp(join(tmpdir(), "mixto-qres-dating-"));
      cleanups.push(async () => {
        await rm(dir, { recursive: true, force: true });
        await target.cleanup?.();
      });
      const build = (over: Partial<ResultCacheOptions> = {}): ResultCache =>
        createResultCache({
          cache: target.cache,
          files: createDiskFileStore(dir),
          inlineMaxBytes: 1024,
          maxAgeMs: 24 * 3600 * SECOND,
          now: target.clock.now,
          ...options,
          ...over,
        });
      return { ...target, build, results: build() };
    }

    const requestOf = <T extends JsonValue>(
      key: ResultKey,
      compute: () => Promise<T>,
      expiresOf: (at: Date) => Date | null,
    ): ServeRequest<T> => ({
      ...key,
      compute,
      expiresOf,
      waitMs: 5000,
      onTimeout: () => new Error("tiempo"),
      onAbort: () => new Error("cancelada"),
    });
    const neverComputed = (): Promise<never> => {
      throw new Error("no debía calcularse");
    };

    /**
     * Un cálculo que lee la fuente al empezar (`started`) y termina cuando la prueba lo suelta
     * (`finish`). La prueba espera `started` antes de mover el reloj: así "t0" es el instante
     * en que de verdad se leyó.
     */
    function stalled<T extends JsonValue>(read: T) {
      let finish: () => void = () => {};
      let begin: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      return {
        compute: async (): Promise<T> => {
          const seen = read;
          begin();
          await gate;
          return seen;
        },
        started,
        finish,
      };
    }

    it("el camino directo fecha al empezar: lo leído en t0 no se entrega después de su política, tras los cuatro pasos", async () => {
      // Política de 60 s. Un proceso detenido no renueva su reclamo, así que sus renovaciones
      // quedan sin responder (como las de un proceso congelado) hasta que la prueba termina.
      const { cache, clock, build } = await open();
      const policy = after(60 * SECOND);
      const key = keyOf("cuatro-pasos");
      let release: () => void = () => {};
      const frozen = new Promise<boolean>((resolve) => {
        release = () => resolve(false);
      });
      cleanups.push(async () => release());
      const stuck = build({
        cache: { ...cache, renewIfOwner: () => frozen },
        leaseMs: 90 * SECOND,
      });
      const t0 = clock.now();

      // 1. A lee la fuente en t0 y se detiene.
      const reading = stalled("lo que leyó A en t0");
      const servedA = stuck.serve(requestOf(key, reading.compute, policy));
      await reading.started;
      expect(await cache.get(resultNames(key).flight)).not.toBeUndefined();

      // 2. 100 s después, su reclamo venció: B lo toma, calcula y guarda lo nuevo.
      clock.advance(100 * SECOND);
      const b = await build({ leaseMs: 90 * SECOND }).serve(
        requestOf(key, async () => "lo que leyó B", policy),
      );
      expect([b.origin, b.value]).toEqual(["computed", "lo que leyó B"]);

      // 3. A vuelve, un segundo después. Se le entrega lo suyo, pero no se guarda: ya venció.
      clock.advance(1 * SECOND);
      reading.finish();
      const outcome = await servedA;
      expect([outcome.origin, outcome.value]).toEqual(["computed", "lo que leyó A en t0"]);
      expect(outcome.storedAt).toEqual(t0);
      expect((await build().read(key))?.value).toBe("lo que leyó B");

      // 4. A los 156 s de t0 se entrega lo de B, no lo que A leyó en t0.
      clock.advance(55 * SECOND);
      const later = await build().serve(requestOf(key, neverComputed, policy));
      expect([later.origin, later.value]).toEqual(["cache", "lo que leyó B"]);

      // Y lo de B vence en su hora (160 s): después se calcula de nuevo, no queda nada más viejo.
      clock.advance(4 * SECOND);
      const fresh = await build().serve(requestOf(key, async () => "lo nuevo", policy));
      expect([fresh.origin, fresh.value]).toEqual(["computed", "lo nuevo"]);
    });

    it("sin perder el reclamo, A sola detenida más que la política no deja nada guardado", async () => {
      const { clock, build } = await open();
      const policy = after(60 * SECOND);
      const key = keyOf("a-sola");
      const results = build();
      const reading = stalled("lo que leyó A en t0");
      const served = results.serve(requestOf(key, reading.compute, policy));
      await reading.started;
      clock.advance(100 * SECOND);
      reading.finish();
      expect((await served).value).toBe("lo que leyó A en t0");
      expect(await results.read(key)).toBeUndefined();
      // Quien llega después calcula: la caché no entrega lo leído hace 100 s.
      clock.advance(10 * SECOND);
      const next = await results.serve(requestOf(key, async () => "lo nuevo", policy));
      expect([next.origin, next.value]).toEqual(["computed", "lo nuevo"]);
    });

    it("por put, lo leído en t0 que vuelve después de su política tampoco se guarda ni pisa lo nuevo", async () => {
      const { clock, results } = await open();
      const policy = after(60 * SECOND);
      const key = keyOf("put-cuatro-pasos");
      const t0 = clock.now();
      clock.advance(100 * SECOND);
      await results.put({ ...key, expiresOf: policy, startedAt: clock.now() }, "lo que leyó B");
      clock.advance(1 * SECOND);
      await results.put({ ...key, expiresOf: policy, startedAt: t0 }, "lo que leyó A en t0");
      expect((await results.read(key))?.value).toBe("lo que leyó B");
      clock.advance(55 * SECOND);
      const later = await results.serve(requestOf(key, neverComputed, policy));
      expect([later.origin, later.value]).toEqual(["cache", "lo que leyó B"]);
    });

    it("lo que empezó antes de la hora de vencimiento y terminó después no se guarda", async () => {
      // Como "hasta una hora del día": lo que empezó a las 05:55 vale hasta las 06:00, aunque
      // termine a las 06:05. Fechado al terminar, valdría hasta las 07:00.
      const { clock, results } = await open();
      clock.set(new Date("2031-01-01T05:55:00.000Z"));
      const nextHour = (at: Date) => new Date((Math.floor(at.getTime() / 3600_000) + 1) * 3600_000);
      const key = keyOf("cruza-la-hora");
      const reading = stalled("leído a las 05:55");
      const served = results.serve(requestOf(key, reading.compute, nextHour));
      await reading.started;
      clock.advance(10 * 60 * SECOND);
      reading.finish();
      const outcome = await served;
      expect(outcome.value).toBe("leído a las 05:55");
      expect(outcome.expiresAt?.toISOString()).toBe("2031-01-01T06:00:00.000Z");
      expect(await results.read(key)).toBeUndefined();
    });

    it("un cálculo que termina dentro de su política se guarda, vale desde que empezó y se sirve hasta ahí", async () => {
      const { cache, clock, results } = await open();
      const policy = after(60 * SECOND);
      const key = keyOf("dentro-de-la-politica");
      const t0 = clock.now();
      const reading = stalled({ filas: 3 });
      const served = results.serve(requestOf(key, reading.compute, policy));
      await reading.started;
      clock.advance(30 * SECOND);
      reading.finish();
      const first = await served;
      expect([first.origin, first.value]).toEqual(["computed", { filas: 3 }]);
      expect(first.storedAt).toEqual(t0);
      expect(first.expiresAt).toEqual(new Date(t0.getTime() + 60 * SECOND));
      expect((await results.read(key))?.storedAt).toEqual(t0);

      // Vale hasta t0 + 60 s (no hasta t0 + 90 s, que sería fechado al terminar).
      clock.advance(29_999);
      const inside = await results.serve(requestOf(key, neverComputed, policy));
      expect([inside.origin, inside.value, inside.storedAt]).toEqual(["cache", { filas: 3 }, t0]);
      clock.advance(1);
      const edge = await results.serve(requestOf(key, async () => ({ filas: 4 }), policy));
      expect([edge.origin, edge.value]).toEqual(["computed", { filas: 4 }]);
      // También la entrada del adaptador vive hasta ahí: no queda nada que ya venció.
      const other = keyOf("entrada-del-adaptador");
      const slow = stalled("x");
      const servedOther = results.serve(requestOf(other, slow.compute, policy));
      await slow.started;
      clock.advance(30 * SECOND);
      slow.finish();
      await servedOther;
      expect(await cache.get(resultNames(other).entry)).not.toBeUndefined();
      clock.advance(30 * SECOND);
      expect(await cache.get(resultNames(other).entry)).toBeUndefined();
    });

    it("sin vencimiento, vale desde que empezó hasta el tope de vida de la instalación", async () => {
      const { clock, build } = await open();
      const results = build({ maxAgeMs: 3600 * SECOND });
      const key = keyOf("manual-con-tope");
      const t0 = clock.now();
      const reading = stalled("valor");
      const served = results.serve(requestOf(key, reading.compute, () => null));
      await reading.started;
      clock.advance(1000 * SECOND);
      reading.finish();
      await served;
      expect((await results.read(key))?.storedAt).toEqual(t0);
      // El tope se cuenta desde t0: a 3600 s ya no se entrega (fechado al terminar, duraría 1000 s más).
      clock.advance(2599 * SECOND);
      expect((await results.serve(requestOf(key, neverComputed, () => null))).origin).toBe("cache");
      clock.advance(1 * SECOND);
      expect(
        (
          await results.serve(
            requestOf(
              key,
              async () => "otro",
              () => null,
            ),
          )
        ).origin,
      ).toBe("computed");
    });

    it("sin vencimiento, lo que tardó más que el tope de vida no se guarda", async () => {
      const { clock, build } = await open();
      const results = build({ maxAgeMs: 3600 * SECOND });
      const key = keyOf("manual-pasado-el-tope");
      const reading = stalled("valor");
      const served = results.serve(requestOf(key, reading.compute, () => null));
      await reading.started;
      clock.advance(3600 * SECOND);
      reading.finish();
      expect((await served).value).toBe("valor");
      expect(await results.read(key)).toBeUndefined();
    });

    it("sin poder reclamar, quien calcula por su cuenta también fecha al empezar", async () => {
      // El camino directo se usa también cuando coordinar falla: la regla es la misma.
      const { cache, clock, build } = await open();
      const results = build({
        cache: {
          ...cache,
          setIfAbsent: () => {
            throw new Error("la caché no responde");
          },
        },
        onError: () => {},
      });
      const key = keyOf("sin-reclamo");
      const policy = after(60 * SECOND);
      const reading = stalled("leído en t0");
      const served = results.serve(requestOf(key, reading.compute, policy));
      await reading.started;
      clock.advance(100 * SECOND);
      reading.finish();
      expect((await served).value).toBe("leído en t0");
      expect(await build().read(key)).toBeUndefined();
    });
  });
}
