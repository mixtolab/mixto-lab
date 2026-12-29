/**
 * Suite of the expired in the result cache (task 31 of F1, ADR 0111). Each cache adapter runs it
 * with `describeResultCacheStale`, with the test clock (ADR 0042): all the time is moved by the
 * test, never a real wait.
 *
 * What it asserts, one sentence per test:
 * - without `staleMs` the expired is never delivered; with it, only while neither
 *   `expiry + staleMs`
 *   nor the installation's lifetime cap, which is absolute, has passed;
 * - the expired is delivered marked, without computing or claiming anything;
 * - the current and the expired live under different adapter keys: the usual entry, what
 *   is left of its policy; the copy for whoever asked for the expired, `staleMs` more. Both
 *   edges are counted by the cache service: a process with a slow clock does not receive the expired
 *   as current, nor receives it past its cap (ADR 0111, "Changes from the review");
 * - what is born expired is not saved;
 * - `refresh` takes the same owned claim as readers: at most one computes a key at a
 *   time, be it a refresh or a reader; it waits for nobody; and it leaves nothing saved if it fails.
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
  pruneResultFiles,
  type ResultCache,
  type ResultCacheOptions,
  type ResultKey,
  resultNames,
  type ServeRequest,
} from "../result-cache/result-cache";
import type { ManualClock } from "./clock";

export interface ResultCacheStaleTarget {
  /** The cache adapter, built with `clock` as its clock. */
  cache: Cache;
  clock: ManualClock;
  cleanup?: () => Promise<void>;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const keyOf = (text: string): ResultKey => ({
  workspaceId: randomUUID(),
  digest: createHash("sha256").update(text).digest("hex"),
});
const after = (ms: number) => (at: Date) => new Date(at.getTime() + ms);

export function describeResultCacheStale(
  name: string,
  create: () => Promise<ResultCacheStaleTarget>,
): void {
  describe(`caché de resultados ${name}: lo vencido`, () => {
    const cleanups: (() => Promise<void>)[] = [];
    afterEach(async () => {
      for (const done of cleanups.splice(0).reverse()) await done();
    });

    async function open(options: Partial<ResultCacheOptions> = {}) {
      const target = await create();
      const dir = await mkdtemp(join(tmpdir(), "mixto-qres-stale-"));
      cleanups.push(async () => {
        await rm(dir, { recursive: true, force: true });
        await target.cleanup?.();
      });
      const files = createDiskFileStore(dir);
      const build = (over: Partial<ResultCacheOptions> = {}): ResultCache =>
        createResultCache({
          cache: target.cache,
          files,
          inlineMaxBytes: 1024,
          maxAgeMs: 24 * HOUR,
          now: target.clock.now,
          // The wait of whoever does not claim is the only thing that uses real time: short.
          pollMs: { min: 1, max: 5 },
          ...options,
          ...over,
        });
      return { ...target, files, build, results: build() };
    }

    const requestOf = <T extends JsonValue>(
      key: ResultKey,
      compute: () => Promise<T>,
      expiresOf: (at: Date) => Date | null,
      staleMs?: number,
    ): ServeRequest<T> => ({
      ...key,
      compute,
      expiresOf,
      ...(staleMs === undefined ? {} : { staleMs }),
      waitMs: 5000,
      onTimeout: () => new Error("tiempo"),
      onAbort: () => new Error("cancelada"),
    });
    const neverComputed = (): Promise<never> => {
      throw new Error("no debía calcularse");
    };

    /** A computation that starts and finishes when the test releases it. */
    function stalled<T extends JsonValue>(value: T) {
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
          begin();
          await gate;
          return value;
        },
        started,
        finish,
      };
    }

    /** Saves a result under `key` with `policy`, and leaves the clock where it was. */
    async function seed(
      results: ResultCache,
      key: ResultKey,
      value: JsonValue,
      policy: (at: Date) => Date | null,
      staleMs?: number,
    ) {
      const served = await results.serve(requestOf(key, async () => value, policy, staleMs));
      expect(served.origin).toBe("computed");
    }

    // ── Delivering the expired ─────────────────────────────────────────────────────────────

    it("sin staleMs lo vencido no se entrega nunca: se calcula de nuevo", async () => {
      const { clock, results } = await open();
      const key = keyOf("sin-stale");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy);
      clock.advance(MINUTE + 1);
      const next = await results.serve(requestOf(key, async () => "nuevo", policy));
      expect([next.origin, next.value]).toEqual(["computed", "nuevo"]);
      // With staleMs at zero it is the same.
      clock.advance(MINUTE + 1);
      const zero = await results.serve(requestOf(key, async () => "otro", policy, 0));
      expect([zero.origin, zero.value]).toEqual(["computed", "otro"]);
    });

    it("con staleMs entrega lo vencido marcado, sin calcular ni reclamar nada", async () => {
      const { cache, clock, results } = await open();
      const key = keyOf("con-stale");
      const policy = after(MINUTE);
      const t0 = clock.now();
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(MINUTE + 30 * SECOND);
      const served = await results.serve(requestOf(key, neverComputed, policy, 10 * MINUTE));
      expect(served.origin).toBe("stale");
      expect(served.value).toBe("viejo");
      expect(served.storedAt).toEqual(t0);
      expect(served.expiresAt).toEqual(new Date(t0.getTime() + MINUTE));
      // Delivering the expired does not take the claim: the caller refreshes it, if they want.
      expect(await cache.get(resultNames(key).flight)).toBeUndefined();
      // While it is valid it is still "cache", not "stale".
      const other = keyOf("vigente");
      await seed(results, other, "vigente", policy, 10 * MINUTE);
      const live = await results.serve(requestOf(other, neverComputed, policy, 10 * MINUTE));
      expect([live.origin, live.value]).toEqual(["cache", "vigente"]);
    });

    it("lo vencido se entrega hasta vence + staleMs, y ni un instante más", async () => {
      const { clock, results } = await open();
      const key = keyOf("borde");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy, 5 * MINUTE);
      clock.advance(MINUTE + 5 * MINUTE - 1);
      const inside = await results.serve(requestOf(key, neverComputed, policy, 5 * MINUTE));
      expect(inside.origin).toBe("stale");
      clock.advance(1);
      const edge = await results.serve(requestOf(key, async () => "nuevo", policy, 5 * MINUTE));
      expect([edge.origin, edge.value]).toEqual(["computed", "nuevo"]);
    });

    it("el borde de lo que acepta quien lee vale aunque el adaptador guarde la entrada más tiempo", async () => {
      const { clock, results } = await open();
      const key = keyOf("borde-del-lector");
      const policy = after(MINUTE);
      // Whoever saved it let it live ten minutes more; whoever reads only accepts five.
      await results.put(
        { ...key, expiresOf: policy, startedAt: clock.now(), keepStaleMs: 10 * MINUTE },
        "viejo",
      );
      clock.advance(MINUTE + 5 * MINUTE - 1);
      expect((await results.serve(requestOf(key, neverComputed, policy, 5 * MINUTE))).origin).toBe(
        "stale",
      );
      clock.advance(1);
      const edge = await results.serve(requestOf(key, async () => "nuevo", policy, 5 * MINUTE));
      expect([edge.origin, edge.value]).toEqual(["computed", "nuevo"]);
    });

    it("lo vencido que el lector no acepta sigue sin entregarse aunque otro sí lo acepte", async () => {
      const { clock, results } = await open();
      const key = keyOf("dos-lectores");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(2 * MINUTE);
      const picky = await results.serve(requestOf(key, async () => "nuevo", policy));
      expect([picky.origin, picky.value]).toEqual(["computed", "nuevo"]);
    });

    it("el tope de vida de la instalación manda, también sobre lo vencido", async () => {
      const { clock, build } = await open();
      const results = build({ maxAgeMs: 2 * HOUR });
      const key = keyOf("tope");
      const policy = after(HOUR);
      await seed(results, key, "viejo", policy, 10 * HOUR);
      clock.advance(2 * HOUR - 1);
      const inside = await results.serve(requestOf(key, neverComputed, policy, 10 * HOUR));
      expect(inside.origin).toBe("stale");
      clock.advance(1);
      const edge = await results.serve(requestOf(key, async () => "nuevo", policy, 10 * HOUR));
      expect([edge.origin, edge.value]).toEqual(["computed", "nuevo"]);
    });

    it("una política que no vence no tiene qué entregar vencido: manda el tope de vida", async () => {
      const { clock, build } = await open();
      const results = build({ maxAgeMs: HOUR });
      const key = keyOf("manual");
      await seed(results, key, "valor", () => null, 10 * HOUR);
      clock.advance(HOUR - 1);
      const inside = await results.serve(requestOf(key, neverComputed, () => null, 10 * HOUR));
      expect(inside.origin).toBe("cache");
      clock.advance(1);
      const edge = await results.serve(
        requestOf(
          key,
          async () => "nuevo",
          () => null,
          10 * HOUR,
        ),
      );
      expect(edge.origin).toBe("computed");
    });

    it("la política de hoy decide: si hoy vence antes, lo guardado ya es vencido", async () => {
      const { clock, results } = await open();
      const key = keyOf("politica-de-hoy");
      await seed(results, key, "viejo", after(10 * MINUTE), 10 * MINUTE);
      clock.advance(2 * MINUTE);
      const sinceShorter = await results.serve(
        requestOf(key, neverComputed, after(MINUTE), 10 * MINUTE),
      );
      expect(sinceShorter.origin).toBe("stale");
    });

    // ── Saving with staleMs ────────────────────────────────────────────────────────────────

    it("la entrada vive en el adaptador lo que su política, con o sin staleMs; la copia para lo vencido, staleMs más", async () => {
      const { cache, clock, results } = await open();
      const policy = after(MINUTE);
      const withStale = keyOf("vive-mas");
      const without = keyOf("vive-justo");
      await seed(results, withStale, "a", policy, 5 * MINUTE);
      await seed(results, without, "b", policy);
      // Without staleMs there is no copy.
      expect(await cache.get(resultNames(without).stale)).toBeUndefined();
      clock.advance(MINUTE - 1);
      expect(await cache.get(resultNames(withStale).entry)).not.toBeUndefined();
      expect(await cache.get(resultNames(without).entry)).not.toBeUndefined();
      clock.advance(1);
      // With the policy expired, the entry is no longer there for anyone: not the one saved with
      // staleMs either.
      expect(await cache.get(resultNames(withStale).entry)).toBeUndefined();
      expect(await cache.get(resultNames(without).entry)).toBeUndefined();
      clock.advance(5 * MINUTE - 1);
      expect(await cache.get(resultNames(withStale).stale)).not.toBeUndefined();
      clock.advance(1);
      expect(await cache.get(resultNames(withStale).stale)).toBeUndefined();
    });

    it("lo que nace vencido no se guarda, por grande que sea staleMs", async () => {
      const { clock, results } = await open();
      const key = keyOf("nace-vencido");
      const policy = after(MINUTE);
      const reading = stalled("leído al empezar");
      const served = results.serve(requestOf(key, reading.compute, policy, 10 * HOUR));
      await reading.started;
      clock.advance(2 * MINUTE);
      reading.finish();
      expect((await served).value).toBe("leído al empezar");
      expect(await results.read(key)).toBeUndefined();
      // Through put, the same.
      const startedAt = new Date(clock.now().getTime() - 2 * MINUTE);
      await results.put({ ...key, expiresOf: policy, startedAt, keepStaleMs: 10 * HOUR }, "x");
      expect(await results.read(key)).toBeUndefined();
    });

    it("quien guarda para los demás sin aceptar lo vencido (keepStaleMs) calcula, y lo que guarda otro lo recibe vencido", async () => {
      const { clock, results } = await open();
      const key = keyOf("guarda-para-otros");
      const policy = after(MINUTE);
      // The prewarming: it does not receive the expired, but what it computes has to be able to be
      // delivered that way.
      const first = await results.serve({
        ...requestOf(key, async () => "calentado", policy),
        keepStaleMs: 5 * MINUTE,
      });
      expect(first.origin).toBe("computed");
      clock.advance(2 * MINUTE);
      const again = await results.serve({
        ...requestOf(key, async () => "calentado de nuevo", policy),
        keepStaleMs: 5 * MINUTE,
      });
      expect([again.origin, again.value]).toEqual(["computed", "calentado de nuevo"]);
      clock.advance(2 * MINUTE);
      const reader = await results.serve(requestOf(key, neverComputed, policy, 5 * MINUTE));
      expect([reader.origin, reader.value]).toEqual(["stale", "calentado de nuevo"]);
    });

    it("por put con keepStaleMs lo guardado también se entrega vencido y vive más", async () => {
      const { cache, clock, results } = await open();
      const key = keyOf("put-stale");
      const policy = after(MINUTE);
      await results.put(
        { ...key, expiresOf: policy, startedAt: clock.now(), keepStaleMs: 5 * MINUTE },
        "por put",
      );
      clock.advance(3 * MINUTE);
      const served = await results.serve(requestOf(key, neverComputed, policy, 5 * MINUTE));
      expect([served.origin, served.value]).toEqual(["stale", "por put"]);
      expect(await cache.get(resultNames(key).entry)).toBeUndefined();
      expect(await cache.get(resultNames(key).stale)).not.toBeUndefined();
    });

    // ── The edges are counted by the cache service, not each process's clock ────────────────

    /** Another instance on the same cache, with its process clock behind by `lagMs`. */
    const lagging = (
      target: { clock: ManualClock; build: (over?: Partial<ResultCacheOptions>) => ResultCache },
      lagMs: number,
    ) => target.build({ now: () => new Date(target.clock.now().getTime() - lagMs) });

    it("un proceso con el reloj atrasado no recibe lo vencido como vigente, se haya guardado con staleMs o no", async () => {
      const target = await open();
      const { clock, results } = target;
      const policy = after(MINUTE);
      const late = lagging(target, 2 * MINUTE);
      for (const keepStaleMs of [undefined, 10 * MINUTE]) {
        const key = keyOf(`reloj-atrasado-${keepStaleMs}`);
        await results.put(
          {
            ...key,
            expiresOf: policy,
            startedAt: clock.now(),
            ...(keepStaleMs === undefined ? {} : { keepStaleMs }),
          },
          "viejo",
        );
        // It expired 30 seconds ago for the service; for the slow process it would have a minute and a
        // half left.
        clock.advance(MINUTE + 30 * SECOND);
        // Whoever did not ask for the expired computes: they find nothing past its policy.
        const picky = await late.serve(requestOf(key, async () => "nuevo", policy));
        expect([picky.origin, picky.value]).toEqual(["computed", "nuevo"]);
        expect(await late.read(key)).toMatchObject({ value: "nuevo" });
      }
    });

    it("con el reloj atrasado y staleMs, lo vencido nunca sale sin marca; y sale marcado cuando ese reloj también lo da por vencido", async () => {
      const target = await open();
      const { clock, results } = target;
      const policy = after(MINUTE);
      const late = lagging(target, 2 * MINUTE);
      const key = keyOf("reloj-atrasado-con-stale");
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(MINUTE + 30 * SECOND);
      // For the service it expired; for this process not: it does not deliver it as current or
      // expired, it computes.
      let computed = 0;
      const early = await late.serve(
        requestOf(
          key,
          async () => {
            computed += 1;
            return "nuevo";
          },
          policy,
          10 * MINUTE,
        ),
      );
      expect([early.origin, early.value, computed]).toEqual(["computed", "nuevo", 1]);
      // What it saved expires in turn; when its clock also gives it as expired, it delivers it
      // marked.
      clock.advance(MINUTE + 2 * MINUTE + 1);
      const marked = await late.serve(requestOf(key, neverComputed, policy, 10 * MINUTE));
      expect([marked.origin, marked.value]).toEqual(["stale", "nuevo"]);
    });

    it("con el reloj atrasado, lo vencido no se entrega pasado su tope: lo cuenta el servicio", async () => {
      const target = await open();
      const { clock, results } = target;
      const policy = after(MINUTE);
      const late = lagging(target, 2 * MINUTE);
      const key = keyOf("tope-con-reloj-atrasado");
      await seed(results, key, "viejo", policy, 5 * MINUTE);
      // For the service expiry + cap passed; for the slow process two minutes would be missing.
      clock.advance(MINUTE + 5 * MINUTE);
      const served = await late.serve(requestOf(key, async () => "nuevo", policy, 5 * MINUTE));
      expect([served.origin, served.value]).toEqual(["computed", "nuevo"]);
    });

    it("bajar el tope de vida después de guardar también corta lo vencido", async () => {
      const { clock, build } = await open();
      const key = keyOf("tope-de-vida-bajado");
      const policy = after(HOUR);
      // It was saved when the installation let things live a day.
      await seed(build({ maxAgeMs: 24 * HOUR }), key, "viejo", policy, 10 * HOUR);
      const lowered = build({ maxAgeMs: 2 * HOUR });
      clock.advance(2 * HOUR - 1);
      const inside = await lowered.serve(requestOf(key, neverComputed, policy, 10 * HOUR));
      expect(inside.origin).toBe("stale");
      clock.advance(1);
      const edge = await lowered.serve(requestOf(key, async () => "nuevo", policy, 10 * HOUR));
      expect([edge.origin, edge.value]).toEqual(["computed", "nuevo"]);
    });

    it("la copia para lo vencido no vive en el adaptador más que el tope de vida, contado desde que se empezó a calcular", async () => {
      const { cache, clock, build } = await open();
      const results = build({ maxAgeMs: 2 * HOUR });
      const key = keyOf("copia-y-tope-de-vida");
      // It started computing half an hour ago: it has an hour and a half of life left, not two.
      const startedAt = new Date(clock.now().getTime() - 30 * MINUTE);
      await results.put({ ...key, expiresOf: after(HOUR), startedAt, keepStaleMs: 10 * HOUR }, "x");
      clock.advance(90 * MINUTE - 1);
      expect(await cache.get(resultNames(key).stale)).not.toBeUndefined();
      clock.advance(1);
      expect(await cache.get(resultNames(key).stale)).toBeUndefined();
    });

    it("guardar sin keepStaleMs borra la copia anterior: lo vencido que se entrega es siempre de lo último que se guardó", async () => {
      const { cache, clock, results } = await open();
      const key = keyOf("copia-al-dia");
      const policy = after(MINUTE);
      await seed(results, key, "primero", policy, 10 * MINUTE);
      clock.advance(MINUTE + 1);
      // With the option off it is computed and saved without a copy: that of the previous result
      // goes away.
      const second = await results.serve(requestOf(key, async () => "segundo", policy));
      expect(second.origin).toBe("computed");
      expect(await cache.get(resultNames(key).stale)).toBeUndefined();
      clock.advance(MINUTE + 1);
      // Turning the option on now does not bring back "primero".
      const third = await results.serve(requestOf(key, async () => "tercero", policy, 10 * MINUTE));
      expect([third.origin, third.value]).toEqual(["computed", "tercero"]);
    });

    it("un resultado grande: la limpieza no borra su archivo mientras viva la copia para lo vencido; evict borra las dos", async () => {
      const { cache, clock, results, files } = await open();
      const key = keyOf("grande");
      const policy = after(MINUTE);
      // More than `inlineMaxBytes` already compressed: it goes to the file store.
      const big = Array.from({ length: 400 }, () => randomUUID());
      await seed(results, key, big, policy, 5 * MINUTE);
      clock.advance(MINUTE + 1);
      expect(await cache.get(resultNames(key).entry)).toBeUndefined();
      expect(await pruneResultFiles(cache, files)).toBe(0);
      const served = await results.serve(requestOf(key, neverComputed, policy, 5 * MINUTE));
      expect([served.origin, served.value]).toEqual(["stale", big]);
      await results.evict(key);
      expect(await cache.get(resultNames(key).stale)).toBeUndefined();
      // Without entry or copy, the file of another large result no longer has anyone to use it.
      const other = keyOf("grande-sin-nadie");
      await seed(results, other, big, policy, 5 * MINUTE);
      clock.advance(MINUTE + 5 * MINUTE);
      expect(await pruneResultFiles(cache, files)).toBe(1);
    });

    // ── Refreshing ─────────────────────────────────────────────────────────────────────────

    it("el refresco calcula, guarda con la misma regla de fechado y el siguiente lector recibe lo nuevo vigente", async () => {
      const { clock, results } = await open();
      const key = keyOf("refresco");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(2 * MINUTE);
      const t1 = clock.now();
      const outcome = await results.refresh({
        ...key,
        expiresOf: policy,
        keepStaleMs: 10 * MINUTE,
        compute: async () => "nuevo",
      });
      expect(outcome).toEqual({ kind: "computed" });
      const next = await results.serve(requestOf(key, neverComputed, policy, 10 * MINUTE));
      expect([next.origin, next.value, next.storedAt]).toEqual(["cache", "nuevo", t1]);
    });

    it("el refresco no calcula si ya hay algo vigente", async () => {
      const { results } = await open();
      const key = keyOf("refresco-vigente");
      const policy = after(MINUTE);
      await seed(results, key, "vigente", policy, MINUTE);
      const outcome = await results.refresh({
        ...key,
        expiresOf: policy,
        compute: neverComputed,
      });
      expect(outcome).toEqual({ kind: "fresh" });
    });

    it("dos refrescos de la misma llave a la vez calculan una sola vez; el otro no espera", async () => {
      const { cache, clock, build } = await open();
      const key = keyOf("dos-refrescos");
      const policy = after(MINUTE);
      await seed(build(), key, "viejo", policy, 10 * MINUTE);
      clock.advance(2 * MINUTE);
      const first = stalled("nuevo");
      let computed = 0;
      const a = build().refresh({
        ...key,
        expiresOf: policy,
        compute: async () => {
          computed += 1;
          return first.compute();
        },
      });
      await first.started;
      // The claim is set; the second (from "another instance") leaves without computing or waiting.
      expect(await cache.get(resultNames(key).flight)).not.toBeUndefined();
      const b = await build().refresh({
        ...key,
        expiresOf: policy,
        compute: async () => {
          computed += 1;
          return "otro";
        },
      });
      expect(b).toEqual({ kind: "busy" });
      first.finish();
      expect(await a).toEqual({ kind: "computed" });
      expect(computed).toBe(1);
      // On finishing it releases the claim.
      expect(await cache.get(resultNames(key).flight)).toBeUndefined();
    });

    it("un refresco y un lector que ya no recibe lo vencido comparten el reclamo: se calcula una vez", async () => {
      const { clock, build } = await open();
      const key = keyOf("refresco-y-lector");
      const policy = after(MINUTE);
      await seed(build(), key, "viejo", policy, MINUTE);
      // The expiry and the expired window passed: the reader would have to compute.
      clock.advance(10 * MINUTE);
      const slow = stalled("lo que calculó el refresco");
      let computed = 0;
      const refreshing = build().refresh({
        ...key,
        expiresOf: policy,
        compute: async () => {
          computed += 1;
          return slow.compute();
        },
      });
      await slow.started;
      const reader = build().serve(
        requestOf(
          key,
          async () => {
            computed += 1;
            return "lo que calculó el lector";
          },
          policy,
          MINUTE,
        ),
      );
      // The reader waits for the refresh instead of computing alongside.
      await new Promise((resolve) => setTimeout(resolve, 30));
      slow.finish();
      const served = await reader;
      expect(served.value).toBe("lo que calculó el refresco");
      expect(await refreshing).toEqual({ kind: "computed" });
      expect(computed).toBe(1);
    });

    it("si el refresco falla no se guarda nada, el reclamo queda libre y lo vencido se sigue entregando", async () => {
      const { cache, clock, results } = await open();
      const key = keyOf("refresco-falla");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(2 * MINUTE);
      await expect(
        results.refresh({
          ...key,
          expiresOf: policy,
          keepStaleMs: 10 * MINUTE,
          compute: async () => {
            throw new Error("la fuente falló");
          },
        }),
      ).rejects.toThrow("la fuente falló");
      expect(await cache.get(resultNames(key).flight)).toBeUndefined();
      const served = await results.serve(requestOf(key, neverComputed, policy, 10 * MINUTE));
      expect([served.origin, served.value]).toEqual(["stale", "viejo"]);
    });

    it("si quien refrescaba murió, su reclamo vence solo y otro refresca", async () => {
      const { cache, clock, results } = await open();
      const key = keyOf("refresco-muerto");
      const policy = after(MINUTE);
      await seed(results, key, "viejo", policy, 10 * MINUTE);
      clock.advance(2 * MINUTE);
      // A process that died left its claim set, with nobody to renew it.
      await cache.setIfAbsent(resultNames(key).flight, "proceso-muerto", { ttlMs: 15 * SECOND });
      expect(await results.refresh({ ...key, expiresOf: policy, compute: neverComputed })).toEqual({
        kind: "busy",
      });
      clock.advance(15 * SECOND + 1);
      expect(
        await results.refresh({ ...key, expiresOf: policy, compute: async () => "nuevo" }),
      ).toEqual({ kind: "computed" });
    });

    it("un refresco que empezó antes de vencer la política y terminó después no guarda lo vencido", async () => {
      const { clock, results } = await open();
      const key = keyOf("refresco-lento");
      const policy = after(MINUTE);
      const slow = stalled("leído al empezar");
      const refreshing = results.refresh({ ...key, expiresOf: policy, compute: slow.compute });
      await slow.started;
      clock.advance(2 * MINUTE);
      slow.finish();
      expect(await refreshing).toEqual({ kind: "computed" });
      expect(await results.read(key)).toBeUndefined();
    });

    it("si no se puede reclamar, no calcula nada y lo dice", async () => {
      const { cache, clock, build } = await open();
      const key = keyOf("sin-reclamo");
      const broken = build({
        cache: {
          ...cache,
          setIfAbsent: () => Promise.reject(new Error("la caché no responde")),
        },
      });
      const outcome = await broken.refresh({
        ...key,
        expiresOf: after(MINUTE),
        compute: neverComputed,
      });
      expect(outcome).toEqual({ kind: "unavailable" });
      expect(clock.now()).toBeInstanceOf(Date);
    });
  });
}
