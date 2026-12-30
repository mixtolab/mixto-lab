/**
 * Result cache (task 10 of F1, ADR 0041): saving compressed, sending the large to the file store,
 * and that twenty equal requests leave a single account. Against the real Postgres cache and files
 * (disk, and an S3 service if there are `TEST_S3_*` variables).
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { closeDatabase, createDatabase } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryCache } from "../cache/memory";
import { createPostgresCache } from "../cache/postgres";
import type { Cache, JsonValue } from "../cache/types";
import { createDiskFileStore } from "../files/disk";
import { createS3FileStore } from "../files/s3";
import type { FileStore } from "../files/types";
import { createManualClock } from "../testing/clock";
import { describeResultCacheDating } from "../testing/result-cache-dating";
import { describeResultCacheStale } from "../testing/result-cache-stale";
import { serviceSuite } from "../testing/services";
import { S3_TEST_VARIABLES } from "../testing/services-env";
import {
  createResultCache,
  pruneResultFiles,
  type ResultCache,
  type ResultCacheOptions,
  type ResultKey,
  resultNames,
} from "./result-cache";

let test: TestDatabase;
let dir: string;
let files: FileStore;
let cache: Cache;

beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await test.db.execute(sql`truncate cache_entry`);
  dir = await mkdtemp(join(tmpdir(), "mixto-qres-"));
  files = createDiskFileStore(dir);
  cache = createPostgresCache(test.db);
  return async () => {
    await rm(dir, { recursive: true, force: true });
  };
});

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");
const keyOf = (text: string, workspaceId = randomUUID()): ResultKey => ({
  workspaceId,
  digest: digestOf(text),
});

function build(extra: Partial<ResultCacheOptions> = {}): ResultCache {
  return createResultCache({
    cache,
    files,
    inlineMaxBytes: 1024,
    maxAgeMs: 24 * 3600_000,
    ...extra,
  });
}

const noExpiry = () => null;
const never = (): never => {
  throw new Error("no debía calcularse");
};
const timeout = () => new Error("tiempo");
const aborted = () => new Error("cancelada");

/** A result with repetitive rows: it compresses very well. */
function rowsOf(count: number): JsonValue {
  return {
    columns: ["id", "region", "monto"],
    rows: Array.from({ length: count }, (_, i) => [i, "norte", "100.50"]),
  };
}

function request<T extends JsonValue>(
  key: ResultKey,
  compute: () => Promise<T>,
  extra: {
    expiresOf?: (at: Date) => Date | null;
    waitMs?: number;
    signal?: AbortSignal;
  } = {},
) {
  return {
    ...key,
    compute,
    expiresOf: extra.expiresOf ?? noExpiry,
    waitMs: extra.waitMs ?? 5000,
    signal: extra.signal,
    onTimeout: timeout,
    onAbort: aborted,
  };
}

/**
 * Notes what happens with the claim, without the warning of unanswered renewals. That warning comes out
 * when Postgres takes longer than a few beats: it depends on the machine, not on what is tested, and
 * has its own test. Any other extra warning is noted and seen.
 */
function noteWithoutStalls(events: string[]): (event: string) => void {
  return (event) => {
    if (event !== "result_cache.renew_stalled") events.push(event);
  };
}

/** Waits for a condition that changes through the work of others, looking every 10 ms. */
async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Nunca ocurrió: ${what}`);
}

/**
 * Puts the heartbeat that renews the claim in the hands of the test: it beats once per call and never
 * on its own. With the real one (every `leaseMs / 3`), a slow machine fits more beats than the test
 * counts on between two of its steps, and each one leaves another renewal in flight. Only
 * `setInterval` is replaced: Postgres and the waits of the test keep their real time. It is for a
 * test with a single computation at a time.
 */
function manualHeartbeat(): () => Promise<void> {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return async () => {
    // The heartbeat starts when the cache answers the claim, a bit after the claim is seen.
    await until(() => vi.getTimerCount() === 1, "el latido está andando");
    vi.advanceTimersToNextTimer();
  };
}

/** Gives up with a text instead of hanging: that way an endless wait shows as a test failure. */
async function settlesBefore<T>(work: Promise<T>, giveUpMs: number): Promise<T | "colgada"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<"colgada">((resolve) => {
    timer = setTimeout(() => resolve("colgada"), giveUpMs);
  });
  try {
    return await Promise.race([work, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

describe("guardar y leer", () => {
  it("lo que entra es lo que sale, comprimido en la caché", async () => {
    const results = build({ inlineMaxBytes: 1_000_000 });
    const key = keyOf("a");
    const value = rowsOf(2000);
    const served = await results.serve(request(key, async () => value));
    expect(served.origin).toBe("computed");
    const stored = await results.read(key);
    expect(stored?.value).toEqual(value);

    // What is saved in the cache database weighs much less than the result's JSON (base64 included).
    const names = resultNames(key);
    const raw = await test.db.execute<{ size: number }>(
      sql`select length(value) as size from cache_entry where key = ${names.entry}`,
    );
    const stored_bytes = Number(raw.rows[0]?.size);
    expect(stored_bytes).toBeGreaterThan(0);
    expect(stored_bytes).toBeLessThan(JSON.stringify(value).length / 5);
    // A small result does not touch the file store.
    expect(await files.list()).toEqual([]);
  });

  it("un resultado grande va al almacén de archivos y la caché guarda solo la referencia", async () => {
    // Data that does not compress: random bytes written in hexadecimal.
    const noise = Array.from({ length: 400 }, () => randomUUID() + randomUUID());
    const value: JsonValue = { filas: noise };
    const results = build({ inlineMaxBytes: 2048 });
    const key = keyOf("grande");
    await results.serve(request(key, async () => value));

    const names = resultNames(key);
    const listed = await files.list(`qres/${key.workspaceId}/`);
    expect(listed.map((f) => f.key)).toEqual([names.file]);
    const envelope = await cache.get<{ body: Record<string, JsonValue> }>(names.entry);
    expect(envelope?.body).toMatchObject({ file: names.file });
    expect(envelope?.body).not.toHaveProperty("inline");
    // What stays in the cache is a small reference, not the data.
    expect(JSON.stringify(envelope).length).toBeLessThan(500);

    expect((await results.read(key))?.value).toEqual(value);
  });

  it("un archivo que falta, cambiado o dañado es 'no hay resultado', no un error", async () => {
    const value: JsonValue = { filas: Array.from({ length: 300 }, () => randomUUID()) };
    const errors: string[] = [];
    const results = build({ inlineMaxBytes: 512, onError: (event) => errors.push(event) });
    const key = keyOf("dañado");
    await results.serve(request(key, async () => value));
    const names = resultNames(key);

    await files.delete(names.file);
    expect(await results.read(key)).toBeUndefined();

    await files.put(names.file, new Uint8Array([1, 2, 3]));
    expect(await results.read(key)).toBeUndefined();
    expect(errors).toContain("result_cache.file_mismatch");

    // And the next request computes it again and repairs it.
    const again = await results.serve(request(key, async () => value));
    expect(again.origin).toBe("computed");
    expect((await results.read(key))?.value).toEqual(value);
  });

  it("un archivo cambiado que conserva su largo y se descomprime bien tampoco se entrega (revisión)", async () => {
    // What really detects it is the SHA-256: the length is the same, the gzip is valid and the JSON
    // has the same size, but says something else.
    const errors: string[] = [];
    const results = build({ inlineMaxBytes: 512, onError: (event) => errors.push(event) });
    const key = keyOf("mismo-largo");
    const value: JsonValue = { filas: Array.from({ length: 300 }, () => randomUUID()) };
    await results.serve(request(key, async () => value));
    const names = resultNames(key);
    const original = await files.get(names.file);
    if (original === undefined) throw new Error("se esperaba el archivo");
    const json = Buffer.from(JSON.stringify(value), "utf8");
    let forged: Buffer | undefined;
    for (let at = 0; at < json.length && forged === undefined; at += 1) {
      const char = String.fromCharCode(json[at] ?? 0);
      if (!/[0-9a-f]/.test(char)) continue;
      const copy = Buffer.from(json);
      copy[at] = char === "0" ? 0x31 : 0x30;
      const packed = gzipSync(copy);
      if (packed.length === original.length) forged = packed;
    }
    if (forged === undefined) throw new Error("no salió un cambio del mismo largo");
    await files.put(names.file, forged);
    expect(await results.read(key)).toBeUndefined();
    expect(errors).toContain("result_cache.file_mismatch");
  });

  it("la referencia de una entrada tiene que ser el archivo de su propia llave (revisión)", async () => {
    // A large result of a workspace, saved as it should be.
    const results = build({ inlineMaxBytes: 512 });
    const theirs = keyOf("ajeno");
    await results.serve(
      request(theirs, async () => ({ filas: Array.from({ length: 300 }, () => randomUUID()) })),
    );
    const envelope = await cache.get(resultNames(theirs).entry);
    if (envelope === undefined) throw new Error("se esperaba la entrada");
    // An entry of another workspace pointing to that file, with its exact size and hash, does not
    // deliver it: each key only reads its own file.
    const mine = keyOf("propio");
    await cache.set(resultNames(mine).entry, envelope);
    expect(await results.read(mine)).toBeUndefined();
    expect((await results.read(theirs))?.value).toBeDefined();
  });

  it("una entrada con otro formato se lee como 'no hay'", async () => {
    const results = build();
    const key = keyOf("formato");
    await cache.set(resultNames(key).entry, { v: 99, storedAt: "x", size: 1, body: {} });
    expect(await results.read(key)).toBeUndefined();
    await cache.set(resultNames(key).entry, "basura");
    expect(await results.read(key)).toBeUndefined();
  });

  it("las llaves deben ser un espacio y una huella válidos", () => {
    expect(() => resultNames({ workspaceId: "../x", digest: digestOf("a") })).toThrow();
    expect(() => resultNames({ workspaceId: randomUUID(), digest: "corta" })).toThrow();
  });
});

// Against a real S3 service; the run can demand it (`MIXTO_TEST_REQUIRE_SERVICES=s3`, ADR 0107).
serviceSuite("s3", S3_TEST_VARIABLES, "guardar y leer contra un servicio S3 real", () => {
  it("un resultado grande va al servicio y sale de él, y evict lo borra", async () => {
    const s3 = createS3FileStore({
      endpoint: process.env.TEST_S3_ENDPOINT ?? "",
      region: process.env.TEST_S3_REGION ?? "us-east-1",
      bucket: process.env.TEST_S3_BUCKET ?? "",
      accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? "",
    });
    const results = build({ files: s3, inlineMaxBytes: 1024 });
    const key = keyOf("s3");
    const value: JsonValue = { filas: Array.from({ length: 300 }, () => randomUUID()) };
    try {
      await results.serve(request(key, async () => value));
      expect(await s3.list(`qres/${key.workspaceId}/`)).toHaveLength(1);
      expect((await results.read(key))?.value).toEqual(value);
    } finally {
      await results.evict(key);
    }
    expect(await s3.list(`qres/${key.workspaceId}/`)).toEqual([]);
  });
});

describe("vigencia", () => {
  it("entrega lo guardado mientras vale y vuelve a calcular al vencer", async () => {
    const clock = createManualClock();
    const memory = createMemoryCache({ now: clock.now });
    const results = build({ cache: memory, now: clock.now });
    const key = keyOf("vigencia");
    let calls = 0;
    const compute = async () => ({ llamada: ++calls });
    const ttl = (at: Date) => new Date(at.getTime() + 60_000);

    const first = await results.serve(request(key, compute, { expiresOf: ttl }));
    expect([first.origin, first.value]).toEqual(["computed", { llamada: 1 }]);
    expect(first.expiresAt?.toISOString()).toBe("2030-01-01T00:01:00.000Z");

    clock.advance(59_999);
    const second = await results.serve(request(key, compute, { expiresOf: ttl }));
    expect([second.origin, second.value]).toEqual(["cache", { llamada: 1 }]);
    expect(second.storedAt).toEqual(first.storedAt);

    clock.advance(1);
    const third = await results.serve(request(key, compute, { expiresOf: ttl }));
    expect([third.origin, third.value]).toEqual(["computed", { llamada: 2 }]);
  });

  it("la política vigente decide: acortarla vence lo ya guardado", async () => {
    const clock = createManualClock();
    const memory = createMemoryCache({ now: clock.now });
    const results = build({ cache: memory, now: clock.now });
    const key = keyOf("acortar");
    let calls = 0;
    const compute = async () => ({ llamada: ++calls });
    await results.serve(
      request(key, compute, { expiresOf: (at) => new Date(at.getTime() + 3600_000) }),
    );
    clock.advance(10 * 60_000);
    const shorter = await results.serve(
      request(key, compute, { expiresOf: (at) => new Date(at.getTime() + 5 * 60_000) }),
    );
    expect([shorter.origin, shorter.value]).toEqual(["computed", { llamada: 2 }]);
  });

  it("sin vencimiento (manual) vive hasta el tope de vida de la instalación, y no más", async () => {
    const clock = createManualClock();
    const memory = createMemoryCache({ now: clock.now });
    const results = build({ cache: memory, now: clock.now, maxAgeMs: 3600_000 });
    const key = keyOf("manual");
    let calls = 0;
    const compute = async () => ({ llamada: ++calls });
    await results.serve(request(key, compute));
    clock.advance(3600_000 - 1);
    expect((await results.serve(request(key, compute))).origin).toBe("cache");
    clock.advance(1);
    const after = await results.serve(request(key, compute));
    expect([after.origin, after.value]).toEqual(["computed", { llamada: 2 }]);
  });

  it("bajar el tope de vida vence lo que se guardó con el tope anterior (revisión)", async () => {
    // The entry is still in the store (it lives what the cap said when it was saved), but with
    // today's cap it is already old: it is not delivered.
    const clock = createManualClock();
    const memory = createMemoryCache({ now: clock.now });
    const before = build({ cache: memory, now: clock.now, maxAgeMs: 24 * 3600_000 });
    const after = build({ cache: memory, now: clock.now, maxAgeMs: 3600_000 });
    const key = keyOf("tope");
    let calls = 0;
    const compute = async () => ({ llamada: ++calls });
    await before.serve(request(key, compute));
    clock.advance(2 * 3600_000);
    const served = await after.serve(request(key, compute));
    expect([served.origin, served.value]).toEqual(["computed", { llamada: 2 }]);
  });

  it("lo que ya nació vencido no se guarda", async () => {
    const results = build();
    const key = keyOf("vencido");
    const expired = (at: Date) => at;
    await results.serve(request(key, async () => 1, { expiresOf: expired }));
    expect(await results.read(key)).toBeUndefined();
  });

  it("evict borra la entrada y el archivo", async () => {
    const results = build({ inlineMaxBytes: 256 });
    const key = keyOf("evict");
    await results.serve(
      request(key, async () => ({ filas: Array.from({ length: 200 }, () => randomUUID()) })),
    );
    // Only the results: the delivery to those who were waiting (`qdeliver/`, ADR 0130) lives apart.
    expect(await files.list("qres/")).toHaveLength(1);
    await results.evict(key);
    expect(await results.read(key)).toBeUndefined();
    expect(await files.list("qres/")).toEqual([]);
  });
});

describe("una sola cuenta", () => {
  const slow =
    (counter: { calls: number }, value: JsonValue, ms = 400) =>
    async () => {
      counter.calls += 1;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return value;
    };

  it("veinte peticiones iguales a la vez, de dos instancias, calculan una vez", async () => {
    // Two "instances": each with its own cache and its own result, on the same database.
    const one = build({ cache: createPostgresCache(test.db) });
    const other = build({ cache: createPostgresCache(test.db) });
    const key = keyOf("veinte");
    const counter = { calls: 0 };
    const value = rowsOf(50);
    const served = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 === 0 ? one : other).serve(request(key, slow(counter, value))),
      ),
    );
    expect(counter.calls).toBe(1);
    expect(served.map((s) => s.value)).toEqual(Array(20).fill(value));
    expect(served.filter((s) => s.origin === "computed")).toHaveLength(1);
    expect(served.filter((s) => s.origin === "cache")).toHaveLength(19);
    // And nobody leaves the claim set.
    expect(await cache.get(resultNames(key).flight)).toBeUndefined();
  });

  it("llaves distintas no se esperan entre sí", async () => {
    const results = build();
    const counter = { calls: 0 };
    await Promise.all(
      ["a", "b", "c"].map((name) => results.serve(request(keyOf(name), slow(counter, name, 100)))),
    );
    expect(counter.calls).toBe(3);
  });

  it("si quien calcula falla, no se guarda nada y otra petición toma el turno", async () => {
    const results = build();
    const key = keyOf("falla");
    let calls = 0;
    const compute = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (calls === 1) throw new Error("la fuente se cayó");
      return { bien: true };
    };
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => results.serve(request(key, compute))),
    );
    const rejected = outcomes.filter((o) => o.status === "rejected");
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    // The error belongs only to whoever was computing; the others go on with their result.
    expect(rejected).toHaveLength(1);
    expect(fulfilled).toHaveLength(4);
    expect(calls).toBe(2);
    expect(await cache.get(resultNames(key).flight)).toBeUndefined();
  });

  it("si quien calculaba murió, su reclamo vence y otro calcula", async () => {
    const results = build({ leaseMs: 300 });
    const key = keyOf("muerto");
    // Someone claimed and never came back: a claim is left without being renewed.
    await cache.setIfAbsent(resultNames(key).flight, "proceso-muerto", { ttlMs: 300 });
    const counter = { calls: 0 };
    const started = Date.now();
    const served = await results.serve(request(key, slow(counter, "listo", 10)));
    expect(served.origin).toBe("computed");
    expect(counter.calls).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });

  it("si quien calcula deja de renovar su reclamo (su proceso murió), otra instancia lo toma (revisión)", async () => {
    // The claim is set by `serve` itself, not by the test: that way it is seen that it expires by
    // itself. The first instance can no longer write to the cache, which is what the others see
    // when a process crashes halfway through a computation: the claim stops being renewed.
    const mute: Cache = {
      ...cache,
      renewIfOwner: async () => {
        throw new Error("proceso caído");
      },
    };
    const dead = build({ cache: mute, leaseMs: 300 });
    const alive = build({ leaseMs: 300 });
    const key = keyOf("caido");
    let release: (value: JsonValue) => void = () => {};
    const hung = dead.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            release = resolve;
          }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const counter = { calls: 0 };
    const started = Date.now();
    const served = await alive.serve(request(key, slow(counter, "listo", 10), { waitMs: 3000 }));
    expect([served.origin, served.value]).toEqual(["computed", "listo"]);
    expect(counter.calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
    release("tarde");
    await hung;
  });

  it("quien gana el reclamo mira de nuevo antes de calcular: otro pudo terminar justo antes (revisión)", async () => {
    // Between the first look and the claim, another instance computes, saves and releases. It is
    // set up without depending on the clock: the other finishes right when this one is about to
    // claim.
    const key = keyOf("segunda-mirada");
    const first = build();
    const racing: Cache = {
      ...cache,
      async setIfAbsent(name, value, options) {
        if (name === resultNames(key).flight) {
          await first.serve(request(key, async () => "de la otra"));
        }
        return cache.setIfAbsent(name, value, options);
      },
    };
    const late = build({ cache: racing });
    const served = await late.serve(request(key, never));
    expect([served.origin, served.value]).toEqual(["cache", "de la otra"]);
  });

  it("quien calcula renueva su reclamo: uno lento no es tomado por otro", async () => {
    // The expiry is marked by a clock the test moves: the claim expires if nobody renews it,
    // however long Postgres takes.
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("lento");
    const flight = resultNames(key).flight;
    const expiry = async () => {
      const rows = await test.db.execute<{ expires_at: string }>(
        sql`select expires_at::text as expires_at from cache_entry where key = ${flight}`,
      );
      return rows.rows[0]?.expires_at;
    };
    const counter = { calls: 0 };
    let finish: (value: JsonValue) => void = () => {};
    const finished = new Promise<JsonValue>((resolve) => {
      finish = resolve;
    });
    const compute = async () => {
      counter.calls += 1;
      return finished;
    };
    // One at a time: a delayed renewal cannot arrive after a newer one and shorten it.
    let last: Promise<unknown> = Promise.resolve();
    const a = build({
      leaseMs: 300,
      cache: {
        ...timed,
        renewIfOwner(k, owner, options) {
          const next = last.then(() => timed.renewIfOwner(k, owner, options));
          last = next.catch(() => {});
          return next;
        },
      },
    });
    let attempts = 0;
    const b = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          const won = await timed.setIfAbsent(k, value, options);
          if (k === flight) attempts += 1;
          return won;
        },
      },
    });
    const servedA = a.serve(request(key, compute));
    await until(() => counter.calls === 1, "A está calculando");
    const owner = await timed.get(flight);
    expect(typeof owner).toBe("string");
    const servedB = b.serve(request(key, compute, { waitMs: 60_000 }));

    // The computation lasts longer than the claim (twice 250 against 300); without renewing, B
    // would have gotten in.
    for (const round of [1, 2]) {
      const before = await expiry();
      clock.advance(250);
      await until(async () => (await expiry()) !== before, `llegó la renovación ${round}`);
      const seen = attempts;
      await until(() => attempts >= seen + 2, `B intentó reclamar en la vuelta ${round}`);
      expect(await timed.get(flight)).toBe(owner);
    }
    expect(counter.calls).toBe(1);

    finish("mismo");
    const served = await Promise.all([servedA, servedB]);
    expect(served.map((s) => s.value)).toEqual(["mismo", "mismo"]);
    expect(served.map((s) => s.origin)).toEqual(["computed", "cache"]);
    expect(counter.calls).toBe(1);
  });

  it("quien vuelve tarde no renueva ni suelta el reclamo de otro: un tercero no calcula de más", async () => {
    // The expiry is marked by a clock the test moves, not real time: A's claim expires when the
    // test says so and B's does not expire while the test does not move it. With real time, a few
    // of B's beats delayed more than the deadline would let a third one claim.
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("dos-dueños");
    const flight = resultNames(key).flight;
    const events: string[] = [];
    // Who set each claim, and how many times it tried, looked at from outside.
    const claimed = new Map<string, string[]>();
    const attempts = new Map<string, number>();
    const spy = (name: string, over: Partial<Cache> = {}): Cache => {
      const claims: string[] = [];
      claimed.set(name, claims);
      return {
        ...timed,
        async setIfAbsent(k, value, options) {
          const won = await timed.setIfAbsent(k, value, options);
          if (k === flight) {
            attempts.set(name, (attempts.get(name) ?? 0) + 1);
            if (won && typeof value === "string") claims.push(value);
          }
          return won;
        },
        ...over,
      };
    };

    // A stops: its renewals are held until the test releases them.
    let openRenewals: () => void = () => {};
    const renewalsHeld = new Promise<void>((resolve) => {
      openRenewals = resolve;
    });
    const a = build({
      leaseMs: 300,
      onError: (event) => events.push(event),
      cache: spy("A", {
        async renewIfOwner(k, owner, options) {
          await renewalsHeld;
          return timed.renewIfOwner(k, owner, options);
        },
      }),
    });
    let finishA: (value: JsonValue) => void = () => {};
    // `keep` says no: A's things are not saved, so what a third one sees depends only on the claim.
    const servedA = a.serve({
      ...request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finishA = resolve;
          }),
      ),
      keep: async () => false,
    });
    await until(() => (claimed.get("A") ?? []).length === 1, "A tomó el reclamo");

    // B waits, A's claim expires without being renewed (the test moves the clock), and B takes it.
    clock.advance(1000);
    const b = build({ leaseMs: 300, cache: spy("B") });
    let finishB: (value: JsonValue) => void = () => {};
    const counter = { calls: 0 };
    const servedB = b.serve(
      request(
        key,
        () => {
          counter.calls += 1;
          return new Promise<JsonValue>((resolve) => {
            finishB = resolve;
          });
        },
        { waitMs: 10_000 },
      ),
    );
    await until(() => (claimed.get("B") ?? []).length === 1, "B tomó el reclamo vencido de A");
    const [ownerA] = claimed.get("A") ?? [];
    const [ownerB] = claimed.get("B") ?? [];
    expect(typeof ownerA).toBe("string");
    expect(ownerB).not.toBe(ownerA);
    expect(await timed.get(flight)).toBe(ownerB);

    // A comes back and its renewal arrives late: it is not its own, so it neither renews nor
    // changes the owner.
    openRenewals();
    await until(() => events.includes("result_cache.lease_lost"), "A supo que perdió el reclamo");
    expect(await timed.get(flight)).toBe(ownerB);

    // A finishes and releases late: it does not delete B's claim either.
    finishA("de A");
    expect((await servedA).value).toBe("de A");
    expect(await timed.get(flight)).toBe(ownerB);

    // A third one arriving now does not compute: it keeps waiting for B.
    const c = build({ leaseMs: 300, cache: spy("C") });
    const thirdCounter = { calls: 0 };
    const servedC = c.serve(
      request(
        key,
        async () => {
          thirdCounter.calls += 1;
          return "de C";
        },
        { waitMs: 10_000 },
      ),
    );
    // C tries to claim several times (it polls every few milliseconds) and wins none.
    await until(() => (attempts.get("C") ?? 0) >= 3, "C intentó reclamar tres veces");
    expect(claimed.get("C")).toEqual([]);
    expect(thirdCounter.calls).toBe(0);

    finishB("de B");
    const [fromB, fromC] = await Promise.all([servedB, servedC]);
    expect([fromB.origin, fromB.value]).toEqual(["computed", "de B"]);
    expect([fromC.origin, fromC.value]).toEqual(["cache", "de B"]);
    expect(thirdCounter.calls).toBe(0);
    expect(counter.calls).toBe(1);
    expect(await timed.get(flight)).toBeUndefined();
  });

  it("si el reclamo venció y nadie lo tomó, quien calcula lo vuelve a tomar: quien llega después no calcula de más", async () => {
    // The expiry is marked by a clock the test moves, not real time: the claim expires when the
    // test says so and not before.
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("vencido-y-libre");
    const flight = resultNames(key).flight;
    const expiry = async () => {
      const rows = await test.db.execute<{ expires_at: string }>(
        sql`select expires_at::text as expires_at from cache_entry where key = ${flight}`,
      );
      return rows.rows[0]?.expires_at;
    };
    const events: string[] = [];

    // A stops: its renewals are held until the test releases them. On releasing them they all
    // return together: each asks whether the claim is its own and waits for the others to have
    // asked too, so all see it expired before any takes it back.
    let opened = false;
    let openRenewals: () => void = () => {};
    const renewalsHeld = new Promise<void>((resolve) => {
      openRenewals = () => {
        opened = true;
        resolve();
      };
    });
    let held = 0;
    let back = 0;
    let allBack: () => void = () => {};
    const everyoneAsked = new Promise<void>((resolve) => {
      allBack = resolve;
    });
    const a = build({
      leaseMs: 300,
      onError: noteWithoutStalls(events),
      cache: {
        ...timed,
        async renewIfOwner(k, owner, options) {
          if (opened) return timed.renewIfOwner(k, owner, options);
          held += 1;
          await renewalsHeld;
          const mine = await timed.renewIfOwner(k, owner, options);
          back += 1;
          if (back === held) allBack();
          await everyoneAsked;
          return mine;
        },
      },
    });
    let finishA: (value: JsonValue) => void = () => {};
    const servedA = a.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finishA = resolve;
          }),
      ),
    );
    await until(() => held >= 2, "A tiene dos renovaciones en curso");
    const ownerA = await timed.get(flight);
    expect(typeof ownerA).toBe("string");

    // A's claim expires and nobody takes it.
    clock.advance(1000);
    expect(await timed.get(flight)).toBeUndefined();

    // A comes back. Its renewals arrive late and at once, but the claim is free: one takes it back,
    // with its owner, and the others, which see it taken, do not give it up as lost.
    openRenewals();
    await until(
      () =>
        events.some((e) => e === "result_cache.lease_retaken" || e === "result_cache.lease_lost"),
      "A supo qué pasó con su reclamo",
    );
    expect(events).toEqual(["result_cache.lease_retaken"]);
    expect(await timed.get(flight)).toBe(ownerA);

    // And it keeps renewing it: the deadline moves with the clock.
    const before = await expiry();
    clock.advance(200);
    await until(async () => (await expiry()) !== before, "A renovó el reclamo que retomó");
    expect(await timed.get(flight)).toBe(ownerA);

    // Whoever arrives now does not win the claim or compute: it waits for A's.
    let attempts = 0;
    const counter = { calls: 0 };
    const d = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k === flight) attempts += 1;
          return timed.setIfAbsent(k, value, options);
        },
      },
    });
    const servedD = d.serve(
      request(
        key,
        async () => {
          counter.calls += 1;
          return "de D";
        },
        { waitMs: 10_000 },
      ),
    );
    await until(() => attempts >= 3 || counter.calls > 0, "D intentó reclamar tres veces");
    expect(counter.calls).toBe(0);

    finishA("de A");
    expect((await servedA).value).toBe("de A");
    const fromD = await servedD;
    expect([fromD.origin, fromD.value]).toEqual(["cache", "de A"]);
    expect(counter.calls).toBe(0);
    expect(await timed.get(flight)).toBeUndefined();
    expect(events).toEqual(["result_cache.lease_retaken"]);
  });

  it("si otro tomó el reclamo, quien calcula lo anota una vez y lo retoma cuando queda libre", async () => {
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("otro-lo-tomó-y-lo-soltó");
    const flight = resultNames(key).flight;
    const events: string[] = [];
    let opened = false;
    let openRenewals: () => void = () => {};
    const renewalsHeld = new Promise<void>((resolve) => {
      openRenewals = () => {
        opened = true;
        resolve();
      };
    });
    let calls = 0;
    let answered = 0;
    const a = build({
      leaseMs: 300,
      onError: noteWithoutStalls(events),
      cache: {
        ...timed,
        async renewIfOwner(k, owner, options) {
          calls += 1;
          if (!opened) await renewalsHeld;
          const mine = await timed.renewIfOwner(k, owner, options);
          answered += 1;
          return mine;
        },
      },
    });
    let finishA: (value: JsonValue) => void = () => {};
    const servedA = a.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finishA = resolve;
          }),
      ),
    );
    for (const count of [1, 2]) {
      await beat();
      await until(() => calls === count, `A tiene ${count} renovaciones en curso`);
    }
    const ownerA = await timed.get(flight);

    // A's claim expires and another takes it, without expiry: it is theirs until they release it.
    clock.advance(1000);
    expect(await timed.setIfAbsent(flight, "otro")).toBe(true);

    // A comes back: it does not touch it, and notes it only once even if it keeps looking on each
    // beat.
    openRenewals();
    // Each beat asks twice whether the claim is its own: before and after trying to take it back.
    await until(() => answered === 4, "A supo que perdió el reclamo");
    for (const total of [6, 8, 10]) {
      await beat();
      await until(() => answered === total, "A siguió mirando en otro latido");
    }
    expect(events).toEqual(["result_cache.lease_lost"]);
    expect(await timed.get(flight)).toBe("otro");

    // The other releases (it finished, or failed without saving anything). A takes it back with its
    // owner and goes on.
    expect(await timed.releaseIfOwner(flight, "otro")).toBe(true);
    await beat();
    // The event, not the cache: the claim is seen there before A gets its answer and notes it.
    await until(() => events.includes("result_cache.lease_retaken"), "A retomó el reclamo libre");
    expect(await timed.get(flight)).toBe(ownerA);
    expect(events).toEqual(["result_cache.lease_lost", "result_cache.lease_retaken"]);

    finishA("de A");
    expect((await servedA).value).toBe("de A");
    expect(await timed.get(flight)).toBeUndefined();
  });

  it("una renovación que no termina no frena a las siguientes: el reclamo no vence", async () => {
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("renovación-colgada");
    const flight = resultNames(key).flight;
    const expiry = async () => {
      const rows = await test.db.execute<{ expires_at: string }>(
        sql`select expires_at::text as expires_at from cache_entry where key = ${flight}`,
      );
      return rows.rows[0]?.expires_at;
    };
    const events: string[] = [];
    // The first renewal stays hung; the others pass.
    let calls = 0;
    let openFirst: () => void = () => {};
    const firstHeld = new Promise<void>((resolve) => {
      openFirst = resolve;
    });
    const results = build({
      leaseMs: 300,
      onError: noteWithoutStalls(events),
      cache: {
        ...timed,
        async renewIfOwner(k, owner, options) {
          calls += 1;
          if (calls === 1) await firstHeld;
          return timed.renewIfOwner(k, owner, options);
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    await beat();
    await until(() => calls === 1, "la primera renovación quedó en curso");
    const owner = await timed.get(flight);
    expect(typeof owner).toBe("string");
    // More than the claim deadline passes (twice 200 against 300), little by little: the renewals
    // that follow keep it.
    for (const round of [1, 2]) {
      const before = await expiry();
      clock.advance(200);
      await beat();
      await until(async () => (await expiry()) !== before, `llegó la renovación ${round}`);
    }
    expect(await timed.get(flight)).toBe(owner);
    expect(events).toEqual([]);
    openFirst();
    finish("listo");
    await served;
    expect(await timed.get(flight)).toBeUndefined();
    expect(events).toEqual([]);
  });

  it("una renovación que nunca responde no cuelga a quien ya tiene su resultado, y no deja el reclamo puesto (punto 10)", async () => {
    // Before, whoever computed waited for its renewals in progress before releasing: one that does
    // not respond left `serve` never returning, with the result already computed. The deadline
    // below is the test's, not the code's: if `serve` returns, it is not used.
    const key = keyOf("renovación-que-nunca-responde");
    const flight = resultNames(key).flight;
    let started = 0;
    const results = build({
      leaseMs: 300,
      cache: {
        ...cache,
        renewIfOwner: () => {
          started += 1;
          return new Promise<boolean>(() => {});
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    await until(() => started > 0, "una renovación quedó sin respuesta");
    finish("listo");
    const outcome = await settlesBefore(served, 3000);
    expect(outcome).not.toBe("colgada");
    expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
    // And whoever asks afterwards finds it saved, with the claim free.
    expect(await cache.get(flight)).toBeUndefined();
    const again = await results.serve(request(key, never));
    expect([again.origin, again.value]).toEqual(["cache", "listo"]);
  });

  it("una renovación que llega después de soltar no retoma el reclamo: nadie quedaría calculando (punto 10)", async () => {
    // The renewal was left in flight when the computation finished and the claim was already
    // expired. On coming back, it looks that the request closed and does not take it back; if it
    // did, it would be left set with nobody to renew or release it.
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("renovación-tardía");
    const flight = resultNames(key).flight;
    let started = 0;
    let settled = 0;
    let claims = 0;
    let openRenewals: () => void = () => {};
    const renewalsHeld = new Promise<void>((resolve) => {
      openRenewals = resolve;
    });
    const results = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k === flight) claims += 1;
          return timed.setIfAbsent(k, value, options);
        },
        async renewIfOwner(k, owner, options) {
          started += 1;
          await renewalsHeld;
          try {
            return await timed.renewIfOwner(k, owner, options);
          } finally {
            settled += 1;
          }
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    await until(() => started > 0, "empezó a renovar");
    clock.advance(1000);
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
    expect(claims).toBe(1);

    openRenewals();
    await until(() => settled === started, "terminó la renovación");
    // Without taking back: no new claim after the close, and the cache without a claim.
    expect(claims).toBe(1);
    expect(await timed.get(flight)).toBeUndefined();
  });

  it("si la retoma ya iba en camino cuando la petición cerró y gana, la suelta ella misma, solo si es suya (punto 10)", async () => {
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("retoma-en-camino");
    const flight = resultNames(key).flight;
    const released: boolean[] = [];
    let claims = 0;
    let openClaim: () => void = () => {};
    const claimHeld = new Promise<void>((resolve) => {
      openClaim = resolve;
    });
    let landed = 0;
    const results = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k !== flight) return timed.setIfAbsent(k, value, options);
          claims += 1;
          // The first is the request's claim; the others are take-backs by the heartbeat.
          if (claims === 1) return timed.setIfAbsent(k, value, options);
          await claimHeld;
          const won = await timed.setIfAbsent(k, value, options);
          landed += 1;
          return won;
        },
        async releaseIfOwner(k, owner) {
          const done = await timed.releaseIfOwner(k, owner);
          released.push(done);
          return done;
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve({
      ...request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
      // A's things are not saved: what is seen in the cache depends only on the claim.
      keep: async () => false,
    });
    await until(() => claims >= 1, "la petición tomó el reclamo");
    // The claim expires; the next beat tries to take it back and its `setIfAbsent` is left in
    // flight.
    clock.advance(1000);
    await beat();
    await until(() => claims === 2, "la retoma quedó en vuelo");
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
    // The request already closed and released (there was nothing to release: it expired).
    expect(released).toEqual([false]);
    expect(await timed.get(flight)).toBeUndefined();

    // The take-back arrives and wins the empty claim: it is left in the name of the request that
    // already closed. It releases it itself, with its owner.
    openClaim();
    await until(() => landed >= 1, "la retoma llegó");
    await until(() => released.length >= 2, "la retoma soltó lo que tomó");
    expect(released).toEqual([false, true]);
    expect(await timed.get(flight)).toBeUndefined();
  });

  it("si la retoma llegó a la caché y después falla, ya cerrada la petición, también suelta lo que tomó (punto 10)", async () => {
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("retoma-que-falla-al-volver");
    const flight = resultNames(key).flight;
    const events: string[] = [];
    const released: boolean[] = [];
    let claims = 0;
    let landed = 0;
    let openClaim: () => void = () => {};
    const claimHeld = new Promise<void>((resolve) => {
      openClaim = resolve;
    });
    const results = build({
      leaseMs: 300,
      onError: (event) => events.push(event),
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k !== flight) return timed.setIfAbsent(k, value, options);
          claims += 1;
          if (claims === 1) return timed.setIfAbsent(k, value, options);
          await claimHeld;
          await timed.setIfAbsent(k, value, options);
          landed += 1;
          throw new Error("la caché cortó la respuesta");
        },
        async releaseIfOwner(k, owner) {
          const done = await timed.releaseIfOwner(k, owner);
          released.push(done);
          return done;
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve({
      ...request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
      keep: async () => false,
    });
    await until(() => claims >= 1, "la petición tomó el reclamo");
    clock.advance(1000);
    await beat();
    await until(() => claims === 2, "la retoma quedó en vuelo");
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
    expect(released).toEqual([false]);

    // The take-back reaches the cache and wins, and its response returns as an error. It releases
    // it just the same.
    openClaim();
    await until(() => landed >= 1, "la retoma llegó a la caché");
    await until(() => released.length >= 2, "soltó lo que tomó");
    expect(released).toEqual([false, true]);
    expect(await timed.get(flight)).toBeUndefined();
    // It is not noted as a renewal failure: the request had already ended.
    expect(events).not.toContain("result_cache.renew_failed");
  });

  it("two take-backs in flight when the request closes: the late one releases nothing, not even the claim of another (point 10)", async () => {
    // What a slow machine does by itself: two beats find the claim expired and both try to take it
    // back. Each one releases on its own, because neither knows about the other, so there is one
    // release more than claims taken. That one must not touch whoever holds the claim by then.
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("two-take-backs");
    const flight = resultNames(key).flight;
    const released: boolean[] = [];
    const landed: boolean[] = [];
    const failAnswer: Array<() => void> = [];
    let claims = 0;
    let openClaims: () => void = () => {};
    const claimsHeld = new Promise<void>((resolve) => {
      openClaims = resolve;
    });
    const results = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k !== flight) return timed.setIfAbsent(k, value, options);
          claims += 1;
          if (claims === 1) return timed.setIfAbsent(k, value, options);
          await claimsHeld;
          landed.push(await timed.setIfAbsent(k, value, options));
          return new Promise<boolean>((_, reject) => {
            failAnswer.push(() => reject(new Error("the cache cut the answer")));
          });
        },
        async releaseIfOwner(k, owner) {
          const done = await timed.releaseIfOwner(k, owner);
          released.push(done);
          return done;
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve({
      ...request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
      keep: async () => false,
    });
    await until(() => claims === 1, "the request took the claim");
    clock.advance(1000);
    for (const count of [2, 3]) {
      await beat();
      await until(() => claims === count, `${count - 1} take-backs in flight`);
    }
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
    expect(released).toEqual([false]);

    // Both reach the cache: one takes the claim and the other finds it taken.
    openClaims();
    await until(() => landed.length === 2, "both take-backs reached the cache");
    expect([...landed].sort()).toEqual([false, true]);

    // The first answer fails and the claim is released. Another request takes it.
    failAnswer[0]?.();
    await until(() => released.length === 2, "the first one released");
    expect(released).toEqual([false, true]);
    expect(await timed.setIfAbsent(flight, "another")).toBe(true);

    // The second answer fails too: it asks to release, and the claim of the other stays.
    failAnswer[1]?.();
    await until(() => released.length === 3, "the second one asked to release");
    expect(released).toEqual([false, true, false]);
    expect(await timed.get(flight)).toBe("another");
  });

  it("si la retoma llegó a la caché y su respuesta nunca vuelve, el reclamo vence solo y otro calcula (punto 10)", async () => {
    // What the fix assumes rare: the operation ran in the cache and nobody finds out. The claim is
    // left in the name of whoever already closed, with nobody to renew it: it expires in `leaseMs`,
    // it does not stay forever, and whoever arrives later computes.
    const beat = manualHeartbeat();
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("retoma-sin-respuesta");
    const flight = resultNames(key).flight;
    let claims = 0;
    let landed = 0;
    let openClaim: () => void = () => {};
    const claimHeld = new Promise<void>((resolve) => {
      openClaim = resolve;
    });
    const results = build({
      leaseMs: 300,
      cache: {
        ...timed,
        async setIfAbsent(k, value, options) {
          if (k !== flight) return timed.setIfAbsent(k, value, options);
          claims += 1;
          if (claims === 1) return timed.setIfAbsent(k, value, options);
          await claimHeld;
          await timed.setIfAbsent(k, value, options);
          landed += 1;
          return new Promise<boolean>(() => {});
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve({
      ...request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
      keep: async () => false,
    });
    await until(() => claims >= 1, "la petición tomó el reclamo");
    clock.advance(1000);
    await beat();
    await until(() => claims === 2, "la retoma quedó en vuelo");
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
    // The request already returned. Now the take-back reaches the cache, and its response does not
    // return.
    openClaim();
    await until(() => landed >= 1, "la retoma llegó a la caché");
    // The claim was left set, in the name of nobody who is going to renew it...
    expect(typeof (await timed.get(flight))).toBe("string");
    // ...and it expires by itself.
    clock.advance(300);
    expect(await timed.get(flight)).toBeUndefined();
    const other = build({ cache: timed, leaseMs: 300 });
    const counter = { calls: 0 };
    const next = await other.serve(
      request(key, async () => {
        counter.calls += 1;
        return "de otro";
      }),
    );
    expect([next.origin, next.value, counter.calls]).toEqual(["computed", "de otro", 1]);
  });

  it("un fallo al renovar no es perder el reclamo: se anota y el latido siguiente renueva", async () => {
    const clock = createManualClock();
    const timed = createPostgresCache(test.db, { now: clock.now });
    const key = keyOf("renovación-que-falla");
    const flight = resultNames(key).flight;
    const expiry = async () => {
      const rows = await test.db.execute<{ expires_at: string }>(
        sql`select expires_at::text as expires_at from cache_entry where key = ${flight}`,
      );
      return rows.rows[0]?.expires_at;
    };
    const events: string[] = [];
    let failures = 0;
    const results = build({
      leaseMs: 300,
      onError: noteWithoutStalls(events),
      cache: {
        ...timed,
        async renewIfOwner(k, owner, options) {
          if (failures < 2) {
            failures += 1;
            throw new Error("la caché no respondió");
          }
          return timed.renewIfOwner(k, owner, options);
        },
      },
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    await until(() => failures === 2, "fallaron dos renovaciones");
    const owner = await timed.get(flight);
    const before = await expiry();
    clock.advance(200);
    await until(async () => (await expiry()) !== before, "la renovación siguiente llegó");
    expect(await timed.get(flight)).toBe(owner);
    expect(events).toEqual(["result_cache.renew_failed", "result_cache.renew_failed"]);
    finish("listo");
    await served;
    expect(await timed.get(flight)).toBeUndefined();
  });

  it("cada reclamo tiene su propio dueño: dos del mismo proceso no comparten", async () => {
    const key = keyOf("dueños-distintos");
    const owners: unknown[] = [];
    const spying: Cache = {
      ...cache,
      async setIfAbsent(k, value, options) {
        if (k === resultNames(key).flight) owners.push(value);
        return cache.setIfAbsent(k, value, options);
      },
    };
    const results = build({ cache: spying });
    await results.serve(request(key, async () => "uno"));
    await results.evict(key);
    await results.serve(request(key, async () => "dos"));
    expect(owners).toHaveLength(2);
    const [first, second] = owners;
    expect(typeof first).toBe("string");
    expect(typeof second).toBe("string");
    expect(first).not.toBe(second);
    expect(String(first)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("quien espera tiene su plazo: pasado, falla con su error y no toca al que calcula", async () => {
    const results = build();
    const key = keyOf("plazo");
    const counter = { calls: 0 };
    const leader = results.serve(request(key, slow(counter, "tarde", 600)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(results.serve(request(key, never, { waitMs: 120 }))).rejects.toThrow("tiempo");
    expect((await leader).value).toBe("tarde");
    expect(counter.calls).toBe(1);
  });

  it("el plazo de quien espera lo cuenta `waitClock`: se rinde cuando ese reloj llega, no la máquina", async () => {
    // Waiting turns (lost claims) are counted, not milliseconds: with the clock before the deadline
    // it keeps waiting however many turns it takes, and with the clock at the deadline it gives up
    // in the following turns, even if really almost nothing has passed (ADR 0168).
    let waited = 0;
    let lost = 0;
    const key = keyOf("plazo-con-su-reloj");
    const flight = resultNames(key).flight;
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let computing = false;
    const leader = build().serve(
      request(key, async () => {
        computing = true;
        await gate;
        return "listo";
      }),
    );
    // Not in a `finally`: it does not run for a test cut by deadline.
    onTestFinished(async () => {
      finish();
      await leader;
    });
    await until(() => computing, "que el primero empiece a calcular");
    const waiter = build({
      cache: {
        ...cache,
        async setIfAbsent(name, value, options) {
          const claimed = await cache.setIfAbsent(name, value, options);
          if (name === flight && !claimed) lost += 1;
          return claimed;
        },
      },
      pollMs: { min: 1, max: 5 },
      waitClock: () => waited,
    }).serve(request(key, never, { waitMs: 60_000 }));
    let outcome = "esperando";
    waiter.then(
      () => {
        outcome = "recibió";
      },
      (error: unknown) => {
        outcome = error instanceof Error ? error.message : "otro error";
      },
    );
    // From the first lost claim it already noted when it started waiting: only then is the clock
    // moved.
    await until(() => lost >= 1, "que empiece a esperar");
    waited = 59_999;
    let from = lost;
    await until(() => lost >= from + 3, "tres vueltas de espera");
    expect(outcome).toBe("esperando");
    waited = 60_000;
    from = lost;
    await until(() => outcome !== "esperando" || lost >= from + 3, "que se rinda");
    expect(outcome).toBe("tiempo");
    finish();
    expect((await leader).value).toBe("listo");
  });

  it("quien espera y se va (señal) deja de esperar", async () => {
    const results = build();
    const key = keyOf("señal");
    const counter = { calls: 0 };
    const leader = results.serve(request(key, slow(counter, "x", 500)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const controller = new AbortController();
    const waiting = results.serve(request(key, never, { signal: controller.signal }));
    setTimeout(() => controller.abort(), 80);
    await expect(waiting).rejects.toThrow("cancelada");
    await leader;
    expect(counter.calls).toBe(1);
  });
});

describe("guardar solo si lo calculado sigue siendo de la llave (keep)", () => {
  it("si keep dice que no, quien calcula recibe lo suyo y no queda nada guardado", async () => {
    const results = build();
    const key = keyOf("keep-no");
    let asked = 0;
    const served = await results.serve({
      ...request(key, async () => "valor"),
      keep: async () => {
        asked += 1;
        return false;
      },
    });
    expect([served.origin, served.value]).toEqual(["computed", "valor"]);
    expect(asked).toBe(1);
    expect(await results.read(key)).toBeUndefined();
    // And the claim was released: the next one computes without waiting.
    expect(await cache.get(resultNames(key).flight)).toBeUndefined();
  });

  it("si keep falla, no se guarda, se anota y la consulta no se cae", async () => {
    const errors: string[] = [];
    const results = build({ onError: (event) => errors.push(event) });
    const key = keyOf("keep-falla");
    const served = await results.serve({
      ...request(key, async () => "valor"),
      keep: async () => {
        throw new Error("la base no responde");
      },
    });
    expect(served.value).toBe("valor");
    expect(errors).toContain("result_cache.keep_failed");
    expect(await results.read(key)).toBeUndefined();
  });

  it("si keep dice que sí, se guarda como siempre", async () => {
    const results = build();
    const key = keyOf("keep-si");
    await results.serve({ ...request(key, async () => "valor"), keep: async () => true });
    expect((await results.read(key))?.value).toBe("valor");
  });
});

describe("el almacenamiento no tumba la consulta", () => {
  const broken = (over: Partial<Cache>): Cache => ({ ...cache, ...over });
  const failing = async (): Promise<never> => {
    throw new Error("la caché no responde");
  };

  it("si leer falla, calcula", async () => {
    const errors: string[] = [];
    const results = build({
      cache: broken({ get: failing }),
      onError: (event) => errors.push(event),
    });
    const served = await results.serve(request(keyOf("lee"), async () => "valor"));
    expect([served.origin, served.value]).toEqual(["computed", "valor"]);
    expect(errors).toContain("result_cache.read_failed");
  });

  it("si reclamar falla, calcula sin coordinar", async () => {
    const errors: string[] = [];
    const results = build({
      cache: broken({ setIfAbsent: failing }),
      onError: (event) => errors.push(event),
    });
    const served = await results.serve(request(keyOf("reclama"), async () => "valor"));
    expect(served.value).toBe("valor");
    expect(errors).toContain("result_cache.claim_failed");
  });

  it("si guardar falla, entrega igual", async () => {
    const errors: string[] = [];
    const results = build({
      cache: broken({ set: failing }),
      onError: (event) => errors.push(event),
    });
    const served = await results.serve(request(keyOf("escribe"), async () => "valor"));
    expect(served.value).toBe("valor");
    expect(errors).toContain("result_cache.write_failed");
  });

  it("si el almacén de archivos falla al guardar, entrega igual y no deja entrada", async () => {
    const errors: string[] = [];
    const brokenFiles: FileStore = { ...files, put: failing };
    const results = build({
      files: brokenFiles,
      inlineMaxBytes: 64,
      onError: (event) => errors.push(event),
    });
    const key = keyOf("archivo");
    const value = { filas: Array.from({ length: 100 }, () => randomUUID()) };
    const served = await results.serve(request(key, async () => value));
    expect(served.value).toEqual(value);
    expect(errors).toContain("result_cache.write_failed");
    expect(await cache.get(resultNames(key).entry)).toBeUndefined();
  });
});

describe("el almacenamiento que no responde no cuelga la consulta", () => {
  // The operations of these tests give no error: they never respond. The per-operation deadlines
  // are short so that the test is fast; the give-up one (3 s) is the test's, and if `serve` returns
  // it is not used. The base cache is the in-memory one: its operations respond before any clock,
  // so the only thing that can expire a deadline is the operation the test leaves without a
  // response, however loaded the machine is. The Postgres ones go apart, at the end, with deadlines
  // of seconds.
  const OPERATION_MS = 150;
  const FILE_OPERATION_MS = 200;
  const silent = <T>(): Promise<T> => new Promise<T>(() => {});
  let base: Cache;
  beforeEach(() => {
    base = createMemoryCache();
  });
  const over = (changes: Partial<Cache>): Cache => ({ ...base, ...changes });
  const quiet = (events: string[], extra: Partial<ResultCacheOptions>): ResultCache =>
    build({
      cache: base,
      operationMs: OPERATION_MS,
      fileOperationMs: FILE_OPERATION_MS,
      onError: (event) => events.push(event),
      ...extra,
    });

  const silentOperations: ReadonlyArray<[string, Partial<Cache>, string]> = [
    ["la mirada a la caché (get)", { get: () => silent() }, "result_cache.read_failed"],
    ["el reclamo (setIfAbsent)", { setIfAbsent: () => silent() }, "result_cache.claim_failed"],
    ["guardar el resultado (set)", { set: () => silent() }, "result_cache.write_failed"],
    [
      "la suelta final (releaseIfOwner)",
      { releaseIfOwner: () => silent() },
      "result_cache.release_failed",
    ],
  ];

  it.each(silentOperations)(
    "si %s nunca responde, serve entrega igual lo calculado y lo anota",
    async (_what, changes, event) => {
      const events: string[] = [];
      const results = quiet(events, { cache: over(changes) });
      const outcome = await settlesBefore(
        results.serve(request(keyOf(`sin-respuesta-${event}`), async () => "listo")),
        3000,
      );
      expect(outcome).not.toBe("colgada");
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      expect(events).toContain(event);
    },
  );

  it("si la suelta final nunca responde, lo calculado quedó guardado igual", async () => {
    const events: string[] = [];
    const key = keyOf("suelta-sin-respuesta");
    const results = quiet(events, { cache: over({ releaseIfOwner: () => silent() }) });
    const outcome = await settlesBefore(results.serve(request(key, async () => "listo")), 3000);
    expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
    expect((await build({ cache: base }).read(key))?.value).toBe("listo");
  });

  it("si keep nunca responde, entrega lo calculado, no lo guarda y suelta el reclamo", async () => {
    const events: string[] = [];
    const key = keyOf("keep-sin-respuesta");
    const results = quiet(events, {});
    const outcome = await settlesBefore(
      results.serve({ ...request(key, async () => "listo"), keep: () => silent() }),
      3000,
    );
    expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
    expect(events).toContain("result_cache.keep_failed");
    expect(await build({ cache: base }).read(key)).toBeUndefined();
    expect(await base.get(resultNames(key).flight)).toBeUndefined();
  });

  it("si el almacén de archivos nunca responde al guardar, entrega igual y no deja entrada", async () => {
    const events: string[] = [];
    const key = keyOf("archivo-sin-respuesta");
    const value = { filas: Array.from({ length: 100 }, () => randomUUID()) };
    const results = quiet(events, { files: { ...files, put: () => silent() }, inlineMaxBytes: 64 });
    const outcome = await settlesBefore(results.serve(request(key, async () => value)), 3000);
    expect(outcome).toMatchObject({ value, origin: "computed" });
    expect(events).toContain("result_cache.write_failed");
    expect(await base.get(resultNames(key).entry)).toBeUndefined();
    expect(await base.get(resultNames(key).flight)).toBeUndefined();
  });

  it("si el almacén de archivos nunca responde al leer, es 'no hay resultado': se calcula", async () => {
    const events: string[] = [];
    const key = keyOf("archivo-sin-respuesta-al-leer");
    const value = { filas: Array.from({ length: 100 }, () => randomUUID()) };
    await build({ cache: base, inlineMaxBytes: 64 }).serve(request(key, async () => value));
    const results = quiet(events, { files: { ...files, get: () => silent() }, inlineMaxBytes: 64 });
    expect(await settlesBefore(results.read(key), 3000)).toBeUndefined();
    const counter = { calls: 0 };
    const outcome = await settlesBefore(
      results.serve(
        request(key, async () => {
          counter.calls += 1;
          return value;
        }),
      ),
      3000,
    );
    expect(outcome).toMatchObject({ value, origin: "computed" });
    expect(counter.calls).toBe(1);
    expect(events).toContain("result_cache.read_failed");
  });

  it("quien espera a otro no pasa de su plazo aunque la caché no responda al mirar", async () => {
    // Another has the claim, and the look at the cache never responds. The wait ends with the
    // deadline error of whoever asks, not hung.
    const events: string[] = [];
    const key = keyOf("espera-sin-respuesta");
    await base.setIfAbsent(resultNames(key).flight, "otro", { ttlMs: 60_000 });
    const results = quiet(events, { cache: over({ get: () => silent() }) });
    const outcome = await settlesBefore(
      results.serve(request(key, never, { waitMs: 200 })).then(
        () => "entregó",
        (error: unknown) => (error instanceof Error ? error.message : "otro error"),
      ),
      3000,
    );
    expect(outcome).toBe("tiempo");
  });

  it("read, put y evict tampoco se cuelgan: leer es 'no hay', guardar no guarda y borrar falla", async () => {
    const events: string[] = [];
    const key = keyOf("directas-sin-respuesta");
    const results = quiet(events, {
      cache: over({ get: () => silent(), set: () => silent(), delete: () => silent() }),
    });
    expect(await settlesBefore(results.read(key), 3000)).toBeUndefined();
    expect(
      await settlesBefore(
        results.put({ ...key, expiresOf: noExpiry, startedAt: new Date() }, "valor"),
        3000,
      ),
    ).toBeUndefined();
    expect(events).toEqual(["result_cache.read_failed", "result_cache.write_failed"]);
    const evicted = await settlesBefore(
      results.evict(key).then(
        () => "borró",
        (error: unknown) => (error instanceof Error ? error.message : "otro error"),
      ),
      3000,
    );
    expect(evicted).toBe("The storage did not answer in time");
    // And if what does not respond on deleting is the file store, it is noted and deleting
    // finishes.
    const withoutFiles = quiet(events, { files: { ...files, delete: () => silent() } });
    expect(await settlesBefore(withoutFiles.evict(key), 3000)).toBeUndefined();
    expect(events).toContain("result_cache.evict_failed");
  });

  // The claim that arrives late, with both adapters. In Postgres a healthy operation could pass the
  // short deadline with the machine loaded: it does not change what these tests assert, because the
  // request computes just the same and what is looked at is what happens to the claim when it
  // finally arrives.
  describe.each([
    ["en memoria", (): Cache => createMemoryCache()],
    ["en Postgres", (): Cache => cache],
  ])("el reclamo que llega tarde, %s", (_adapter, adapter) => {
    beforeEach(() => {
      base = adapter();
    });

    it("un reclamo que responde después de su plazo y gana se suelta solo: nadie lo iba a renovar", async () => {
      // The claim did not respond in time and the request computed without coordinating. Afterwards
      // the operation reaches the cache and wins: the claim is left in the name of an owner that
      // does not exist. Whoever launched it releases it, when it finally responds, and with its
      // owner.
      const events: string[] = [];
      const key = keyOf("reclamo-tardío");
      const flight = resultNames(key).flight;
      const released: boolean[] = [];
      let landed = false;
      let openClaim: () => void = () => {};
      const claimHeld = new Promise<void>((resolve) => {
        openClaim = resolve;
      });
      const results = quiet(events, {
        cache: over({
          async setIfAbsent(k, value, options) {
            if (k !== flight) return base.setIfAbsent(k, value, options);
            await claimHeld;
            const won = await base.setIfAbsent(k, value, options);
            landed = true;
            return won;
          },
          async releaseIfOwner(k, owner) {
            const done = await base.releaseIfOwner(k, owner);
            released.push(done);
            return done;
          },
        }),
      });
      const outcome = await settlesBefore(
        // What was computed is not saved: what is seen in the cache depends only on the claim.
        results.serve({ ...request(key, async () => "listo"), keep: async () => false }),
        3000,
      );
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      expect(events).toContain("result_cache.claim_failed");
      expect(released).toEqual([]);

      openClaim();
      await until(() => landed, "el reclamo llegó a la caché");
      await until(() => released.length >= 1, "el reclamo tardío se soltó");
      expect(released).toEqual([true]);
      expect(await base.get(flight)).toBeUndefined();
    });

    it("un reclamo que llegó a la caché y cuya respuesta vuelve como error también se suelta", async () => {
      const events: string[] = [];
      const key = keyOf("reclamo-que-falla-al-volver");
      const flight = resultNames(key).flight;
      const released: boolean[] = [];
      const results = quiet(events, {
        cache: over({
          async setIfAbsent(k, value, options) {
            if (k !== flight) return base.setIfAbsent(k, value, options);
            await base.setIfAbsent(k, value, options);
            throw new Error("la caché cortó la respuesta");
          },
          async releaseIfOwner(k, owner) {
            const done = await base.releaseIfOwner(k, owner);
            released.push(done);
            return done;
          },
        }),
      });
      const served = await results.serve({
        ...request(key, async () => "listo"),
        keep: async () => false,
      });
      expect([served.origin, served.value]).toEqual(["computed", "listo"]);
      expect(events).toContain("result_cache.claim_failed");
      await until(() => released.length >= 1, "soltó lo que pudo haber tomado");
      expect(released).toEqual([true]);
      expect(await base.get(flight)).toBeUndefined();
    });

    it("un reclamo tardío que perdió no suelta nada: el reclamo de otro queda intacto", async () => {
      const events: string[] = [];
      const key = keyOf("reclamo-tardío-que-pierde");
      const flight = resultNames(key).flight;
      let releases = 0;
      let landed = false;
      let openClaim: () => void = () => {};
      const claimHeld = new Promise<void>((resolve) => {
        openClaim = resolve;
      });
      const results = quiet(events, {
        cache: over({
          async setIfAbsent(k, value, options) {
            if (k !== flight) return base.setIfAbsent(k, value, options);
            await claimHeld;
            const won = await base.setIfAbsent(k, value, options);
            landed = true;
            return won;
          },
          async releaseIfOwner(k, owner) {
            releases += 1;
            return base.releaseIfOwner(k, owner);
          },
        }),
      });
      const outcome = await settlesBefore(
        results.serve({ ...request(key, async () => "listo"), keep: async () => false }),
        3000,
      );
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      // Another takes the claim before the late one arrives.
      expect(await base.setIfAbsent(flight, "otro", { ttlMs: 60_000 })).toBe(true);
      openClaim();
      await until(() => landed, "el reclamo tardío llegó y perdió");
      // A generous while for a release that must not happen.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(releases).toBe(0);
      expect(await base.get(flight)).toBe("otro");
    });
  });

  it("las renovaciones sin respuesta tienen tope: con tres en el aire no se lanza otra, y al volver una se sigue renovando", async () => {
    const events: string[] = [];
    const key = keyOf("renovaciones-con-tope");
    const answers: Array<(renewed: boolean) => void> = [];
    const results = build({
      leaseMs: 300,
      onError: (event) => events.push(event),
      cache: over({
        renewIfOwner: () =>
          new Promise<boolean>((resolve) => {
            answers.push(resolve);
          }),
      }),
    });
    let finish: (value: JsonValue) => void = () => {};
    const served = results.serve(
      request(
        key,
        () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    // The warning comes out on the first beat that launches no renewal: there are already three
    // unanswered there.
    await until(() => events.includes("result_cache.renew_stalled"), "el latido dejó de renovar");
    expect(answers).toHaveLength(3);
    // More beats pass (every 100 ms): there are still three, and the warning is not repeated.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(answers).toHaveLength(3);
    expect(events).toEqual(["result_cache.renew_stalled"]);
    // One responds: the next beat renews again. The cap counts responses, not time.
    answers[0]?.(true);
    await until(() => answers.length === 4, "volvió a renovar");
    // Again there are three unanswered: the heartbeat stops again and warns of it again.
    await until(
      () => events.filter((event) => event === "result_cache.renew_stalled").length === 2,
      "el latido se detuvo otra vez",
    );
    expect(answers).toHaveLength(4);
    finish("listo");
    expect(await settlesBefore(served, 3000)).toMatchObject({ value: "listo" });
  });

  it("con conexiones de verdad: las renovaciones que esperan la fila del reclamo no agotan el pool, y serve vuelve con lo calculado guardado", async () => {
    // A four-connection pool only for this cache. Another connection takes the claim row and does
    // not release it: each renewal stays waiting for that row, with its connection taken. Without a
    // cap one per beat would pile up until all four are taken, and saving the result would have
    // nothing to use. With a cap three stay waiting and one free. The per-operation deadline is of
    // seconds: here only the final release, which waits for the row, has to expire; saving the
    // result has all that while to finish.
    const clock = createManualClock();
    const small = createDatabase(test.url, { poolMax: 4 });
    const holder = await test.db.$client.connect();
    const probe = createPostgresCache(test.db, { now: clock.now });
    const events: string[] = [];
    try {
      const key = keyOf("pool-chico");
      const flight = resultNames(key).flight;
      const results = build({
        cache: createPostgresCache(small, { now: clock.now }),
        leaseMs: 300,
        operationMs: 2000,
        onError: (event) => events.push(event),
      });
      let finish: (value: JsonValue) => void = () => {};
      const served = results.serve(
        request(
          key,
          () =>
            new Promise<JsonValue>((resolve) => {
              finish = resolve;
            }),
        ),
      );
      await until(async () => (await probe.get(flight)) !== undefined, "tomó el reclamo");
      await holder.query("begin");
      await holder.query("select 1 from cache_entry where key = $1 for update", [flight]);
      await until(() => events.includes("result_cache.renew_stalled"), "tres esperan la fila");
      expect(small.$client.totalCount).toBeLessThanOrEqual(4);
      expect(small.$client.waitingCount).toBe(0);

      finish("listo");
      const outcome = await settlesBefore(served, 10_000);
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      // Saving got a connection; the final release stayed waiting for the row and its deadline
      // expired.
      expect(events).not.toContain("result_cache.write_failed");
      expect(events).toContain("result_cache.release_failed");
      expect((await build({ cache: probe }).read(key))?.value).toBe("listo");

      // When the row is free, what was waiting arrives and the claim ends released.
      await holder.query("rollback");
      await until(async () => (await probe.get(flight)) === undefined, "el reclamo quedó libre");
    } finally {
      await holder.query("rollback").catch(() => {});
      holder.release();
      await closeDatabase(small);
    }
  }, 30_000);
});

describe("guardar sin reclamar (put)", () => {
  it("guarda lo que se le da, y después se lee y se sirve de la caché", async () => {
    const results = build();
    const key = keyOf("put");
    await results.put({ ...key, expiresOf: noExpiry, startedAt: new Date() }, { llamada: 1 });
    expect((await results.read(key))?.value).toEqual({ llamada: 1 });
    const served = await results.serve(request(key, never));
    expect([served.origin, served.value]).toEqual(["cache", { llamada: 1 }]);
  });

  it("no toma el reclamo de la llave: quien calcula al mismo tiempo no se entera", async () => {
    const results = build();
    const key = keyOf("put-sin-reclamo");
    const names = resultNames(key);
    await results.put({ ...key, expiresOf: noExpiry, startedAt: new Date() }, "valor");
    expect(await cache.get(names.flight)).toBeUndefined();
  });

  it("lo que nació vencido no se guarda", async () => {
    const results = build();
    const key = keyOf("put-vencido");
    await results.put({ ...key, expiresOf: (at) => at, startedAt: new Date() }, "valor");
    expect(await results.read(key)).toBeUndefined();
  });

  it("lo grande va al almacén de archivos, como cuando se calcula aquí", async () => {
    const results = build({ inlineMaxBytes: 64 });
    const key = keyOf("put-grande");
    const value = { filas: Array.from({ length: 100 }, () => randomUUID()) };
    await results.put({ ...key, expiresOf: noExpiry, startedAt: new Date() }, value);
    expect(await files.list(`qres/${key.workspaceId}/`)).toHaveLength(1);
    expect((await results.read(key))?.value).toEqual(value);
  });

  it("un fallo del almacenamiento no lanza: se anota y no queda nada guardado", async () => {
    const errors: string[] = [];
    const failing = async (): Promise<never> => {
      throw new Error("la caché no responde");
    };
    const results = build({
      cache: { ...cache, set: failing },
      onError: (event) => errors.push(event),
    });
    const key = keyOf("put-falla");
    await expect(
      results.put({ ...key, expiresOf: noExpiry, startedAt: new Date() }, "valor"),
    ).resolves.toBeUndefined();
    expect(errors).toContain("result_cache.write_failed");
    expect(await cache.get(resultNames(key).entry)).toBeUndefined();
  });

  it("la vigencia de lo guardado sigue a la política y al tope de vida", async () => {
    const clock = createManualClock(new Date("2031-01-01T00:00:00.000Z"));
    const results = build({ now: clock.now, maxAgeMs: 3600_000 });
    const key = keyOf("put-vigencia");
    const inTen = (at: Date) => new Date(at.getTime() + 600_000);
    await results.put({ ...key, expiresOf: inTen, startedAt: clock.now() }, "valor");
    clock.advance(599_000);
    expect((await results.serve(request(key, never, { expiresOf: inTen }))).origin).toBe("cache");
    clock.advance(2000);
    const later = await results.serve(request(key, async () => "otro", { expiresOf: inTen }));
    expect([later.origin, later.value]).toEqual(["computed", "otro"]);
  });

  it("lo guardado vale desde que empezó el cálculo, no desde que terminó", async () => {
    // A long query reads at the start: what it delivers has the age of that moment.
    const clock = createManualClock(new Date("2031-01-01T00:00:00.000Z"));
    const results = build({ now: clock.now, maxAgeMs: 3600_000 });
    const key = keyOf("put-desde-que-empezo");
    const inTen = (at: Date) => new Date(at.getTime() + 600_000);
    const startedAt = clock.now();
    clock.advance(540_000);
    await results.put({ ...key, expiresOf: inTen, startedAt }, "valor");
    expect((await results.read(key))?.storedAt).toEqual(startedAt);
    clock.advance(59_000);
    expect((await results.serve(request(key, never, { expiresOf: inTen }))).origin).toBe("cache");
    clock.advance(2000);
    const later = await results.serve(request(key, async () => "otro", { expiresOf: inTen }));
    expect([later.origin, later.value]).toEqual(["computed", "otro"]);
  });

  it("lo que empezó antes de su vencimiento y terminó después no se guarda", async () => {
    // Like "up to one time of day": what started at 05:55 is valid until 06:00, even if it finishes
    // at 06:05. Dated on finishing, it would be valid until the following time.
    const clock = createManualClock(new Date("2031-01-01T05:55:00.000Z"));
    const results = build({ now: clock.now });
    const key = keyOf("put-cruza-la-hora");
    const nextHour = (at: Date) => new Date((Math.floor(at.getTime() / 3600_000) + 1) * 3600_000);
    const startedAt = clock.now();
    clock.advance(600_000);
    await results.put({ ...key, expiresOf: nextHour, startedAt }, "valor");
    expect(await results.read(key)).toBeUndefined();
  });

  it("lo que empezó hace más que el tope de vida no se guarda", async () => {
    // The cache with the same clock: the row does not expire on its own between saving and reading.
    const clock = createManualClock(new Date("2031-01-01T00:00:00.000Z"));
    const memory = createMemoryCache({ now: clock.now });
    const results = build({ cache: memory, now: clock.now, maxAgeMs: 3600_000 });
    const key = keyOf("put-pasado-el-tope");
    const startedAt = clock.now();
    clock.advance(3600_000);
    await results.put({ ...key, expiresOf: noExpiry, startedAt }, "valor");
    expect(await results.read(key)).toBeUndefined();
  });
});

// The date of what was saved: the same suite against each adapter. With Redis it runs in
// `result-cache-redis.test.ts`, which needs the service.
describeResultCacheDating("en memoria", async () => {
  const clock = createManualClock();
  return { cache: createMemoryCache({ now: clock.now }), clock };
});
describeResultCacheDating("en Postgres", async () => {
  const clock = createManualClock();
  return { cache: createPostgresCache(test.db, { now: clock.now }), clock };
});

// The expired (task 31): the same suite against each adapter. With Redis it runs in
// `result-cache-redis.test.ts`.
describeResultCacheStale("en memoria", async () => {
  const clock = createManualClock();
  return { cache: createMemoryCache({ now: clock.now }), clock };
});
describeResultCacheStale("en Postgres", async () => {
  const clock = createManualClock();
  return { cache: createPostgresCache(test.db, { now: clock.now }), clock };
});

describe("limpieza de archivos", () => {
  it("en una instalación que nunca guardó un resultado grande no hace nada ni falla", async () => {
    // A newly created store, without even the results folder.
    const fresh = createDiskFileStore(join(dir, "nunca-usado"));
    expect(await pruneResultFiles(cache, fresh)).toBe(0);
    // And the whole cleanup task, with the cache and that store, does not fail either.
    const { housekeeping } = await import("../jobs/builtin");
    const removed = await housekeeping(test.db, cache, new Date(), fresh);
    expect(removed.resultFiles).toBe(0);
  });

  it("borra los archivos sin entrada y deja los que la tienen", async () => {
    const results = build({ inlineMaxBytes: 128 });
    const live = keyOf("viva");
    const dead = keyOf("muerta");
    const big = (tag: string) => async () => ({
      tag,
      filas: Array.from({ length: 200 }, () => randomUUID()),
    });
    await results.serve(request(live, big("viva")));
    await results.serve(request(dead, big("muerta")));
    // The entry of one expired (or was invalidated): its file was left orphaned.
    await cache.delete(resultNames(dead).entry);
    // A file unrelated to the results is not touched.
    await files.put("otras/cosas.txt", new Uint8Array([1]));

    expect(await pruneResultFiles(cache, files)).toBe(1);
    expect((await files.list("qres/")).map((f) => f.key)).toEqual([resultNames(live).file]);
    expect(await files.get("otras/cosas.txt")).toBeDefined();
    expect(await pruneResultFiles(cache, files)).toBe(0);
  });
});
