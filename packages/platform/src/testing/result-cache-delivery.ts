/**
 * Suite de lo que reciben los que esperan un cálculo en la caché de resultados (ADR 0130).
 * Cada adaptador de la caché la corre con `describeResultCacheDelivery`, con DOS instancias de la
 * caché de resultados sobre el mismo servicio (cada una con su propio cliente del adaptador) y
 * sobre el mismo almacén de archivos, como en una instalación con dos procesos. Todo el tiempo de
 * la caché lo mueve el reloj de la prueba (ADR 0042) y las esperas se arman con compuertas, no
 * con tiempo: en una ráfaga cada petición corre en su propia instancia (repartidas entre los dos
 * clientes) y el cálculo termina cuando las demás ya lo esperan (`crowd`, revisión), no
 * después de una pausa. Con un código que no entrega nada, esas pruebas dan rojo por lo que
 * afirman, no por colgarse. Tampoco el plazo de espera es de verdad: en la prueba del plazo de cinco
 * cálculos lo cuenta un reloj que mueve la prueba (`waitClock`; cálculo de 200 ms, plazo de 1 s).
 * Sin la entrega falla siempre (veinte cálculos en fila), y con ella sobran cuatro cálculos de
 * margen, tarde lo que tarde la máquina (ADR 0168).
 *
 * Lo que afirma:
 * - Los que esperan reciben ese cálculo, aunque haya durado más que la política y no se haya
 *   guardado: una consulta, y ninguno falla por tiempo.
 * - A la caché no entra nada vencido: quien llega después de que el cálculo terminó calcula de
 *   nuevo, también si soltar el reclamo falló y quedó puesto.
 * - Cada espera recibe lo de SU cálculo, nunca lo de otro, y lo que se pierde (la entrega, su
 *   archivo, su plazo) termina en calcular: una consulta de más, nunca un resultado ajeno.
 * - Si el que calcula falla o se cancela, los que esperaban no reciben su error.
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
  /** El adaptador de la primera instancia, armado con `clock` como reloj. */
  cache: Cache;
  /** El de la segunda: otro cliente del mismo servicio, con el mismo reloj. */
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
    // Lo que se escribe si la prueba falla, también por plazo. Se mira ANTES de limpiar: después,
    // lo que estaba esperando ya pudo terminar o cortarse, y no se sabría en qué estaba.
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
      // Lo que la caché de resultados anota por `onError` no corta nada (sigue sin coordinar, o
      // calcula de nuevo): se junta. Aparte, las operaciones de la caché que no han contestado:
      // la caché las espera 5 s (`operationMs`), lo mismo que dura una prueba, así que una que no
      // vuelve corta la prueba antes de que la caché alcance a anotarla.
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
          // El reloj de la prueba salta más que cualquier reclamo mientras "calcula": en una
          // instalación de verdad quien calcula lo renueva; aquí no hay latidos que lo hagan, y un
          // reclamo vencido por el salto dejaría entrar a otro a calcular a la par.
          leaseMs: 1000 * 3600 * SECOND,
          onError: (event, error) => errors.push(`${event}: ${inspect(error)}`),
          ...options,
          ...rest,
        });
      };
      // Las dos instancias: cada una con su cliente del servicio.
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
     * Un grupo de peticiones iguales que se pueden contar. Cada una corre en
     * su propia instancia de la caché de resultados, repartidas entre los dos clientes del
     * servicio, sobre un cliente que cuenta los reclamos que pierde. Con eso un cálculo espera,
     * sin medir tiempo, a que todas las demás peticiones pendientes lo estén esperando a él
     * (`allWaiting`): "los que esperaban" son exactamente esas, tarde lo que tarde el servicio o
     * la máquina. Antes el cálculo dormía de 20 a 100 ms y la prueba pasaba solo si todas
     * alcanzaban a mirar en ese rato.
     *
     * "Lo está esperando" es haber perdido el reclamo dos veces desde que empezó este cálculo: una
     * vuelta entera de espera contra este dueño. Entre un reclamo perdido y el siguiente, la
     * petición mira al dueño y su entrega (todavía sin publicar), así que a la segunda ya lo
     * sigue. No se mira ninguna lectura de la entrega a propósito: lo cumple también un código que
     * no entrega nada, como el de antes, y ahí estas pruebas dan rojo por lo que afirman
     * (veinte consultas, o los que fallan por tiempo), no porque el cálculo no termine.
     *
     * Quien está calculando lo suyo tampoco cuenta como pendiente: no va a volver a reclamar. Pasa
     * si le falla el reclamo (calcula sin coordinar): sin esto, el dueño lo esperaba a él y él al
     * dueño, y la prueba se cortaba por plazo sin decir por qué.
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
      // Si la prueba falla: en qué estaba cada petición.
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
        /** Lanza la petición número `i` del grupo. */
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
         * Desde el cálculo de la petición `i`: espera a que cada una de las demás, si sigue
         * pendiente y no está calculando, haya perdido el reclamo dos veces desde este momento.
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
     * Una ráfaga de peticiones iguales repartidas entre las dos instancias, sobre un cálculo que
     * tarda `computeMs` del reloj de la caché y termina cuando todas las demás ya lo esperan
     * (`whileComputing` corre en ese momento, para la prueba que mueve otro reloj). Cada cálculo
     * devuelve su número: quien recibe `{ n: 1 }` recibió el primer cálculo.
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
      // El cálculo de quien llega después, cuando ya nadie espera: no aguarda a nadie.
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
      // Todas reciben el mismo cálculo, el que empezó a leer la fuente.
      expect(new Set(served.map((s) => JSON.stringify(s?.value)))).toEqual(
        new Set([JSON.stringify({ n: 1 })]),
      );
      expect(served.filter((s) => s?.origin === "computed")).toHaveLength(1);
      expect(served.filter((s) => s?.origin === "cache")).toHaveLength(19);
      // Fechado al empezar, como el primero (decisión del equipo del 22-nov-2026).
      expect(new Set(served.map((s) => s?.storedAt.getTime())).size).toBe(1);
      // Y nada vencido entró a la caché.
      expect(await opened.a.read(key)).toBeUndefined();
      expect(await opened.cache.get(resultNames(key).entry)).toBeUndefined();
    });

    it("con un plazo de espera de cinco cálculos, ninguna falla por tiempo", async () => {
      // El plazo de espera lo cuenta un reloj que mueve la prueba, y cada cálculo lo adelanta
      // 200 ms: en el plazo de 1000 caben cinco. Sin la entrega cada petición calcula de nuevo, en
      // fila, y después del quinto cálculo las que quedan se cortan por tiempo. Antes el cálculo
      // dormía 200 ms de verdad contra un plazo de 1000 ms de verdad, y lo que tarda la ráfaga en
      // estar esperando contaba dentro de ese plazo: con la máquina cargada, se cortaban casi
      // todas (ADR 0168).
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
        // Calculó ella misma: no recibió la entrega del cálculo que ya había terminado.
        expect([late.origin, late.value]).toEqual(["computed", { n: i + 2 }]);
      }
      expect(run.computes()).toBe(3);
      expect(await opened.a.read(key)).toBeUndefined();
    });

    it("un cálculo que termina con menos vida que una vuelta de espera: una sola consulta", async () => {
      // El resultado entra a la caché con 5 ms de vida y vence antes de que el que espera vuelva
      // a mirar: sin entrega, cada uno calcularía de nuevo. La prueba mueve el reloj apenas la
      // entrada queda guardada, así que no depende de cuánto tarde ninguna vuelta ni de quién
      // alcanzó a leerla en esos 5 ms (antes lo movía en la lectura siguiente, y con un servicio
      // lento esa lectura podía no llegar nunca: revisión).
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
      // Entró y ya venció: lo que recibieron los que esperaban no salió de ahí.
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
      // `keep` dijo que no se guardara: no entró nada.
      expect(await opened.a.read(key)).toBeUndefined();
    });

    it("si a una le falla el reclamo, calcula por su cuenta y las demás igual reciben un solo cálculo", async () => {
      const opened = await open();
      const key = keyOf("reclamo-fallido");
      const flight = resultNames(key).flight;
      // El segundo reclamo que se pide falla sin llegar a la caché: el primero ya va en camino.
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
              // Nada se guarda: lo que llega a las demás es solo la entrega de quien ganó. Con lo
              // guardado, quién recibe qué dependería de cuál de los dos termina primero.
              { keep: async () => false },
            ),
          ),
        ),
      );
      // El que no pudo coordinar y el que ganó el reclamo: dos cálculos, y los otros ocho reciben
      // el del segundo.
      expect(computes).toBe(2);
      const received = [1, 2].map((n) => settled.filter((s) => s.value.n === n).length);
      expect(received.sort()).toEqual([1, 9]);
    });

    /** Una caché que no deja pasar la segunda lectura de la entrada hasta que la prueba lo diga. */
    function gatedReads(cache: Cache, key: ResultKey) {
      const reached = deferred();
      const open = deferred();
      let reads = 0;
      const gated: Cache = {
        ...cache,
        async get(name) {
          if (name === resultNames(key).entry) {
            reads += 1;
            // La primera lectura es la de antes de reclamar; la segunda, la de la primera vuelta
            // de espera, que llega después de haber visto de quién es el reclamo.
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

      // A calcula y su reclamo se pierde a medias (el servicio lo borró): otro toma el reclamo.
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

      // A termina primero y deja su entrega. Quien esperaba a A la recibe aunque el reclamo ya
      // sea de B; quien espera a B no recibe la de A.
      finishA.resolve();
      expect(await servedA).toMatchObject({ value: "de A", origin: "computed" });
      forA.release();
      expect(await asksA).toMatchObject({ value: "de A", origin: "cache" });

      // Quien espera a B mira con A ya entregado y B sin terminar: no recibe lo de A.
      forB.release();
      await sleep(60);
      finishB.resolve();
      expect(await servedB).toMatchObject({ value: "de B", origin: "computed" });
      expect(await asksB).toMatchObject({ value: "de B", origin: "cache" });
    });

    it("la entrega ya está publicada cuando se suelta el reclamo", async () => {
      // Quien reclama apenas se suelta el reclamo no puede quedarse sin la entrega del cálculo
      // anterior: se publica antes de soltar, nunca después.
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
      // Miró, el cálculo todavía no terminaba; terminó (entrega y reclamo suelto) y recién entonces
      // reclamó: ganaría, pero antes de calcular mira la entrega del cálculo que esperaba.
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
              // El primer intento pierde; el segundo espera a que la prueba termine el cálculo.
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
      // W esperaba a X, X terminó, W ganó el reclamo y recibió la entrega de X. Mientras W lo
      // tiene, nadie calcula: una petición R que llega entonces no puede recibir lo de X, que
      // terminó antes de que R llegara.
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
      // W tiene el reclamo y todavía no decide. R llega ahora y mira a su dueño.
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
      // El plazo de 50 ms vale para todas las operaciones de esta instancia, y solo la escritura
      // de la entrega tiene que pasarlo. Al adaptador de verdad va solo la entrega (escribirla,
      // borrarla y mirarla); el reclamo, las lecturas y la suelta van a una caché en memoria de la
      // prueba, que responde sin pasar por el ciclo de eventos: ningún plazo les gana, cargue lo
      // que cargue la máquina. Antes todo iba al adaptador, y con la máquina cargada un reclamo de
      // más de 50 ms dejaba a la petición calculando sin entrega: la prueba se colgaba hasta el
      // corte de vitest, sin decir por qué (ADR 0168).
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
      // Lo único que no respondió a tiempo fue la escritura de la entrega: el escenario ocurrió.
      expect(events).toEqual(["result_cache.delivery_failed"]);
      expect(deletes).toEqual([]);
      // La escritura llega después de soltar el reclamo: ya no corresponde a nadie.
      hold.resolve();
      const name = await landed.promise;
      // Quien la lanzó la borra apenas contesta, en la misma vuelta del ciclo de eventos: antes
      // de la siguiente ya la pidió. Es un hecho, no un plazo.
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
      // El reclamo del primero sigue puesto, y su entrega también.
      expect(await opened.cache.get(resultNames(key).flight)).toEqual(expect.any(String));
      // Una petición nueva (de la otra instancia) no la recibe: suelta ese reclamo y calcula.
      const next = await opened.b.serve(requestOf(key, compute, { expiresOf: after(60 * SECOND) }));
      expect([next.origin, next.value]).toEqual(["computed", { n: 2 }]);
      expect(computes).toBe(2);
    });

    describe("la primera mirada de quien llega después, con el reclamo de un cálculo terminado todavía puesto", () => {
      // Revisión. Un reclamo puede seguir puesto (o volver a ponerse) a nombre de un
      // cálculo que ya terminó: soltarlo falló, o una renovación aterrizó después del cierre. Lo
      // único que separa a quien llega entonces de quien esperaba es la primera mirada a la
      // entrega, así que no saber no puede contar como "no estaba".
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
        // El reclamo vive 15 s y la entrega 30: cuando el reclamo vence, la entrega sigue ahí.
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
        // Tres miradas fallidas, cada una en su vuelta: sigue sin adoptar a nadie.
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

          // El almacén de quien llega: su primera lectura del archivo de la entrega no lo trae.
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
      // W1 y W2 esperaban a X. X terminó. W1 ganó el reclamo y releva la entrega de X sin
      // publicar nada bajo su dueño. W2 ve el reclamo a nombre de W1: antes de pasar a esperarlo
      // mira la entrega de X, que es el cálculo que esperaba. Si no la mirara, esperaría a un
      // dueño que no va a entregar nada y después calcularía.
      const opened = await open();
      const key = keyOf("relevo-y-otro-que-esperaba");
      const flight = resultNames(key).flight;
      /** Una instancia cuyo segundo intento de reclamo espera a que la prueba lo suelte. */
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
      // W1, además, se detiene al mirar la entrega de X ya con el reclamo ganado.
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
      // Los dos vieron a X calcular y están por reclamar otra vez.
      await one.reached;
      await two.reached;
      finish.resolve();
      await leader;
      one.proceed();
      await atDecide.promise;
      // W1 tiene el reclamo y todavía no entrega nada. W2 pierde el suyo y mira.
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
          // El servicio expulsa la primera entrega antes de que nadie la lea.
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
      // Una consulta de más en total: la del primero que no encontró la entrega.
      expect(computes).toBe(2);
      const values = settled.map((s) => (s.status === "fulfilled" ? s.value.value : null));
      expect(values.filter((v) => JSON.stringify(v) === JSON.stringify({ n: 1 }))).toHaveLength(1);
      expect(values.filter((v) => JSON.stringify(v) === JSON.stringify({ n: 2 }))).toHaveLength(9);
    });

    it("con una entrega que vive menos que una vuelta de espera salen consultas de más, nunca un dato ajeno ni un error", async () => {
      const opened = await open({ deliveryMs: 1 });
      const key = keyOf("entrega-corta");
      // Pasa más que su vida justo antes de que alguien la mire. Una lectura que se cruza con una
      // publicación (salió antes y llegó al servicio después, por otra conexión) llevaría la hora
      // de antes de publicar y la vería viva: no dice nada de una entrega que ya pasó su vida, así
      // que se repite cuando la publicación terminó. Sin esto la prueba dependía de ese cruce.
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
      // Ninguna entrega sobrevivió: cada una calculó lo suyo y recibió su propio cálculo.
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
        // La petición 0 calcula primero y falla; las otras seis la esperan.
        const group = crowd(opened, key, 7);
        let calls = 0;
        const computeOf = (i: number) => async (): Promise<JsonValue> => {
          calls += 1;
          const mine = calls;
          if (mine === 1) started.resolve();
          // Cada cálculo termina (el primero, fallando) cuando las demás ya lo esperan.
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
        // El del error y uno solo de los que esperaban.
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
        // Nada vencido en `qres/`; la entrega, en su carpeta, mientras vive.
        expect(await opened.files.list(`qres/${key.workspaceId}/`)).toEqual([]);
        const listed = await opened.files.list(`${DELIVERY_FOLDER}/${key.workspaceId}/`);
        expect(listed).toHaveLength(1);
        expect(await pruneResultFiles(opened.cache, opened.files)).toBe(0);
        expect(await opened.files.list(`${DELIVERY_FOLDER}/`)).toHaveLength(1);
        // Pasado su plazo, la entrega ya no está y la limpieza borra su archivo.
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
          // Otro contenido, también comprimido y del mismo tamaño: solo la huella lo distingue.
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
          // Cada uno recibió exactamente lo que calculó alguno, entero: nada alterado ni ajeno.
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

/** El dueño que va en el nombre de un archivo de entrega. */
function owner(file: string | undefined): string {
  const match = /\/([0-9a-f-]{36})\.json\.gz$/.exec(file ?? "");
  return match?.[1] ?? "";
}
