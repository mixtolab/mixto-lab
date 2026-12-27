/**
 * Suite de conformidad de la caché. Toda implementación la corre con `describeCacheConformance`
 * y debe pasarla completa; así un adaptador nuevo se suma sin tocar a quien usa la caché.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Cache, JsonValue } from "../cache/types";
import type { ManualClock } from "./clock";

export interface CacheUnderTest {
  cache: Cache;
  /** El reloj con que se armó la caché. */
  clock: ManualClock;
  /**
   * Otra caché sobre el mismo almacén, como la tendría otra instancia de la app. Solo las
   * implementaciones compartidas la tienen; la de memoria no.
   */
  sibling?: () => Cache;
  cleanup?: () => Promise<void>;
}

export interface CacheConformanceOptions {
  /**
   * Si la caché es compartida entre instancias. Una compartida tiene que entregar `sibling` y se
   * le prueba que otra instancia ve lo guardado; una que no lo es no lleva esa prueba. Se dice al
   * registrar la suite, no se decide a mitad de la prueba: una prueba que se sale sola pasaría sin
   * comprobar nada.
   */
  shared: boolean;
}

export function describeCacheConformance(
  name: string,
  create: () => Promise<CacheUnderTest>,
  options: CacheConformanceOptions,
): void {
  describe(`caché ${name}: conformidad`, () => {
    let current: CacheUnderTest | undefined;
    const open = async () => {
      current = await create();
      return current;
    };
    afterEach(async () => {
      await current?.cleanup?.();
      current = undefined;
    });

    it("una clave que no existe devuelve undefined", async () => {
      const { cache } = await open();
      expect(await cache.get("nada")).toBeUndefined();
    });

    it("devuelve lo que se guardó, para todo tipo de valor JSON", async () => {
      const { cache } = await open();
      const values: Record<string, JsonValue> = {
        texto: "hola",
        vacio: "",
        unicode: "año ñandú 東京 🧪",
        nulo_en_texto: "a\u0000b",
        entero: 42,
        decimal: -12.5,
        grande: 1e21,
        verdadero: true,
        falso: false,
        nada: null,
        lista: [1, "dos", null, [3]],
        objeto: { a: 1, b: { c: [true, "x"] }, "clave con espacio": "sí" },
      };
      for (const [key, value] of Object.entries(values)) await cache.set(key, value);
      for (const [key, value] of Object.entries(values))
        expect(await cache.get(key)).toEqual(value);
    });

    it("guarda como JSON: una fecha vuelve como texto y lo indefinido se pierde", async () => {
      const { cache } = await open();
      const at = new Date("2030-02-03T04:05:06.000Z");
      // Se fuerza el tipo a propósito: así guarda quien no revisó el valor antes.
      await cache.set("raro", { at, fuera: undefined } as unknown as JsonValue);
      expect(await cache.get("raro")).toEqual({ at: "2030-02-03T04:05:06.000Z" });
    });

    it("reemplaza el valor y el vencimiento de una clave existente", async () => {
      const { cache, clock } = await open();
      await cache.set("k", "uno", { ttlMs: 1000 });
      await cache.set("k", "dos");
      clock.advance(5000);
      expect(await cache.get("k")).toBe("dos");
      await cache.set("k", "tres", { ttlMs: 1000 });
      clock.advance(1000);
      expect(await cache.get("k")).toBeUndefined();
    });

    it("borra una clave, y borrar una que no existe no falla", async () => {
      const { cache } = await open();
      await cache.set("k", 1);
      await cache.delete("k");
      expect(await cache.get("k")).toBeUndefined();
      await expect(cache.delete("k")).resolves.toBeUndefined();
    });

    it("lo leído es una copia: cambiarlo no cambia lo guardado", async () => {
      const { cache } = await open();
      const original = { lista: [1, 2] };
      await cache.set("k", original);
      original.lista.push(3);
      const first = await cache.get<{ lista: number[] }>("k");
      first?.lista.push(4);
      expect(await cache.get("k")).toEqual({ lista: [1, 2] });
    });

    it("las claves distinguen mayúsculas y aceptan cualquier texto sin control", async () => {
      const { cache } = await open();
      await cache.set("a", 1);
      await cache.set("A", 2);
      await cache.set("espacio/0193:página 1", 3);
      await cache.set("x".repeat(512), 4);
      expect(await cache.get("a")).toBe(1);
      expect(await cache.get("A")).toBe(2);
      expect(await cache.get("espacio/0193:página 1")).toBe(3);
      expect(await cache.get("x".repeat(512))).toBe(4);
    });

    it("vence justo al cumplirse el plazo", async () => {
      const { cache, clock } = await open();
      await cache.set("k", "v", { ttlMs: 60_000 });
      clock.advance(59_999);
      expect(await cache.get("k")).toBe("v");
      clock.advance(1);
      expect(await cache.get("k")).toBeUndefined();
    });

    it("la limpieza borra solo lo vencido y dice cuánto", async () => {
      const { cache, clock } = await open();
      await cache.set("corta", 1, { ttlMs: 1000 });
      await cache.set("otra corta", 2, { ttlMs: 2000 });
      await cache.set("larga", 3, { ttlMs: 60_000 });
      await cache.set("eterna", 4);
      clock.advance(2000);
      expect(await cache.prune()).toBe(2);
      expect(await cache.prune()).toBe(0);
      expect(await cache.get("larga")).toBe(3);
      expect(await cache.get("eterna")).toBe(4);
    });

    it("rechaza claves inválidas", async () => {
      const { cache } = await open();
      for (const key of ["", "x".repeat(513), "a\nb", "a\u0000b", "a\tb"]) {
        await expect(cache.set(key, 1)).rejects.toMatchObject({ code: "validation_failed" });
        await expect(cache.get(key)).rejects.toMatchObject({ code: "validation_failed" });
        await expect(cache.delete(key)).rejects.toMatchObject({ code: "validation_failed" });
      }
    });

    it("rechaza vencimientos que no son un entero positivo", async () => {
      const { cache } = await open();
      for (const ttlMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(cache.set("k", 1, { ttlMs })).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
      expect(await cache.get("k")).toBeUndefined();
    });

    it("rechaza valores que JSON no puede guardar", async () => {
      const { cache } = await open();
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      for (const value of [undefined, () => 1, 10n, circular]) {
        await expect(cache.set("k", value as unknown as JsonValue)).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
      expect(await cache.get("k")).toBeUndefined();
    });

    it("muchas escrituras a la vez sobre la misma clave dejan una de ellas", async () => {
      const { cache } = await open();
      const values = Array.from({ length: 20 }, (_, i) => i);
      await Promise.all(values.map((v) => cache.set("k", v)));
      expect(values).toContain(await cache.get("k"));
    });

    it("setIfAbsent guarda solo si la clave no existe, y no pisa lo que hay", async () => {
      const { cache } = await open();
      expect(await cache.setIfAbsent("k", "primero")).toBe(true);
      expect(await cache.setIfAbsent("k", "segundo")).toBe(false);
      expect(await cache.get("k")).toBe("primero");
      await cache.delete("k");
      expect(await cache.setIfAbsent("k", "tercero")).toBe(true);
      expect(await cache.get("k")).toBe("tercero");
      // También lo que se guardó con `set` cuenta como existente.
      await cache.set("otra", 1);
      expect(await cache.setIfAbsent("otra", 2)).toBe(false);
      expect(await cache.get("otra")).toBe(1);
    });

    it("setIfAbsent pisa lo vencido y respeta lo vigente", async () => {
      const { cache, clock } = await open();
      expect(await cache.setIfAbsent("k", "a", { ttlMs: 1000 })).toBe(true);
      clock.advance(999);
      expect(await cache.setIfAbsent("k", "b", { ttlMs: 1000 })).toBe(false);
      clock.advance(1);
      expect(await cache.setIfAbsent("k", "c", { ttlMs: 1000 })).toBe(true);
      expect(await cache.get("k")).toBe("c");
      clock.advance(1000);
      expect(await cache.get("k")).toBeUndefined();
    });

    it("setIfAbsent valida igual que set", async () => {
      const { cache } = await open();
      await expect(cache.setIfAbsent("", 1)).rejects.toMatchObject({ code: "validation_failed" });
      await expect(cache.setIfAbsent("k", 1, { ttlMs: 0 })).rejects.toMatchObject({
        code: "validation_failed",
      });
      await expect(cache.setIfAbsent("k", undefined as unknown as JsonValue)).rejects.toMatchObject(
        { code: "validation_failed" },
      );
      expect(await cache.get("k")).toBeUndefined();
    });

    it("veinte reclamos a la vez sobre la misma clave dejan un solo ganador", async () => {
      const { cache, sibling } = await open();
      const caches = [cache, ...(sibling ? [sibling(), sibling(), sibling()] : [])];
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (caches[i % caches.length] ?? cache).setIfAbsent("carrera", i, { ttlMs: 60_000 }),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results.findIndex(Boolean);
      expect(await cache.get("carrera")).toBe(winner);
    });

    it("renewIfOwner renueva el reclamo del dueño, con el mismo valor y un plazo nuevo", async () => {
      const { cache, clock } = await open();
      expect(await cache.setIfAbsent("k", "A", { ttlMs: 1000 })).toBe(true);
      clock.advance(900);
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 1000 })).toBe(true);
      // El plazo original ya pasó y el reclamo sigue, con su dueño.
      clock.advance(900);
      expect(await cache.get("k")).toBe("A");
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 1000 })).toBe(true);
      clock.advance(999);
      expect(await cache.get("k")).toBe("A");
      clock.advance(1);
      expect(await cache.get("k")).toBeUndefined();
    });

    it("renewIfOwner no toca lo que no es del dueño: otro valor, otro tipo o nada", async () => {
      const { cache, clock } = await open();
      expect(await cache.renewIfOwner("falta", "A", { ttlMs: 1000 })).toBe(false);
      expect(await cache.get("falta")).toBeUndefined();
      await cache.setIfAbsent("k", "B", { ttlMs: 1000 });
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 60_000 })).toBe(false);
      // Un valor que no es texto no es de nadie: el número 1 no es el dueño "1".
      await cache.set("numero", 1, { ttlMs: 1000 });
      expect(await cache.renewIfOwner("numero", "1", { ttlMs: 60_000 })).toBe(false);
      clock.advance(1000);
      // Ninguna renovación ajena le alargó la vida.
      expect(await cache.get("k")).toBeUndefined();
      expect(await cache.get("numero")).toBeUndefined();
    });

    it("renewIfOwner de una entrada vencida cuenta como ausente: no la revive", async () => {
      const { cache, clock } = await open();
      await cache.setIfAbsent("k", "A", { ttlMs: 1000 });
      clock.advance(1000);
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 60_000 })).toBe(false);
      expect(await cache.get("k")).toBeUndefined();
      // Y el turno queda libre para otro.
      expect(await cache.setIfAbsent("k", "B", { ttlMs: 1000 })).toBe(true);
      expect(await cache.get("k")).toBe("B");
    });

    it("releaseIfOwner borra el reclamo del dueño y nada más", async () => {
      const { cache } = await open();
      await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
      expect(await cache.releaseIfOwner("k", "B")).toBe(false);
      expect(await cache.get("k")).toBe("A");
      expect(await cache.releaseIfOwner("k", "A")).toBe(true);
      expect(await cache.get("k")).toBeUndefined();
      // Soltar de nuevo, o soltar lo que no existe, no es un error y dice que no hizo nada.
      expect(await cache.releaseIfOwner("k", "A")).toBe(false);
      expect(await cache.setIfAbsent("k", "B", { ttlMs: 60_000 })).toBe(true);
      // Un valor que no es texto no es de nadie.
      await cache.set("numero", 1);
      expect(await cache.releaseIfOwner("numero", "1")).toBe(false);
      expect(await cache.get("numero")).toBe(1);
    });

    it("releaseIfOwner de una entrada vencida cuenta como ausente", async () => {
      const { cache, clock } = await open();
      await cache.setIfAbsent("k", "A", { ttlMs: 1000 });
      clock.advance(1000);
      expect(await cache.releaseIfOwner("k", "A")).toBe(false);
    });

    it("renovar o soltar después de soltar no vuelve a poner el reclamo", async () => {
      const { cache } = await open();
      await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
      expect(await cache.releaseIfOwner("k", "A")).toBe(true);
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 60_000 })).toBe(false);
      expect(await cache.get("k")).toBeUndefined();
    });

    it("con dos dueños y un reclamo vencido, quien llega tarde no pierde ni pisa el del otro", async () => {
      const { cache, clock } = await open();
      // A reclama y se queda sin renovar: su reclamo vence y B lo toma.
      expect(await cache.setIfAbsent("k", "A", { ttlMs: 1000 })).toBe(true);
      clock.advance(1000);
      expect(await cache.setIfAbsent("k", "B", { ttlMs: 5000 })).toBe(true);
      // A vuelve tarde: no renueva ni suelta el reclamo de B, y B no cambia de dueño ni de plazo.
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 60_000 })).toBe(false);
      expect(await cache.releaseIfOwner("k", "A")).toBe(false);
      expect(await cache.get("k")).toBe("B");
      // Un tercero sigue sin poder reclamar mientras el de B vale.
      expect(await cache.setIfAbsent("k", "C", { ttlMs: 5000 })).toBe(false);
      clock.advance(4999);
      expect(await cache.get("k")).toBe("B");
      // El plazo de B es el suyo: el intento de A no se lo alargó.
      clock.advance(1);
      expect(await cache.get("k")).toBeUndefined();
      // B, el dueño, sí renueva y suelta.
      expect(await cache.setIfAbsent("k", "B", { ttlMs: 5000 })).toBe(true);
      expect(await cache.renewIfOwner("k", "B", { ttlMs: 1000 })).toBe(true);
      expect(await cache.releaseIfOwner("k", "B")).toBe(true);
      expect(await cache.setIfAbsent("k", "C", { ttlMs: 5000 })).toBe(true);
    });

    it("un reclamo sin plazo: renovarlo le pone plazo, y soltarlo lo borra", async () => {
      const { cache, clock } = await open();
      // Sin `ttlMs` no vence nunca.
      expect(await cache.setIfAbsent("k", "A")).toBe(true);
      clock.advance(10 * 365 * 24 * 3600_000);
      expect(await cache.get("k")).toBe("A");
      // Renovarlo le da el plazo de la renovación, contado desde ahora, y el mismo dueño.
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 1000 })).toBe(true);
      clock.advance(999);
      expect(await cache.get("k")).toBe("A");
      clock.advance(1);
      expect(await cache.get("k")).toBeUndefined();
      // Soltarlo, aunque no tenga plazo, lo borra, y solo si es del dueño.
      expect(await cache.setIfAbsent("j", "A")).toBe(true);
      expect(await cache.releaseIfOwner("j", "B")).toBe(false);
      expect(await cache.get("j")).toBe("A");
      expect(await cache.releaseIfOwner("j", "A")).toBe(true);
      expect(await cache.get("j")).toBeUndefined();
      expect(await cache.setIfAbsent("j", "B")).toBe(true);
    });

    it("en el borde del vencimiento: un instante antes gana quien renueva, en el instante gana quien reclama, nunca los dos", async () => {
      const { cache, clock, sibling } = await open();
      const other = sibling ? sibling() : cache;
      // Un milisegundo antes del vencimiento A sigue siendo el dueño: renueva, y B no reclama. El
      // orden en que lleguen no cambia nada, porque el reloj no se mueve.
      for (let round = 0; round < 10; round += 1) {
        const key = `antes-${round}`;
        expect(await cache.setIfAbsent(key, "A", { ttlMs: 1000 })).toBe(true);
        clock.advance(999);
        const [bClaimed, aRenewed] = await Promise.all([
          other.setIfAbsent(key, "B", { ttlMs: 5000 }),
          cache.renewIfOwner(key, "A", { ttlMs: 5000 }),
        ]);
        expect([bClaimed, aRenewed]).toEqual([false, true]);
        expect(await cache.get(key)).toBe("A");
        clock.advance(5000);
      }
      // En el instante del vencimiento el reclamo de A ya no existe: reclama B, y las
      // renovaciones y sueltas de A no hacen nada, lleguen antes o después del reclamo de B.
      for (let round = 0; round < 10; round += 1) {
        const key = `borde-${round}`;
        expect(await cache.setIfAbsent(key, "A", { ttlMs: 1000 })).toBe(true);
        clock.advance(1000);
        const [bClaimed, aRenewed, aReleased] = await Promise.all([
          other.setIfAbsent(key, "B", { ttlMs: 5000 }),
          cache.renewIfOwner(key, "A", { ttlMs: 3_600_000 }),
          cache.releaseIfOwner(key, "A"),
        ]);
        expect([bClaimed, aRenewed, aReleased]).toEqual([true, false, false]);
        expect(await cache.get(key)).toBe("B");
        // El plazo es el de B: lo de A no se lo alargó.
        clock.advance(4999);
        expect(await cache.get(key)).toBe("B");
        clock.advance(1);
        expect(await cache.get(key)).toBeUndefined();
      }
    });

    it("renewIfOwner y releaseIfOwner validan igual que set", async () => {
      const { cache } = await open();
      await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
      for (const key of ["", "x".repeat(513), "a\nb"]) {
        await expect(cache.renewIfOwner(key, "A", { ttlMs: 1000 })).rejects.toMatchObject({
          code: "validation_failed",
        });
        await expect(cache.releaseIfOwner(key, "A")).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
      for (const ttlMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(cache.renewIfOwner("k", "A", { ttlMs })).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
      // El plazo es obligatorio al renovar.
      await expect(
        cache.renewIfOwner("k", "A", {} as unknown as { ttlMs: number }),
      ).rejects.toMatchObject({ code: "validation_failed" });
      // El dueño es un texto.
      for (const owner of [1, null, { a: 1 }, undefined]) {
        await expect(
          cache.renewIfOwner("k", owner as unknown as string, { ttlMs: 1000 }),
        ).rejects.toMatchObject({ code: "validation_failed" });
        await expect(cache.releaseIfOwner("k", owner as unknown as string)).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
      expect(await cache.get("k")).toBe("A");
    });

    it("dos dueños renovando y soltando a la vez, de dos instancias: solo el dueño lo logra", async () => {
      const { cache, sibling } = await open();
      const one = cache;
      const two = sibling ? sibling() : cache;
      await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
      const renewals = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (i % 2 === 0 ? one : two).renewIfOwner("k", i % 4 < 2 ? "A" : "B", { ttlMs: 60_000 }),
        ),
      );
      expect(renewals).toEqual(Array.from({ length: 20 }, (_, i) => i % 4 < 2));
      expect(await cache.get("k")).toBe("A");
      const releases = await Promise.all(
        ["B", "A", "B", "A", "B", "A"].map((owner, i) =>
          (i % 2 === 0 ? one : two).releaseIfOwner("k", owner),
        ),
      );
      // Un solo "A" borra; los demás ven que ya no hay nada o que no son el dueño.
      expect(releases.filter(Boolean)).toHaveLength(1);
      expect(await cache.get("k")).toBeUndefined();
    });

    if (options.shared) {
      it("si es compartida, otra instancia ve lo guardado y lo borrado", async () => {
        const { cache, sibling } = await open();
        if (!sibling) throw new Error("una caché compartida tiene que entregar `sibling`");
        const other = sibling();
        await cache.set("k", { de: "una" });
        expect(await other.get("k")).toEqual({ de: "una" });
        await other.delete("k");
        expect(await cache.get("k")).toBeUndefined();
      });
    }
  });
}
