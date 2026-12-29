/**
 * Suite of what those waiting for a computation receive in the result cache (ADR 0130). Each cache
 * adapter runs it with `describeResultCacheDelivery`, with TWO instances of the result cache on the
 * same service (each with its own adapter client) and on the same file store, as in an installation
 * with two processes. All the cache time is moved by the test clock (ADR 0042) and the waits are
 * built with gates, not with time: in a burst each request runs in its own instance (spread between
 * the two clients) and the computation finishes when the others are already waiting for it (`crowd`,
 * review), not after a pause. With code that delivers nothing, those tests go red for what they
 * assert, not for hanging. Nor is the waiting deadline real: in the test of the five-computation
 * deadline it is counted by a clock the test moves (`waitClock`; a 200 ms computation, a 1 s
 * deadline). Without the delivery it always fails (twenty computations in a row), and with it there
 * are four computations of margin to spare, however long the machine takes (ADR 0168).
 *
 * What it asserts:
 * - Those waiting receive that computation, even if it lasted longer than the policy and was not
 *   saved: one query, and none fails for time.
 * - Nothing expired enters the cache: whoever arrives after the computation finished computes
 *   again, also if releasing the claim failed and it was left set.
 * - Each wait receives what comes from ITS computation, never from another, and what is lost (the
 *   delivery, its
 *   file, its deadline) ends in computing: one query too many, never someone else's result.
 * - If whoever computes fails or is canceled, those waiting do not receive its error.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryCache } from "../cache/memory";
import type { Cache, JsonValue } from "../cache/types";
import { createDiskFileStore } from "../files/disk";
import type { FileStore } from "../files/types";
import {
  createResultCache,
  DELIVERY_FOLDER,
  deliveryNames,
  pruneResultFiles,
  type ResultCache,
  type ResultCacheOptions,
  type ResultKey,
  resultNames,
  type ServeRequest,
} from "../result-cache/result-cache";
import type { ManualClock } from "./clock";

export interface ResultCacheDeliveryTarget {
  /** The first instance's adapter, built with `clock` as its clock. */
  cache: Cache;
  /** The second one's: another client of the same service, with the same clock. */
  peer: Cache;
  clock: ManualClock;
  cleanup?: () => Promise<void>;
}

const SECOND = 1000;
const keyOf = (text: string): ResultKey => ({
  workspaceId: randomUUID(),
  digest: createHash("sha256").update(text).digest("hex"),
});
const after = (ms: number) => (at: Date) => new Date(at.getTime() + ms);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export function describeResultCacheDelivery(
  name: string,
  create: () => Promise<ResultCacheDeliveryTarget>,
): void {
  describe(`caché de resultados ${name}: lo que reciben los que esperan`, () => {
    const cleanups: (() => Promise<void>)[] = [];
    // What is written if the test fails, also by deadline. It is looked at BEFORE cleaning:
    // afterwards, what was waiting may already have finished or been cut, and it would not be known
    // what state it was in.
    const reports: (() => string)[] = [];
    afterEach(async ({ task }) => {
      const said = reports.splice(0);
      if (task.result?.state === "fail") console.error(said.map((report) => report()).join("\n"));
      for (const done of cleanups.splice(0).reverse()) await done();
    });

    async function open(options: Partial<ResultCacheOptions> = {}) {
      const target = await create();
      const dir = await mkdtemp(join(tmpdir(), "mixto-qres-delivery-"));
      const files: FileStore = createDiskFileStore(dir);
      // What the result cache notes through `onError` cuts nothing (it goes on without
      // coordinating, or computes again): it is gathered. Apart from that, the cache operations
      // that have not answered: the cache waits 5 s for them (`operationMs`), the same as a test
      // lasts, so one that does not come back cuts the test before the cache gets to note it.
      const errors: string[] = [];
      const unanswered = new Map<symbol, { what: string; since: number }>();
      reports.push(() => {
        const pending = [...unanswered.values()].map(
          ({ what, since }) => `${what}, hace ${Math.round(performance.now() - since)} ms`,
        );
        return (
          `La caché anotó:\n${errors.join("\n") || "nada"}\n` +
          `Operaciones de la caché sin respuesta:\n${pending.join("\n") || "ninguna"}`
        );
      });
      const tracked = (on: Cache, client: string): Cache => {
        const ask = <T>(operation: string, key: string, work: Promise<T>): Promise<T> => {
          const id = Symbol();
          unanswered.set(id, { what: `${client} ${operation} ${key}`, since: performance.now() });
          return work.finally(() => unanswered.delete(id));
        };
        return {
          ...on,
          get: <T extends JsonValue = JsonValue>(key: string) => ask("get", key, on.get<T>(key)),
          set: (key, value, over) => ask("set", key, on.set(key, value, over)),
          setIfAbsent: (key, value, over) =>
            ask("setIfAbsent", key, on.setIfAbsent(key, value, over)),
          renewIfOwner: (key, owner, over) =>
            ask("renewIfOwner", key, on.renewIfOwner(key, owner, over)),
          releaseIfOwner: (key, owner) => ask("releaseIfOwner", key, on.releaseIfOwner(key, owner)),
          delete: (key) => ask("delete", key, on.delete(key)),
        };
      };
      const cache = tracked(target.cache, "cliente 1");
      const peer = tracked(target.peer, "cliente 2");
      cleanups.push(async () => {
        await rm(dir, { recursive: true, force: true });
        await target.cleanup?.();
      });
      const build = (
        over: Partial<ResultCacheOptions> & { on?: Cache; store?: FileStore } = {},
      ): ResultCache => {
        const { on, store, ...rest } = over;
        return createResultCache({
          cache: on ?? cache,
          files: store ?? files,
          inlineMaxBytes: 1024,
          maxAgeMs: 24 * 3600 * SECOND,
          now: target.clock.now,
          pollMs: { min: 5, max: 20 },
          // The test clock jumps more than any claim while it "computes": in a real installation
          // whoever computes renews it; here there are no beats to do it, and a claim expired by
          // the jump would let another in to compute alongside.
          leaseMs: 1000 * 3600 * SECOND,
          onError: (event, error) => errors.push(`${event}: ${inspect(error)}`),
          ...options,
          ...rest,
        });
      };
      // The two instances: each with its client of the service.
      const a = build();
      const b = build({ on: peer });
      return { ...target, cache, peer, files, build, a, b, instances: [a, b] };
    }

    const requestOf = <T extends JsonValue>(
      key: ResultKey,
      compute: () => Promise<T>,
      over: Partial<ServeRequest<T>> = {},
    ): ServeRequest<T> => ({
      ...key,
      compute,
      expiresOf: after(60 * SECOND),
      waitMs: 10 * SECOND,
      onTimeout: () => new Error("tiempo"),
      onAbort: () => new Error("cancelada"),
      ...over,
    });
    const neverComputed = (): Promise<never> => {
      throw new Error("no debía calcularse");
    };

    /**
     * A group of equal requests that can be counted. Each runs in its own instance of the result
     * cache, spread between the two clients of the service, on a client that counts the claims it
     * loses. With that a computation waits, without measuring time, for all the other pending
     * requests to be waiting for it (`allWaiting`): "those waiting" are exactly those, however long
     * the service or the machine takes. Before, the computation slept from 20 to 100 ms and the
     * test passed only if all managed to look in that while.
     *
     * "Waiting for it" is having lost the claim twice since this computation started: a whole
     * waiting turn against this owner. Between one lost claim and the next, the request looks at
     * the owner and its delivery (not yet published), so by the second it already follows it. No
     * read of the delivery is looked at on purpose: code that delivers nothing, like the previous
     * one, also meets that, and there these tests go red for what they assert (twenty queries, or
     * those that fail for time), not because the computation does not finish.
     *
     * Whoever is computing their own does not count as pending either: they are not going to claim
     * again. It happens if their claim fails (they compute without coordinating): without this, the
     * owner waited for them and they for the owner, and the test was cut by deadline without saying
     * why.
     */
    function crowd(
      opened: Awaited<ReturnType<typeof open>>,
      key: ResultKey,
      size: number,
      over: { wrap?: (cache: Cache) => Cache; store?: FileStore } = {},
    ) {
      const flight = resultNames(key).flight;
      const lost = Array.from({ length: size }, () => 0);
      const settled = new Set<number>();
      const computing = new Set<number>();
      let changed = deferred();
      const touch = () => {
        changed.resolve();
        changed = deferred();
      };
      // If the test fails: what state each request was in.
      reports.push(() => {
        const state = lost.map((count, i) => {
          const what = settled.has(i) ? "terminó" : computing.has(i) ? "calcula" : "espera";
          return `${i} ${what} (perdió ${count})`;
        });
        return `Peticiones del grupo:\n${state.join("\n")}`;
      });
      const instances = lost.map((_, i) => {
        const base = i % 2 === 0 ? opened.cache : opened.peer;
        const inner = over.wrap ? over.wrap(base) : base;
        return opened.build({
          ...(over.store ? { store: over.store } : {}),
          on: {
            ...inner,
            async setIfAbsent(name, value, options) {
              const claimed = await inner.setIfAbsent(name, value, options);
              if (name === flight && !claimed) {
                lost[i] = (lost[i] ?? 0) + 1;
                touch();
              }
              return claimed;
            },
          },
        });
      });
      return {
        /** Launches request number `i` of the group. */
        serve<T extends JsonValue>(i: number, request: ServeRequest<T>) {
          const work = (instances[i] as ResultCache).serve({
            ...request,
            compute: () => {
              computing.add(i);
              touch();
              return request.compute();
            },
          });
          const done = () => {
            settled.add(i);
            touch();
          };
          work.then(done, done);
          return work;
        },
        /**
         * From the computation of request `i`: waits until each of the others, if still pending and
         * not computing, has lost the claim twice from this moment.
         */
        async allWaiting(i: number): Promise<void> {
          const from = [...lost];
          for (;;) {
            const next = changed.promise;
            const waiting = lost.every(
              (count, j) =>
                j === i || settled.has(j) || computing.has(j) || count - (from[j] ?? 0) >= 2,
            );
            if (waiting) return;
            await next;
          }
        },
      };
    }

    /**
     * A burst of equal requests spread between the two instances, over a computation that takes
     * `computeMs` of the cache clock and finishes when all the others are already waiting for it
     * (`whileComputing` runs at that moment, for the test that moves another clock). Each
     * computation returns its number: whoever receives `{ n: 1 }` received the first computation.
     */
    async function herd(
      opened: Awaited<ReturnType<typeof open>>,
      input: {
        key: ResultKey;
        requests: number;
        computeMs: number;
        policyMs: number;
        waitMs: number;
        whileComputing?: () => void;
        over?: Partial<ServeRequest<JsonValue>>;
      },
    ) {
      let computes = 0;
      const group = crowd(opened, input.key, input.requests);
      const computeOf = (i: number) => async (): Promise<JsonValue> => {
        computes += 1;
        const mine = computes;
        await group.allWaiting(i);
        input.whileComputing?.();
        opened.clock.advance(input.computeMs);
        return { n: mine };
      };
      const settled = await Promise.allSettled(
        Array.from({ length: input.requests }, (_, i) =>
          group.serve(
            i,
            requestOf(input.key, computeOf(i), {
              expiresOf: after(input.policyMs),
              waitMs: input.waitMs,
              ...input.over,
            }),
          ),
        ),
      );
      // The computation of whoever arrives afterwards, when nobody is waiting any more: it waits
      // for nobody.
      const compute = async (): Promise<JsonValue> => {
        computes += 1;
        opened.clock.advance(input.computeMs);
        return { n: computes };
      };
      return { computes: () => computes, settled, compute };
    }

    it("veinte peticiones con dos instancias y un cálculo más largo que la política: una consulta", async () => {
      const opened = await open();
      const key = keyOf("manada");
      const run = await herd(opened, {
        key,
        requests: 20,
        computeMs: 100 * SECOND,
        policyMs: 60 * SECOND,
        waitMs: 10 * SECOND,
      });
      expect(run.computes()).toBe(1);
      const served = run.settled.map((s) => (s.status === "fulfilled" ? s.value : undefined));
      expect(served.every((s) => s !== undefined)).toBe(true);
      // All receive the same computation, the one that started reading the source.
      expect(new Set(served.map((s) => JSON.stringify(s?.value)))).toEqual(
        new Set([JSON.stringify({ n: 1 })]),
      );
      expect(served.filter((s) => s?.origin === "computed")).toHaveLength(1);
      expect(served.filter((s) => s?.origin === "cache")).toHaveLength(19);
      // Dated at the start, like the first (decision of the team on 22-Nov-2026).
      expect(new Set(served.map((s) => s?.storedAt.getTime())).size).toBe(1);
      // And nothing expired entered the cache.
      expect(await opened.a.read(key)).toBeUndefined();
      expect(await opened.cache.get(resultNames(key).entry)).toBeUndefined();
    });

    it("con un plazo de espera de cinco cálculos, ninguna falla por tiempo", async () => {
      // The waiting deadline is counted by a clock the test moves, and each computation moves it
      // forward 200 ms: five fit within the 1000 deadline. Without the delivery each request
      // computes again, in line, and after the fifth computation those left are cut for time.
      // Before, the computation slept a real 200 ms against a real 1000 ms deadline, and what the
      // burst took to be waiting counted within that deadline: with the machine loaded, almost all
      // were cut (ADR 0168).
      let waited = 0;
      const opened = await open({ waitClock: () => waited });
      const run = await herd(opened, {
        key: keyOf("manada-plazo"),
        requests: 20,
        computeMs: 100 * SECOND,
        policyMs: 60 * SECOND,
        waitMs: 1000,
        whileComputing: () => {
          waited += 200;
        },
      });
      expect(run.settled.filter((s) => s.status === "rejected")).toHaveLength(0);
      expect(run.computes()).toBe(1);
    });

    it("una petición que llega después de que el cálculo vencido terminó calcula de nuevo: nada vencido entró", async () => {
      const opened = await open();
      const key = keyOf("llega-despues");
      const run = await herd(opened, {
        key,
        requests: 6,
        computeMs: 100 * SECOND,
        policyMs: 60 * SECOND,
        waitMs: 10 * SECOND,
      });
      expect(run.computes()).toBe(1);
      for (const [i, instance] of opened.instances.entries()) {
        const late = await instance.serve(
          requestOf(key, run.compute, { expiresOf: after(60 * SECOND) }),
        );
        // It computed by itself: it did not receive the delivery of the computation that had
        // already finished.
        expect([late.origin, late.value]).toEqual(["computed", { n: i + 2 }]);
      }
      expect(run.computes()).toBe(3);
      expect(await opened.a.read(key)).toBeUndefined();
    });

    it("un cálculo que termina con menos vida que una vuelta de espera: una sola consulta", async () => {
      // The result enters the cache with 5 ms of life and expires before the one waiting looks
      // again: without delivery, each would compute again. The test moves the clock as soon as the
      // entry is saved, so it does not depend on how long any turn takes or on who managed to read
      // it in those 5 ms (before it moved it on the next read, and with a slow service that read
      // might never arrive: review).
      const opened = await open();
      const key = keyOf("poca-vida");
      let stored = false;
      const watched = (cache: Cache): Cache => ({
        ...cache,
        async set(name, value, options) {
          await cache.set(name, value, options);
          if (name === resultNames(key).entry) {
            stored = true;
            opened.clock.advance(100);
          }
        },
      });
      const group = crowd(opened, key, 20, { wrap: watched });
      let computes = 0;
      const computeOf = (i: number) => async (): Promise<JsonValue> => {
        computes += 1;
        await group.allWaiting(i);
        opened.clock.advance(995);
        return { n: computes };
      };
      const settled = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) =>
          group.serve(i, requestOf(key, computeOf(i), { expiresOf: after(1000) })),
        ),
      );
      expect(stored).toBe(true);
      // It entered and already expired: what those waiting received did not come from there.
      expect(await opened.cache.get(resultNames(key).entry)).toBeUndefined();
      expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
      expect(computes).toBe(1);
    });

    it("el que calcula con `keep` en falso también entrega a los que esperaban", async () => {
      const opened = await open();
      const key = keyOf("keep-falso");
      const run = await herd(opened, {
        key,
        requests: 10,
        computeMs: 0,
        policyMs: 60 * SECOND,
        waitMs: 10 * SECOND,
        over: { keep: async () => false },
      });
      expect(run.computes()).toBe(1);
      expect(run.settled.filter((s) => s.status === "rejected")).toHaveLength(0);
      // `keep` said not to save it: nothing entered.
      expect(await opened.a.read(key)).toBeUndefined();
    });

    it("si a una le falla el reclamo, calcula por su cuenta y las demás igual reciben un solo cálculo", async () => {
      const opened = await open();
      const key = keyOf("reclamo-fallido");
      const flight = resultNames(key).flight;
      // The second claim requested fails without reaching the cache: the first is already on the
      // way.
      let claims = 0;
      const failing = (cache: Cache): Cache => ({
        ...cache,
        async setIfAbsent(name, value, options) {
          if (name === flight && claims++ === 1) throw new Error("la caché no contestó");
          return cache.setIfAbsent(name, value, options);
        },
      });
      const group = crowd(opened, key, 10, { wrap: failing });
      let computes = 0;
      const settled = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          group.serve(
            i,
            requestOf(
              key,
              async () => {
                const mine = ++computes;
                await group.allWaiting(i);
                return { n: mine };
              },
              // Nothing is saved: what reaches the others is only the delivery of whoever won. With
              // what was saved, who receives what would depend on which of the two finishes first.
              { keep: async () => false },
            ),
          ),
        ),
      );
      // The one that could not coordinate and the one that won the claim: two computations, and the
      // other eight receive that of the second.
      expect(computes).toBe(2);
      const received = [1, 2].map((n) => settled.filter((s) => s.value.n === n).length);
      expect(received.sort()).toEqual([1, 9]);
    });

    /** A cache that does not let the second read of the entry through until the test says so. */
    function gatedReads(cache: Cache, key: ResultKey) {
      const reached = deferred();
      const open = deferred();
      let reads = 0;
      const gated: Cache = {
        ...cache,
        async get(name) {
          if (name === resultNames(key).entry) {
            reads += 1;
            // The first read is the one before claiming; the second, that of the first waiting
            // turn, which arrives after having seen whose the claim is.
            if (reads === 2) {
              reached.resolve();
              await open.promise;
            }
          }
          return cache.get(name);
        },
      };
      return { gated, reached: reached.promise, release: open.resolve };
    }

    it("cada espera recibe lo de su dueño, aunque dos calculen a la vez", async () => {
      const opened = await open();
      const key = keyOf("dos-dueños");
      const forA = gatedReads(opened.peer, key);
      const forB = gatedReads(opened.peer, key);
      const waitA = opened.build({ on: forA.gated });
      const waitB = opened.build({ on: forB.gated });
      const startedA = deferred();
      const finishA = deferred();
      const startedB = deferred();
      const finishB = deferred();
      const born = after(0);

      // A computes and its claim is lost halfway (the service deleted it): another takes the claim.
      const servedA = opened.a.serve(
        requestOf(
          key,
          async () => {
            startedA.resolve();
            await finishA.promise;
            return "de A";
          },
          { expiresOf: born },
        ),
      );
      await startedA.promise;
      const asksA = waitA.serve(requestOf(key, neverComputed, { expiresOf: born }));
      await forA.reached;
      await opened.cache.delete(resultNames(key).flight);

      const servedB = opened.b.serve(
        requestOf(
          key,
          async () => {
            startedB.resolve();
            await finishB.promise;
            return "de B";
          },
          { expiresOf: born },
        ),
      );
      await startedB.promise;
      const asksB = waitB.serve(requestOf(key, neverComputed, { expiresOf: born }));
      await forB.reached;

      // A finishes first and leaves its delivery. Whoever was waiting for A receives it even though
      // the claim is already B's; whoever waits for B does not receive A's.
      finishA.resolve();
      expect(await servedA).toMatchObject({ value: "de A", origin: "computed" });
      forA.release();
      expect(await asksA).toMatchObject({ value: "de A", origin: "cache" });

      // Whoever waits for B looks with A already delivered and B unfinished: it does not receive
      // A's.
      forB.release();
      await sleep(60);
      finishB.resolve();
      expect(await servedB).toMatchObject({ value: "de B", origin: "computed" });
      expect(await asksB).toMatchObject({ value: "de B", origin: "cache" });
    });

    it("la entrega ya está publicada cuando se suelta el reclamo", async () => {
      // Whoever claims as soon as the claim is released cannot be left without the delivery of the
      // previous computation: it is published before releasing, never after.
      const opened = await open();
      const key = keyOf("antes-de-soltar");
      const seen: boolean[] = [];
      const watching = opened.build({
        on: {
          ...opened.cache,
          async releaseIfOwner(name, owner) {
            if (name === resultNames(key).flight) {
              seen.push((await opened.cache.get(deliveryNames(key, owner).entry)) !== undefined);
            }
            return opened.cache.releaseIfOwner(name, owner);
          },
        },
      });
      const served = await watching.serve(
        requestOf(key, async () => "listo", { expiresOf: after(0) }),
      );
      expect(served.value).toBe("listo");
      expect(seen).toEqual([true]);
    });

    it("quien esperaba y gana el reclamo apenas termina el cálculo recibe su entrega en vez de calcular", async () => {
      // It looked, the computation had not finished yet; it finished (delivery and claim released)
      // and only then did it claim: it would win, but before computing it looks at the delivery of
      // the computation it was waiting for.
      const opened = await open();
      const key = keyOf("gana-tarde");
      const reached = deferred();
      const open2 = deferred();
      let claims = 0;
      const late = opened.build({
        on: {
          ...opened.peer,
          async setIfAbsent(name, value, options) {
            if (name === resultNames(key).flight) {
              claims += 1;
              // The first attempt loses; the second waits for the test to finish the computation.
              if (claims === 2) {
                reached.resolve();
                await open2.promise;
              }
            }
            return opened.peer.setIfAbsent(name, value, options);
          },
        },
      });
      const started = deferred();
      const finish = deferred();
      const leader = opened.a.serve(
        requestOf(
          key,
          async () => {
            started.resolve();
            await finish.promise;
            return "el cálculo";
          },
          { expiresOf: after(0) },
        ),
      );
      await started.promise;
      const waiting = late.serve(requestOf(key, neverComputed, { expiresOf: after(0) }));
      await reached.promise;
      finish.resolve();
      expect(await leader).toMatchObject({ value: "el cálculo", origin: "computed" });
      expect(await opened.cache.get(resultNames(key).flight)).toBeUndefined();
      open2.resolve();
      expect(await waiting).toMatchObject({ value: "el cálculo", origin: "cache" });
    });

    it("quien gana el reclamo y recibe la entrega de otro no la vuelve a publicar: una petición que llega entonces calcula", async () => {
      // W was waiting for X, X finished, W won the claim and received X's delivery. While W has it,
      // nobody computes: a request R arriving then cannot receive X's, which finished before R
      // arrived.
      const opened = await open();
      const key = keyOf("relevo");
      const flight = resultNames(key).flight;
      const reachedClaim = deferred();
      const proceed = deferred();
      const atDecide = deferred();
      const hold = deferred();
      let claims = 0;
      let armed = false;
      const relay = opened.build({
        on: {
          ...opened.peer,
          async setIfAbsent(name, value, options) {
            if (name === flight) {
              claims += 1;
              if (claims === 2) {
                reachedClaim.resolve();
                await proceed.promise;
              }
            }
            const won = await opened.peer.setIfAbsent(name, value, options);
            if (name === flight && claims === 2 && won) armed = true;
            return won;
          },
          async get(name) {
            if (armed && name.startsWith(`${DELIVERY_FOLDER}/`)) {
              atDecide.resolve();
              await hold.promise;
            }
            return opened.peer.get(name);
          },
        },
      });
      const started = deferred();
      const finish = deferred();
      const leader = opened.a.serve(
        requestOf(
          key,
          async () => {
            started.resolve();
            await finish.promise;
            return "de X";
          },
          { expiresOf: after(0) },
        ),
      );
      await started.promise;
      const waiting = relay.serve(requestOf(key, neverComputed, { expiresOf: after(0) }));
      await reachedClaim.promise;
      finish.resolve();
      await leader;
      proceed.resolve();
      await atDecide.promise;
      // W has the claim and has not decided yet. R arrives now and looks at its owner.
      const relayOwner = await opened.cache.get(flight);
      expect(relayOwner).toEqual(expect.any(String));
      const firstLook = deferred();
      const late = opened.build({
        on: {
          ...opened.cache,
          async get<T extends JsonValue = JsonValue>(name: string) {
            const found = await opened.cache.get<T>(name);
            if (typeof relayOwner === "string" && name === deliveryNames(key, relayOwner).entry) {
              firstLook.resolve();
            }
            return found;
          },
        },
      });
      const arriving = late.serve(requestOf(key, async () => "de R", { expiresOf: after(0) }));
      await firstLook.promise;
      hold.resolve();
      expect(await waiting).toMatchObject({ value: "de X", origin: "cache" });
      expect(await arriving).toMatchObject({ value: "de R", origin: "computed" });
    });

    it("una entrega que tarda más que su plazo en escribirse y llega después se borra al llegar", async () => {
      const opened = await open();
      const key = keyOf("entrega-tardia");
      // The 50 ms deadline applies to all operations of this instance, and only the delivery write
      // has to pass it. To the real adapter goes only the delivery (writing it, deleting it and
      // looking at it); the claim, the reads and the release go to an in-memory cache of the test,
      // which responds without going through the event loop: no deadline beats them, however loaded
      // the machine is. Before, everything went to the adapter, and with the machine loaded a claim
      // of more than 50 ms left the request computing without delivery: the test hung until the
      // vitest cut, without saying why (ADR 0168).
      const coordination = createMemoryCache({ now: opened.clock.now });
      const isDelivery = (name: string) => name.startsWith(`${DELIVERY_FOLDER}/`);
      const hold = deferred();
      const landed = deferred<string>();
      const deletes: { name: string; done: Promise<void> }[] = [];
      const events: string[] = [];
      const slowSet = opened.build({
        operationMs: 50,
        onError: (event) => {
          events.push(event);
        },
        on: {
          ...coordination,
          get: <T extends JsonValue = JsonValue>(name: string) =>
            isDelivery(name) ? opened.cache.get<T>(name) : coordination.get<T>(name),
          async set(name, value, options) {
            if (!isDelivery(name)) return coordination.set(name, value, options);
            await hold.promise;
            await opened.cache.set(name, value, options);
            landed.resolve(name);
          },
          delete(name) {
            if (!isDelivery(name)) return coordination.delete(name);
            const done = opened.cache.delete(name);
            deletes.push({ name, done });
            return done;
          },
        },
      });
      const served = await slowSet.serve(
        requestOf(key, async () => "listo", { expiresOf: after(0) }),
      );
      expect(served).toMatchObject({ value: "listo", origin: "computed" });
      // The only thing that did not respond in time was the delivery write: the scenario happened.
      expect(events).toEqual(["result_cache.delivery_failed"]);
      expect(deletes).toEqual([]);
      // The write arrives after releasing the claim: it no longer belongs to anyone.
      hold.resolve();
      const name = await landed.promise;
      // Whoever launched it deletes it as soon as it answers, in the same event loop turn: before
      // the next it has already asked. It is a fact, not a deadline.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(deletes.map((d) => d.name)).toEqual([name]);
      await Promise.all(deletes.map((d) => d.done));
      expect(await opened.cache.get(name)).toBeUndefined();
    });

    it("si soltar el reclamo falla y queda puesto, quien llega después no recibe la entrega: calcula", async () => {
      const opened = await open();
      const key = keyOf("reclamo-puesto");
      const stuck = opened.build({
        on: {
          ...opened.cache,
          async releaseIfOwner(name, owner) {
            if (name === resultNames(key).flight) throw new Error("el servicio no respondió");
            return opened.cache.releaseIfOwner(name, owner);
          },
        },
      });
      let computes = 0;
      const compute = async (): Promise<JsonValue> => {
        computes += 1;
        opened.clock.advance(100 * SECOND);
        return { n: computes };
      };
      const first = await stuck.serve(requestOf(key, compute, { expiresOf: after(60 * SECOND) }));
      expect([first.origin, first.value]).toEqual(["computed", { n: 1 }]);
      // The first one's claim is still set, and its delivery too.
      expect(await opened.cache.get(resultNames(key).flight)).toEqual(expect.any(String));
      // A new request (from the other instance) does not receive it: it releases that claim and
      // computes.
      const next = await opened.b.serve(requestOf(key, compute, { expiresOf: after(60 * SECOND) }));
      expect([next.origin, next.value]).toEqual(["computed", { n: 2 }]);
      expect(computes).toBe(2);
    });

    describe("la primera mirada de quien llega después, con el reclamo de un cálculo terminado todavía puesto", () => {
      // Review. A claim may stay set (or be set again) in the name of a computation that already
      // finished: releasing it failed, or a renewal landed after the close. The only thing that
      // separates whoever arrives then from whoever was waiting is the first look at the delivery,
      // so not knowing cannot count as "it was not there".
      const stuckOn = (cache: Cache, key: ResultKey): Cache => ({
        ...cache,
        async releaseIfOwner(name, owner) {
          if (name === resultNames(key).flight) throw new Error("el servicio no respondió");
          return cache.releaseIfOwner(name, owner);
        },
      });

      it("si esa mirada falla una vez, no adopta al dueño: mira de nuevo, no recibe la entrega y calcula", async () => {
        const opened = await open();
        const key = keyOf("primera-mirada-falla");
        const stuck = opened.build({ on: stuckOn(opened.cache, key) });
        let computes = 0;
        const compute = async (): Promise<JsonValue> => {
          computes += 1;
          return { n: computes };
        };
        const first = await stuck.serve(requestOf(key, compute, { expiresOf: after(0) }));
        expect([first.origin, first.value]).toEqual(["computed", { n: 1 }]);
        const owner = await opened.cache.get(resultNames(key).flight);
        expect(owner).toEqual(expect.any(String));
        const delivery = deliveryNames(key, String(owner)).entry;
        expect(await opened.cache.get(delivery)).not.toBeUndefined();

        let failures = 0;
        const late = opened.build({
          on: {
            ...opened.peer,
            async get<T extends JsonValue = JsonValue>(name: string) {
              if (name === delivery && failures === 0) {
                failures += 1;
                throw new Error("el servicio tropezó");
              }
              return opened.peer.get<T>(name);
            },
          },
        });
        const next = await late.serve(requestOf(key, compute, { expiresOf: after(0) }));
        expect(failures).toBe(1);
        expect([next.origin, next.value]).toEqual(["computed", { n: 2 }]);
        expect(computes).toBe(2);
      });

      it("si esa mirada no se puede hacer nunca, espera a que el reclamo venza y calcula: ni la entrega ni un error", async () => {
        // The claim lives 15 s and the delivery 30: when the claim expires, the delivery is still
        // there.
        const opened = await open({ leaseMs: 15 * SECOND });
        const key = keyOf("primera-mirada-nunca");
        const stuck = opened.build({ on: stuckOn(opened.cache, key) });
        let computes = 0;
        const compute = async (): Promise<JsonValue> => {
          computes += 1;
          return { n: computes };
        };
        await stuck.serve(requestOf(key, compute, { expiresOf: after(0) }));
        const owner = await opened.cache.get(resultNames(key).flight);
        const delivery = deliveryNames(key, String(owner)).entry;

        const looked = deferred();
        let looks = 0;
        const late = opened.build({
          on: {
            ...opened.peer,
            async get<T extends JsonValue = JsonValue>(name: string) {
              if (name === delivery) {
                looks += 1;
                if (looks === 3) looked.resolve();
                throw new Error("el servicio no responde");
              }
              return opened.peer.get<T>(name);
            },
          },
        });
        const arriving = late.serve(requestOf(key, compute, { expiresOf: after(0) }));
        // Three failed looks, each on its turn: it still adopts nobody.
        await looked.promise;
        expect(computes).toBe(1);
        opened.clock.advance(16 * SECOND);
        expect(await opened.cache.get(delivery)).not.toBeUndefined();
        const next = await arriving;
        expect([next.origin, next.value]).toEqual(["computed", { n: 2 }]);
      });

      for (const [label, read] of [
        [
          "falla",
          async (): Promise<Uint8Array | undefined> => {
            throw new Error("el almacén tropezó");
          },
        ],
        ["todavía no aparece", async (): Promise<Uint8Array | undefined> => undefined],
      ] as const) {
        it(`con un resultado grande, aunque el archivo de la entrega ${label} en esa mirada, la entrada ya publicada basta: calcula`, async () => {
          const opened = await open();
          const key = keyOf(`primera-mirada-archivo-${label}`);
          const stuck = opened.build({ on: stuckOn(opened.cache, key) });
          let computes = 0;
          const compute = async (): Promise<JsonValue> => {
            computes += 1;
            return { n: computes, filas: Array.from({ length: 400 }, () => randomUUID()) };
          };
          await stuck.serve(requestOf(key, compute, { expiresOf: after(0) }));
          expect(await opened.cache.get(resultNames(key).flight)).toEqual(expect.any(String));
          expect(await opened.files.list(`${DELIVERY_FOLDER}/${key.workspaceId}/`)).toHaveLength(1);

          // The store of whoever arrives: its first read of the delivery file does not bring it.
          let spoiled = false;
          const flaky: FileStore = {
            ...opened.files,
            async get(file) {
              if (!spoiled && file.startsWith(`${DELIVERY_FOLDER}/`)) {
                spoiled = true;
                return read();
              }
              return opened.files.get(file);
            },
          };
          const late = opened.build({ on: opened.peer, store: flaky });
          const next = await late.serve(requestOf(key, compute, { expiresOf: after(0) }));
          expect((next.value as { n: number }).n).toBe(2);
          expect(next.origin).toBe("computed");
          expect(computes).toBe(2);
        });
      }
    });

    it("si el reclamo pasa a otro que solo releva, quien esperaba al primero recibe su entrega y no se queda esperando al relevo", async () => {
      // W1 and W2 were waiting for X. X finished. W1 won the claim and relays X's delivery without
      // publishing anything under its owner. W2 sees the claim in W1's name: before going on to
      // wait for it, it looks at X's delivery, which is the computation it was waiting for. If it
      // did not look, it would wait for an owner that is not going to deliver anything and
      // afterwards compute.
      const opened = await open();
      const key = keyOf("relevo-y-otro-que-esperaba");
      const flight = resultNames(key).flight;
      /** An instance whose second claim attempt waits for the test to release it. */
      const heldAtSecondClaim = (cache: Cache) => {
        const reached = deferred();
        const proceed = deferred();
        let claims = 0;
        const held: Cache = {
          ...cache,
          async setIfAbsent(name, value, options) {
            if (name === flight) {
              claims += 1;
              if (claims === 2) {
                reached.resolve();
                await proceed.promise;
              }
            }
            return cache.setIfAbsent(name, value, options);
          },
        };
        return { held, reached: reached.promise, proceed: proceed.resolve };
      };
      const one = heldAtSecondClaim(opened.peer);
      const two = heldAtSecondClaim(opened.peer);
      // W1 also stops on looking at X's delivery with the claim already won.
      const atDecide = deferred();
      const hold = deferred();
      let won = false;
      const relay = opened.build({
        on: {
          ...one.held,
          async setIfAbsent(name, value, options) {
            const claimed = await one.held.setIfAbsent(name, value, options);
            if (name === flight && claimed) won = true;
            return claimed;
          },
          async get<T extends JsonValue = JsonValue>(name: string) {
            if (won && name.startsWith(`${DELIVERY_FOLDER}/`)) {
              atDecide.resolve();
              await hold.promise;
            }
            return opened.peer.get<T>(name);
          },
        },
      });
      const other = opened.build({ on: two.held });
      const started = deferred();
      const finish = deferred();
      const leader = opened.a.serve(
        requestOf(
          key,
          async () => {
            started.resolve();
            await finish.promise;
            return "de X";
          },
          { expiresOf: after(0) },
        ),
      );
      await started.promise;
      const first = relay.serve(requestOf(key, neverComputed, { expiresOf: after(0) }));
      const second = other.serve(requestOf(key, neverComputed, { expiresOf: after(0) }));
      // Both saw X computing and are about to claim again.
      await one.reached;
      await two.reached;
      finish.resolve();
      await leader;
      one.proceed();
      await atDecide.promise;
      // W1 has the claim and delivers nothing yet. W2 loses its own and looks.
      expect(await opened.cache.get(flight)).toEqual(expect.any(String));
      two.proceed();
      expect(await second).toMatchObject({ value: "de X", origin: "cache" });
      hold.resolve();
      expect(await first).toMatchObject({ value: "de X", origin: "cache" });
    });

    it("si la entrega se pierde, el que esperaba calcula: una consulta de más, y recibe su propio cálculo", async () => {
      const opened = await open();
      const key = keyOf("entrega-perdida");
      let dropped = false;
      const losing = (cache: Cache): Cache => ({
        ...cache,
        async set(name, value, options) {
          // The service evicts the first delivery before anyone reads it.
          if (!dropped && name.startsWith(`${DELIVERY_FOLDER}/`)) {
            dropped = true;
            return;
          }
          await cache.set(name, value, options);
        },
      });
      const group = crowd(opened, key, 10, { wrap: losing });
      let computes = 0;
      const computeOf = (i: number) => async (): Promise<JsonValue> => {
        computes += 1;
        const mine = computes;
        await group.allWaiting(i);
        opened.clock.advance(100 * SECOND);
        return { n: mine };
      };
      const settled = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          group.serve(i, requestOf(key, computeOf(i), { expiresOf: after(60 * SECOND) })),
        ),
      );
      expect(dropped).toBe(true);
      expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
      // One query too many in total: that of the first that did not find the delivery.
      expect(computes).toBe(2);
      const values = settled.map((s) => (s.status === "fulfilled" ? s.value.value : null));
      expect(values.filter((v) => JSON.stringify(v) === JSON.stringify({ n: 1 }))).toHaveLength(1);
      expect(values.filter((v) => JSON.stringify(v) === JSON.stringify({ n: 2 }))).toHaveLength(9);
    });

    it("con una entrega que vive menos que una vuelta de espera salen consultas de más, nunca un dato ajeno ni un error", async () => {
      const opened = await open({ deliveryMs: 1 });
      const key = keyOf("entrega-corta");
      // More than its life passes right before someone looks at it. A read that crosses with a
      // publication (it went out earlier and reached the service later, through another connection)
      // would carry the time from before publishing and would see it alive: it says nothing about a
      // delivery that already passed its life, so it is repeated when the publication finished.
      // Without this the test depended on that crossing.
      let writing = 0;
      let written = 0;
      let idle = deferred();
      const shortLived = (cache: Cache): Cache => ({
        ...cache,
        async set(name, value, options) {
          if (!name.startsWith(`${DELIVERY_FOLDER}/`)) return cache.set(name, value, options);
          writing += 1;
          try {
            await cache.set(name, value, options);
          } finally {
            writing -= 1;
            written += 1;
            idle.resolve();
            idle = deferred();
          }
        },
        async get<T extends JsonValue = JsonValue>(name: string) {
          if (!name.startsWith(`${DELIVERY_FOLDER}/`)) return cache.get<T>(name);
          for (;;) {
            while (writing > 0) await idle.promise;
            const before = written;
            opened.clock.advance(10);
            const found = await cache.get<T>(name);
            if (writing === 0 && written === before) return found;
          }
        },
      });
      const group = crowd(opened, key, 8, { wrap: shortLived });
      let computes = 0;
      const computeOf = (i: number) => async (): Promise<JsonValue> => {
        computes += 1;
        const mine = computes;
        await group.allWaiting(i);
        opened.clock.advance(100 * SECOND);
        return { n: mine };
      };
      const settled = await Promise.allSettled(
        Array.from({ length: 8 }, (_, i) =>
          group.serve(i, requestOf(key, computeOf(i), { expiresOf: after(60 * SECOND) })),
        ),
      );
      expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
      const served = settled.map((s) => (s.status === "fulfilled" ? s.value : undefined));
      // No delivery survived: each computed its own and received its own computation.
      expect(served.every((s) => s?.origin === "computed")).toBe(true);
      expect(new Set(served.map((s) => JSON.stringify(s?.value))).size).toBe(8);
      expect(computes).toBe(8);
    });

    for (const [label, failure] of [
      ["falla", new Error("la fuente se cayó")],
      ["se cancela", Object.assign(new Error("cancelada por quien pidió"), { name: "AbortError" })],
    ] as const) {
      it(`si el que calcula ${label}, los que esperaban no reciben su error: uno calcula y los demás reciben ese cálculo`, async () => {
        const opened = await open();
        const key = keyOf(`falla-${label}`);
        const started = deferred();
        // Request 0 computes first and fails; the other six wait for it.
        const group = crowd(opened, key, 7);
        let calls = 0;
        const computeOf = (i: number) => async (): Promise<JsonValue> => {
          calls += 1;
          const mine = calls;
          if (mine === 1) started.resolve();
          // Each computation finishes (the first, failing) when the others are already waiting for
          // it.
          await group.allWaiting(i);
          if (mine === 1) throw failure;
          return { n: mine };
        };
        const leader = group.serve(0, requestOf(key, computeOf(0)));
        const leaderOutcome = leader.then(
          () => "ok",
          (error: unknown) => error,
        );
        await started.promise;
        const waiting = Array.from({ length: 6 }, (_, i) =>
          group.serve(i + 1, requestOf(key, computeOf(i + 1))),
        );
        expect(await leaderOutcome).toBe(failure);
        const settled = await Promise.allSettled(waiting);
        expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
        expect(
          settled.map((s) => (s.status === "fulfilled" ? JSON.stringify(s.value.value) : "")),
        ).toEqual(Array.from({ length: 6 }, () => JSON.stringify({ n: 2 })));
        // The error one and only one of those waiting.
        expect(calls).toBe(2);
      });
    }

    it("el refresco que calcula también entrega a quien esperaba su reclamo", async () => {
      const opened = await open();
      const key = keyOf("refresco");
      const waitFor = gatedReads(opened.peer, key);
      const reader = opened.build({ on: waitFor.gated });
      const started = deferred();
      const finish = deferred();
      const refreshing = opened.a.refresh({
        ...key,
        expiresOf: after(0),
        compute: async () => {
          started.resolve();
          await finish.promise;
          return "refrescado";
        },
      });
      await started.promise;
      const waiting = reader.serve(requestOf(key, neverComputed, { expiresOf: after(0) }));
      await waitFor.reached;
      finish.resolve();
      expect(await refreshing).toEqual({ kind: "computed" });
      waitFor.release();
      expect(await waiting).toMatchObject({ value: "refrescado", origin: "cache" });
    });

    it("un resultado chico va en la entrega misma, sin archivo", async () => {
      const opened = await open();
      const key = keyOf("chico");
      const run = await herd(opened, {
        key,
        requests: 6,
        computeMs: 100 * SECOND,
        policyMs: 60 * SECOND,
        waitMs: 10 * SECOND,
      });
      expect(run.computes()).toBe(1);
      expect(await opened.files.list()).toEqual([]);
    });

    describe("el resultado grande", () => {
      const bigRows = (): string[] => Array.from({ length: 400 }, () => randomUUID());
      const big = (): JsonValue => ({ filas: bigRows() });

      it("va a un archivo propio de la entrega, no al de la caché, y la limpieza lo borra con su entrega", async () => {
        const opened = await open();
        const key = keyOf("grande");
        const value = big();
        let computes = 0;
        const group = crowd(opened, key, 6);
        const settled = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            group.serve(
              i,
              requestOf(
                key,
                async () => {
                  computes += 1;
                  await group.allWaiting(i);
                  opened.clock.advance(100 * SECOND);
                  return value;
                },
                { expiresOf: after(60 * SECOND) },
              ),
            ),
          ),
        );
        expect(computes).toBe(1);
        expect(settled.map((s) => s.value)).toEqual(Array.from({ length: 6 }, () => value));
        // Nothing expired in `qres/`; the delivery, in its folder, while it lives.
        expect(await opened.files.list(`qres/${key.workspaceId}/`)).toEqual([]);
        const listed = await opened.files.list(`${DELIVERY_FOLDER}/${key.workspaceId}/`);
        expect(listed).toHaveLength(1);
        expect(await pruneResultFiles(opened.cache, opened.files)).toBe(0);
        expect(await opened.files.list(`${DELIVERY_FOLDER}/`)).toHaveLength(1);
        // Past its deadline, the delivery is no longer there and the cleanup deletes its file.
        opened.clock.advance(31 * SECOND);
        expect(await opened.cache.get(deliveryNames(key, owner(listed[0]?.key)).entry)).toBe(
          undefined,
        );
        expect(await pruneResultFiles(opened.cache, opened.files)).toBe(0);
        expect(await opened.files.list(`${DELIVERY_FOLDER}/`)).toEqual([]);
      });

      it("un archivo de entrega sin entrada (escrito y nunca confirmado) lo borra la limpieza", async () => {
        const opened = await open();
        const key = keyOf("archivo-huerfano");
        const lonely = deliveryNames(key, randomUUID());
        await opened.files.put(lonely.file, Buffer.from("restos"));
        expect(await pruneResultFiles(opened.cache, opened.files)).toBe(0);
        expect(await opened.files.list(`${DELIVERY_FOLDER}/`)).toEqual([]);
      });

      for (const [label, spoil] of [
        ["no está", (files: FileStore, file: string) => files.delete(file)],
        [
          // Other content, also compressed and of the same size: only the hash tells it apart.
          "no calza",
          async (files: FileStore, file: string) => {
            const bytes = await files.get(file);
            const json = gunzipSync(bytes ?? Buffer.alloc(0)).toString("utf8");
            const other = json.replace(/[0-9a-f]/, (c) => (c === "0" ? "1" : "0"));
            await files.put(file, gzipSync(Buffer.from(other, "utf8")));
          },
        ],
      ] as const) {
        it(`si el archivo de la entrega ${label}, el que esperaba calcula y nunca entrega otra cosa`, async () => {
          const opened = await open();
          const key = keyOf(`archivo-${label}`);
          let spoiled = false;
          const spoiling: FileStore = {
            ...opened.files,
            async put(file, body) {
              await opened.files.put(file, body);
              if (!spoiled && file.startsWith(`${DELIVERY_FOLDER}/`)) {
                spoiled = true;
                await spoil(opened.files, file);
              }
            },
          };
          const group = crowd(opened, key, 6, { store: spoiling });
          let computes = 0;
          const produced = new Map<number, JsonValue>();
          const settled = await Promise.allSettled(
            Array.from({ length: 6 }, (_, i) =>
              group.serve(
                i,
                requestOf(
                  key,
                  async () => {
                    computes += 1;
                    const mine = computes;
                    await group.allWaiting(i);
                    opened.clock.advance(100 * SECOND);
                    const value = { n: mine, filas: bigRows() };
                    produced.set(mine, value);
                    return value;
                  },
                  { expiresOf: after(60 * SECOND) },
                ),
              ),
            ),
          );
          expect(spoiled).toBe(true);
          expect(settled.filter((s) => s.status === "rejected")).toHaveLength(0);
          const served = settled.map((s) => (s.status === "fulfilled" ? s.value : undefined));
          // Each received exactly what one of them computed, whole: nothing altered or foreign.
          for (const s of served) {
            const value = s?.value as { n: number; filas: unknown[] } | undefined;
            expect(value?.filas).toHaveLength(400);
            expect(s?.value).toEqual(produced.get(value?.n ?? 0));
          }
          expect(computes).toBe(2);
        });
      }
    });
  });
}

/** The owner that goes in the name of a delivery file. */
function owner(file: string | undefined): string {
  const match = /\/([0-9a-f-]{36})\.json\.gz$/.exec(file ?? "");
  return match?.[1] ?? "";
}
