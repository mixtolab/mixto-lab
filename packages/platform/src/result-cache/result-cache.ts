/**
 * Cache of query results (F1 task 10, ADR 0041). It stores an already computed result, compressed,
 * in the installation's cache adapter (that of ADR 0012) and, if it is large, in the file storage
 * with only the reference in the cache. And it puts a single instance to compute a result that
 * several ask for at once: the others wait for what that one leaves.
 *
 * It does not know what a result is: it stores a JSON value under a key that the caller builds. The
 * key (with the fingerprint of the query and the access decision of whoever asks) belongs to
 * `apps/web`, which is the one that knows the data access contract (ADR 0032). Here only what
 * concerns storage is guaranteed:
 *
 * - **What is delivered is stored.** The value that goes in is the one that comes out; nothing is
 *   recalculated or filtered afterwards. The caller puts inside everything they want to serve.
 * - **What is stored is dated on starting to compute, never on finishing** (ADR 0041), the same
 *   through `serve` as through `put`. If on returning its policy or the life cap has already
 *   passed, it is delivered to whoever asked but not stored: the cache never serves anything older
 *   than its policy.
 * - **The expired is delivered only if the caller asks** (`staleMs`, task 31, ADR 0111): a result
 *   that expired less than `staleMs` ago (and that did not pass the life cap) is returned marked
 *   `stale`, without computing or claiming anything, and the caller decides how to refresh it
 *   (`refresh`). Without `staleMs`, nothing expired is ever delivered.
 * - **The current and the expired live in different keys, and each one expires in the adapter**
 *   (ADR 0111, "Changes from the review"). The usual entry lives what its policy has left, not an
 *   instant more: whoever did not ask for the expired finds nothing past its policy, whatever time
 *   the clock of their process shows, because the cache service counts that term (ADR 0075 and
 *   0097). Whoever stores with `keepStaleMs` (or `staleMs`, in `serve`) also leaves a separate
 *   copy, which lives `keepStaleMs` more; only whoever asked for the expired reads it, so the
 *   service also counts that cap. What is born expired is not stored in either of the two.
 * - **Nothing in storage fails a query.** If reading, writing or claiming fails (the cache
 *   database, the file store, a damaged file), it is noted and it carries on as if there were no
 *   cache. A stored result that cannot be read whole is a cache failure, not a piece of data: it is
 *   computed again.
 * - **One query, even if they are twenty.** Whoever does not find the result claims the key with
 *   `setIfAbsent` (atomic in the database, between instances). The winner computes; the others wait
 *   looking at the cache every few milliseconds, without taking a connection or opening a
 *   transaction. The winner looks at the cache again before computing (another may have finished
 *   just before). The claim expires on its own, and whoever computes renews it while alive: if
 *   their process dies, another takes it within seconds. The claim has an owner (a unique value per
 *   attempt, which is not repeated between processes or between claims) and is renewed and released
 *   only if it still belongs to that owner: if the claim expired and another took it, whoever comes
 *   back late neither renews nor deletes it; if it expired and no one took it, they claim it again
 *   with their same owner (ADR 0075). If whoever computes fails, nothing is stored: the others
 *   claim again, one of them computes and whoever does not get it goes on waiting, within their own
 *   deadline.
 * - **Those waiting receive the computation they were waiting for** (ADR 0130). Whoever computes
 *   leaves, before releasing the claim, a delivery under the claim's owner (`qdeliver/…/<owner>`),
 *   with the same thing it returns, also if it was born expired and was not stored. Whoever waits
 *   reads the owner of the live claim and takes that owner's delivery: never that of another
 *   computation. The delivery is not a cache entry: no one who has not seen the live claim finds
 *   it, and a request that arrives after the computation ended computes again. If it is lost
 *   (expires, gets evicted, its file does not match), the one waiting computes: one extra query.
 * - **Each wait has its deadline and its signal.** Waiting for another counts as waiting for the
 *   source: it does not last longer than the query time, and it is cut if whoever asked left.
 * - **No storage operation is awaited without a deadline** (ADR 0083, review). Each call to the
 *   cache and to `keep` is awaited `operationMs` at most, and each call to the file store,
 *   `fileOperationMs`. If it did not answer, it counts as failed, the same as an error: it is noted
 *   and it carries on as if there were no cache. The deadline is carried by a clock of this
 *   process, so it does not depend on anything answering. What stopped being awaited may arrive all
 *   the same, later; what happens then is in each call.
 */
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip as gunzipCallback, gzip as gzipCallback } from "node:zlib";
import { AppError } from "@mixto/core";
import { withDeadline } from "../cache/deadline";
import type { Cache, Clock, JsonValue } from "../cache/types";
import type { FileStore } from "../files/types";

const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);

/**
 * The format of what is stored. If it changes, the old is read as "there is none" and computed
 * again.
 */
const ENTRY_VERSION = 1;
/** Folder of large results in the file store, and prefix of their entries. */
export const RESULT_FOLDER = "qres";
const FLIGHT_FOLDER = "qflight";
/** Prefix of the copy that is delivered expired (ADR 0111): the same envelope, in another key. */
const STALE_FOLDER = "qstale";
/** Folder of the deliveries to those waiting for a computation (ADR 0130), one per claim owner. */
export const DELIVERY_FOLDER = "qdeliver";
/**
 * How long a delivery lives, by default. A wait looks every `pollMs.max` (250 ms): 30 seconds are
 * more than a hundred rounds of margin. If the one waiting arrives later, it computes (ADR 0130).
 */
const DEFAULT_DELIVERY_MS = 30_000;
/**
 * How many renewals of one same request can be unanswered at once. Three heartbeats are a whole
 * claim term: if in all that time none answered, launching more does not save it, and each one
 * takes up a cache connection while it does not answer.
 */
const MAX_PENDING_RENEWALS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;

export interface ResultCacheOptions {
  cache: Cache;
  files: FileStore;
  /** From how many bytes, already compressed, a result goes to the file store. */
  inlineMaxBytes: number;
  /** The most a stored result lives, also if its policy does not expire. */
  maxAgeMs: number;
  /**
   * The app's clock: from it come `storedAt` (when what is stored started being computed) and how
   * current it is.
   */
  now?: Clock;
  /** How long the claim lasts without being renewed. By default 15 seconds. */
  leaseMs?: number;
  /** How often whoever waits looks, from less to more. By default from 40 to 250 milliseconds. */
  pollMs?: { min: number; max: number };
  /**
   * The clock with which `waitMs` is counted, in milliseconds of a clock that does not go back. By
   * default `performance.now`, the same with which the engine counts the query time (ADR 0153). It
   * serves for a test to say itself how much passed, instead of measuring the machine (ADR 0168).
   */
  waitClock?: () => number;
  /**
   * The most waited for a cache operation and for `keep`. Past that deadline the operation counts
   * as failed. By default 5 seconds: they are operations on a single entry, and what is waited
   * before computing comes out of the query time.
   */
  operationMs?: number;
  /**
   * The most waited for a file store operation, which moves large results. By default 30 seconds,
   * the deadline each call to the store already has in S3.
   */
  fileOperationMs?: number;
  /**
   * How long what whoever computed delivers to those waiting lives in the adapter (ADR 0130). If
   * the one waiting does not pick it up within this term, it computes. By default 30 seconds.
   */
  deliveryMs?: number;
  /** How storage failures are noted. Without this they are ignored. */
  onError?: (event: string, error: unknown) => void;
}

/** What is stored in the cache: the compressed value, or where it is. */
interface Envelope {
  v: number;
  storedAt: string;
  /** Size of the uncompressed JSON. */
  size: number;
  body: { inline: string } | { file: string; bytes: number; sha256: string };
  [key: string]: JsonValue;
}

/** A result read from the cache. */
export interface StoredResult<T> {
  value: T;
  storedAt: Date;
}

export interface ServedResult<T> extends StoredResult<T> {
  /**
   * `cache`: what was stored, or what another request that was computing it left. `computed`: this
   * one computed it; then `storedAt` is when it started computing, even if it is no longer good and
   * was not stored. `stale`: what was stored, already expired, within what the caller accepted
   * (`staleMs`); `expiresAt` is in the past and no one is refreshing it through this call.
   */
  origin: "cache" | "computed" | "stale";
  /**
   * Until when it is good. `null` if it does not expire (the manual policy, within the life cap).
   * In a `computed` result it may be an already past instant: it was delivered, but not stored.
   */
  expiresAt: Date | null;
}

export interface ResultKey {
  /** It goes in the name of entries and files: a lowercase identifier. */
  workspaceId: string;
  /** SHA-256 in hexadecimal of everything that makes a query different. */
  digest: string;
}

export interface ServeRequest<T extends JsonValue> extends ResultKey {
  /** Until when a result stored at `storedAt` is good. `null` if it does not expire. */
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * How long after expiry a stored result is accepted (ADR 0111). Without this, or at zero, the
   * expired is never delivered. With this, `serve` returns the expired one (`origin: "stale"`)
   * instead of computing, and what is stored lives in the adapter this amount longer than its
   * policy.
   */
  staleMs?: number | undefined;
  /**
   * How long after its expiry what is stored here lives in the adapter. Without this, the same as
   * `staleMs`. Whoever does not deliver the expired (prewarming, for example) but stores for
   * whoever does, passes it without `staleMs`: it stores for others, does not read for itself.
   */
  keepStaleMs?: number | undefined;
  /**
   * Computes the result. Only whoever wins the claim calls it. What it returns is dated from when
   * it was called, not from when it finished: the source read happens inside.
   */
  compute: () => Promise<T>;
  /**
   * It is asked after computing and before storing: if it gives `false` (or fails), what was
   * computed is delivered to whoever asked but not stored. It is for whoever knows that the key may
   * have stopped describing what was computed while it ran (what is loaded in the store changed,
   * for example).
   */
  keep?: () => Promise<boolean>;
  /** How long to wait, at most, for another to finish it. */
  waitMs: number;
  signal?: AbortSignal | undefined;
  /** The error when `signal` is triggered while waiting. */
  onAbort: () => Error;
  /** The error when `waitMs` runs out without anyone finishing. */
  onTimeout: () => Error;
}

export interface ResultCache {
  /** The stored result, if there is a whole and readable one. It never throws for a storage failure. */
  read<T extends JsonValue>(key: ResultKey): Promise<StoredResult<T> | undefined>;
  /**
   * Delivers it from the cache if it is current; if not, a single instance computes and stores it.
   */
  serve<T extends JsonValue>(request: ServeRequest<T>): Promise<ServedResult<T>>;
  /**
   * Stores a result that was already computed, without claiming the key or waiting for anyone. It
   * is for whoever cannot hold the claim while computing (the long query queue, which is cut
   * between calls). It overwrites whatever there was: the key says it is the same. It never throws
   * for a storage failure: it is noted and the result simply is not stored.
   */
  put(request: PutRequest, value: JsonValue): Promise<void>;
  /**
   * Recomputes a key without anyone waiting for it, for whoever delivered the expired one (ADR
   * 0111). It takes the same owned claim as `serve` (ADR 0075): at most one instance computes a key
   * at a time, be it a refresh or a reader that could no longer receive the expired one. If the
   * claim belongs to another it neither waits nor computes (`busy`); if there is already something
   * current it does not compute (`fresh`); if storage fails on claiming, neither (`unavailable`).
   * What it computes is stored through `store`, with the same dating rule. If `compute` fails,
   * nothing is stored and the error comes out.
   */
  refresh<T extends JsonValue>(request: RefreshRequest<T>): Promise<RefreshOutcome>;
  /** Deletes the result of a key. */
  evict(key: ResultKey): Promise<void>;
}

export interface RefreshRequest<T extends JsonValue> extends ResultKey {
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * The same as `keepStaleMs` in `ServeRequest`: what is stored lives this much longer in the
   * adapter.
   */
  keepStaleMs?: number | undefined;
  compute: () => Promise<T>;
  keep?: () => Promise<boolean>;
}

export type RefreshOutcome =
  | { kind: "computed" }
  /** There was already a current result: nothing to refresh. */
  | { kind: "fresh" }
  /** Another is computing this key right now. */
  | { kind: "busy" }
  /** It could not be claimed (the cache did not answer): nothing was computed. */
  | { kind: "unavailable" };

export interface PutRequest extends ResultKey {
  /** Until when a result stored at `storedAt` is good. `null` if it does not expire. */
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * When the computation started. What is stored is good from then, not from when it finished: a
   * long query read on starting, and dated on finishing it would look freshly made (review of the
   * integration with the queue, ADR 0041). The direct path (`serve`) dates the same way.
   */
  startedAt: Date;
  /**
   * The same as `keepStaleMs` in `ServeRequest`: what is stored lives this much longer in the
   * adapter.
   */
  keepStaleMs?: number | undefined;
}

/**
 * The names the cache uses for a key: the entry, the file, the claim and the copy that is delivered
 * expired.
 */
export function resultNames(key: ResultKey): {
  entry: string;
  file: string;
  flight: string;
  stale: string;
} {
  // File names only admit lowercase, digits and hyphens: it is checked here.
  if (!UUID.test(key.workspaceId) || !DIGEST.test(key.digest)) {
    throw new AppError("internal", "The result cache key is not valid", {
      details: { reason: "invalid_result_key" },
    });
  }
  const base = `${RESULT_FOLDER}/${key.workspaceId}/${key.digest}`;
  return {
    entry: base,
    file: `${base}.json.gz`,
    flight: `${FLIGHT_FOLDER}/${key.workspaceId}/${key.digest}`,
    stale: `${STALE_FOLDER}/${key.workspaceId}/${key.digest}`,
  };
}

/**
 * The names of the delivery of a computation: the entry in the cache and, if the result is large,
 * its own file. They go under the owner of the claim that held that computation, so each
 * computation has its own and the file is never that of a `qres/` entry (ADR 0130).
 */
export function deliveryNames(key: ResultKey, owner: string): { entry: string; file: string } {
  resultNames(key);
  if (!UUID.test(owner)) {
    throw new AppError("internal", "The result cache claim owner is not valid", {
      details: { reason: "invalid_result_owner" },
    });
  }
  const entry = `${DELIVERY_FOLDER}/${key.workspaceId}/${key.digest}/${owner}`;
  return { entry, file: `${entry}.json.gz` };
}

function isEnvelope(value: unknown): value is Envelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  if (e.v !== ENTRY_VERSION || typeof e.storedAt !== "string" || typeof e.size !== "number") {
    return false;
  }
  const body = e.body as Record<string, unknown> | null | undefined;
  if (body === null || typeof body !== "object") return false;
  return (
    typeof body.inline === "string" ||
    (typeof body.file === "string" &&
      typeof body.bytes === "number" &&
      typeof body.sha256 === "string")
  );
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** What is needed to compute and store a key: `serve` and `refresh` share it. */
type Computing<T extends JsonValue> = Pick<
  ServeRequest<T>,
  "workspaceId" | "digest" | "expiresOf" | "keepStaleMs" | "compute" | "keep"
>;

export function createResultCache(options: ResultCacheOptions): ResultCache {
  const { cache, files } = options;
  const now = options.now ?? (() => new Date());
  const leaseMs = options.leaseMs ?? 15_000;
  const poll = options.pollMs ?? { min: 40, max: 250 };
  const waitClock = options.waitClock ?? (() => performance.now());
  const operationMs = options.operationMs ?? 5_000;
  const fileOperationMs = options.fileOperationMs ?? 30_000;
  const deliveryMs = options.deliveryMs ?? DEFAULT_DELIVERY_MS;
  const note = (event: string, error: unknown) => {
    try {
      options.onError?.(event, error);
    } catch {
      // Noting a failure cannot be another failure.
    }
  };

  /**
   * Awaits a storage operation, but no longer than its deadline (`operationMs`, or
   * `fileOperationMs` for files): if it did not answer, it gives it up as failed. The deadline is a
   * clock of this process and does not depend on the operation or anyone else answering. The
   * operation is not cancelled (the contract has no way): it may arrive later, and the caller says
   * what happens in that case.
   */
  const bounded = <T>(work: Promise<T>, limitMs: number = operationMs): Promise<T> =>
    withDeadline(work, limitMs);

  /**
   * Releases a claim left in the name of an owner that no one is going to renew or release any
   * more. It runs in the background, without anyone waiting for it, and with the owner: it never
   * touches someone else's claim.
   */
  const releaseOrphan = async (flight: string, owner: string): Promise<void> => {
    try {
      await cache.releaseIfOwner(flight, owner);
    } catch (error) {
      note("result_cache.release_failed", error);
    }
  };

  /**
   * Opens an envelope: decompresses it, bringing its file (`file`, the only one this key may
   * follow) if it is large. It throws if the store fails.
   */
  async function unpack<T extends JsonValue>(
    file: string,
    raw: Envelope,
  ): Promise<StoredResult<T> | undefined> {
    const storedAt = new Date(raw.storedAt);
    if (Number.isNaN(storedAt.getTime())) return undefined;
    let packed: Uint8Array;
    if ("inline" in raw.body) {
      packed = Buffer.from(raw.body.inline, "base64");
    } else {
      // Each key reads only its own file: an entry that points to another (of another query or of
      // another workspace) is not followed, even if it brings its size and fingerprint.
      if (raw.body.file !== file) {
        note("result_cache.file_mismatch", new Error("The stored result points to another file"));
        return undefined;
      }
      const bytes = await bounded(files.get(file), fileOperationMs);
      // Without a file (it was cleaned, or it is not finished being written yet) there is no
      // result.
      if (bytes === undefined) return undefined;
      if (bytes.length !== raw.body.bytes || sha256(bytes) !== raw.body.sha256) {
        note("result_cache.file_mismatch", new Error("The stored result file does not match"));
        return undefined;
      }
      packed = bytes;
    }
    const json = await gunzip(packed);
    if (json.length !== raw.size) return undefined;
    return { value: JSON.parse(json.toString("utf8")) as T, storedAt };
  }

  /** The usual entry: it lives in the adapter only while its policy takes it as current. */
  async function read<T extends JsonValue>(key: ResultKey): Promise<StoredResult<T> | undefined> {
    const names = resultNames(key);
    try {
      const raw = await bounded(cache.get(names.entry));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.read_failed", error);
      return undefined;
    }
  }

  /**
   * The copy for whoever asked for the expired one: it lives in the adapter up to the cap it was
   * stored with.
   */
  async function readStale<T extends JsonValue>(
    key: ResultKey,
  ): Promise<StoredResult<T> | undefined> {
    const names = resultNames(key);
    try {
      const raw = await bounded(cache.get(names.stale));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.read_failed", error);
      return undefined;
    }
  }

  /**
   * An already serialized and compressed value, to store and deliver it without compressing it
   * twice.
   */
  interface Packed {
    json: Buffer;
    packed: Buffer;
  }
  async function pack(value: JsonValue): Promise<Packed> {
    const json = Buffer.from(JSON.stringify(value), "utf8");
    return { json, packed: await gzip(json) };
  }
  /** Compresses only once the value that a call stores and delivers. */
  const packOnce = () => {
    let last: { value: JsonValue; done: Promise<Packed> } | undefined;
    return (value: JsonValue): Promise<Packed> => {
      if (last === undefined || last.value !== value) last = { value, done: pack(value) };
      return last.done;
    };
  };

  /**
   * The envelope of a value: inline if it is small; if it is large, its file (`file`) goes first
   * and then the entry, so an entry always points to something that exists. If the file did not
   * answer in time and arrives later, it is left without an entry: cleanup deletes it
   * (`pruneResultFiles`).
   */
  async function seal(file: string, value: Packed, storedAt: Date): Promise<Envelope> {
    let body: Envelope["body"];
    if (value.packed.length <= options.inlineMaxBytes) {
      body = { inline: value.packed.toString("base64") };
    } else {
      await bounded(files.put(file, value.packed), fileOperationMs);
      body = { file, bytes: value.packed.length, sha256: sha256(value.packed) };
    }
    return { v: ENTRY_VERSION, storedAt: storedAt.toISOString(), size: value.json.length, body };
  }

  async function write(
    key: ResultKey,
    value: Packed,
    storedAt: Date,
    ttlMs: number,
    staleTtlMs: number | undefined,
  ) {
    const names = resultNames(key);
    const envelope = await seal(names.file, value, storedAt);
    // If the entry did not answer in time and arrives later, it is stored with the `storedAt` it
    // already brought: it is the same result, later. It is not delivered beyond its policy, because
    // currency is measured on reading, from `storedAt`, not from when the entry arrived.
    await bounded(
      cache.set(names.entry, envelope, {
        ttlMs: Math.max(1, Math.min(Math.floor(ttlMs), options.maxAgeMs)),
      }),
    );
    // The copy for whoever asked for the expired one goes after the entry and always stays in step
    // with it: either it is that of this same result, or there is none. If that of an earlier
    // result stayed, when this one expired something older than the last computed would be
    // delivered.
    if (staleTtlMs === undefined) {
      await bounded(cache.delete(names.stale));
      return;
    }
    await bounded(
      cache.set(names.stale, envelope, {
        ttlMs: Math.max(1, Math.min(Math.floor(staleTtlMs), options.maxAgeMs)),
      }),
    );
  }

  /**
   * What is stored that can be delivered now: current, or, if `staleMs` allows it, expired less
   * than that ago. Nothing older than the installation's life cap is delivered, not expired either:
   * that cap is absolute.
   *
   * The current comes out of the usual entry, which in the adapter lives no longer than its policy.
   * The expired comes out only of the separate copy, which in the adapter lives no longer than its
   * policy plus the cap it was stored with: the two edges (when it expires and until when the
   * expired is delivered) are counted by the cache service, the same for all instances. This
   * process's clock measures them again, with today's policy and cap, and can only shorten them: a
   * copy that this clock does not yet take as expired is not delivered, neither as current nor as
   * expired.
   */
  async function lookup<T extends JsonValue>(
    request: { workspaceId: string; digest: string; expiresOf: (at: Date) => Date | null },
    staleMs: number,
  ): Promise<ServedResult<T> | undefined> {
    const stored = await read<T>(request);
    if (stored !== undefined) {
      const at = now().getTime();
      const expiresAt = request.expiresOf(stored.storedAt);
      if (
        at - stored.storedAt.getTime() < options.maxAgeMs &&
        (expiresAt === null || expiresAt.getTime() > at)
      ) {
        return { ...stored, origin: "cache", expiresAt };
      }
    }
    if (!(staleMs > 0)) return undefined;
    const copy = await readStale<T>(request);
    if (copy === undefined) return undefined;
    const at = now().getTime();
    if (at - copy.storedAt.getTime() >= options.maxAgeMs) return undefined;
    const expiresAt = request.expiresOf(copy.storedAt);
    if (expiresAt === null || expiresAt.getTime() > at) return undefined;
    if (at - expiresAt.getTime() >= staleMs) return undefined;
    return { ...copy, origin: "stale", expiresAt };
  }

  /**
   * Tries to claim the key. If the cache does not answer, or answers late, it is not known whether
   * the claim was left set: when the operation answers it is released, with the owner, so that no
   * one waits for it to expire (ADR 0075). If it never answers, it expires on its own in `leaseMs`.
   */
  async function claim(
    flight: string,
  ): Promise<{ kind: "won"; owner: string } | { kind: "lost" } | { kind: "failed" }> {
    const owner = randomUUID();
    let attempt: Promise<boolean> | undefined;
    try {
      attempt = cache.setIfAbsent(flight, owner, { ttlMs: leaseMs });
      return (await bounded(attempt)) ? { kind: "won", owner } : { kind: "lost" };
    } catch (error) {
      note("result_cache.claim_failed", error);
      attempt
        ?.then(
          (won) => won,
          () => true,
        )
        .then((maybeMine) => (maybeMine ? releaseOrphan(flight, owner) : undefined));
      return { kind: "failed" };
    }
  }

  /**
   * The owner of the live claim of a key, or `undefined` if there is no claim, it could not be read
   * or the value is not an owner of those this cache builds. It is what says which computation is
   * being waited for.
   */
  async function readOwner(flight: string): Promise<string | undefined> {
    try {
      const owner = await bounded(cache.get(flight));
      return typeof owner === "string" && UUID.test(owner) ? owner : undefined;
    } catch (error) {
      note("result_cache.owner_read_failed", error);
      return undefined;
    }
  }

  /**
   * What the computation of `owner` left for those waiting for it, if it is still there and
   * matches. It never throws: what is missing or does not match is "there is none", and whoever was
   * waiting computes (ADR 0130).
   */
  async function readDelivery<T extends JsonValue>(
    key: ResultKey,
    owner: string,
  ): Promise<StoredResult<T> | undefined> {
    try {
      const names = deliveryNames(key, owner);
      const raw = await bounded(cache.get(names.entry));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.delivery_read_failed", error);
      return undefined;
    }
  }

  /**
   * Whether the computation of `owner` has already published its delivery, looking only at its
   * entry. It is the first look of whoever arrives (ADR 0130, "Changes from the review"), and it has
   * three answers because on it depends that a new request does not receive a computation that
   * ended before it arrived:
   * - `yes`: the entry is there, whether it can be opened or not (a file that is missing or does
   *   not match does not turn it "unpublished": that computation already ended all the same).
   * - `no`: the cache answered that it is not there.
   * - `unknown`: it could not be known (the cache failed or did not answer in time). It is not a
   *   "no": the caller does not adopt that owner and looks again on the next round. It does not
   *   bring the file of a large result: to know whether it was published the entry is enough.
   */
  async function published(key: ResultKey, owner: string): Promise<"yes" | "no" | "unknown"> {
    try {
      const names = deliveryNames(key, owner);
      return (await bounded(cache.get(names.entry))) === undefined ? "no" : "yes";
    } catch (error) {
      note("result_cache.delivery_read_failed", error);
      return "unknown";
    }
  }

  /**
   * Leaves what this computation returns for those waiting for it, under its owner. It goes before
   * releasing the claim, always (also what was born expired and was not stored, or what `keep` did
   * not let be stored): a result may be left with less life than one wait round, and the delivery
   * does not depend on the life of the entry. It never throws: if it could not, those waiting
   * compute.
   */
  async function deliver(
    key: ResultKey,
    owner: string,
    served: { value: JsonValue; storedAt: Date },
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<void> {
    try {
      const names = deliveryNames(key, owner);
      const envelope = await seal(names.file, await packOf(served.value), served.storedAt);
      const attempt = cache.set(names.entry, envelope, {
        ttlMs: Math.max(1, Math.floor(deliveryMs)),
      });
      try {
        await bounded(attempt);
      } catch (error) {
        // It is not known whether it was written. If it arrives after releasing the claim, it no
        // longer corresponds to a live claim: it is deleted as soon as it answers, like the claim
        // of `claim` (ADR 0075).
        attempt.then(
          () => cache.delete(names.entry).catch(() => undefined),
          () => undefined,
        );
        throw error;
      }
    } catch (error) {
      note("result_cache.delivery_failed", error);
    }
  }

  /**
   * Whoever lost the claim looks at whom they are waiting for. Returns what the computation it was
   * waiting for already delivered, or the owner it keeps waiting for (ADR 0130):
   * - A delivery is only accepted if it was not there the first time the owner was looked at, and
   *   that look is after having read it in the claim. If it was already there, that computation
   *   ended before this request arrived (the claim is still set only because releasing it failed):
   *   it is released, with the owner, and this request computes.
   * - If that first look could not be done (the cache failed or did not answer in time), it is not
   *   known whether the delivery was already there: that owner is not adopted, and the next round
   *   looks again. Taking a failure for "it was not there" let a new request, with the claim of an
   *   already ended computation still set, receive that computation on the next look. The worst
   *   that happens now is that whoever was waiting finds the delivery already published when they
   *   can finally look, and computes: one extra query.
   * - If the owner changed (the claim expired and another computes), first the delivery of the
   *   previous one is looked at and then it moves to the new one.
   */
  async function follow<T extends JsonValue>(
    request: ServeRequest<T>,
    flight: string,
    watching: string | undefined,
  ): Promise<{ done: ServedResult<T> } | { watching: string | undefined }> {
    const current = await readOwner(flight);
    if (current === undefined || current === watching) return { watching };
    if (watching !== undefined) {
      const earlier = await delivered<T>(request, watching);
      if (earlier !== undefined) return { done: earlier };
    }
    const first = await published(request, current);
    if (first === "unknown") return { watching };
    if (first === "yes") {
      try {
        await bounded(cache.releaseIfOwner(flight, current));
      } catch (error) {
        note("result_cache.release_failed", error);
      }
      return { watching: undefined };
    }
    return { watching: current };
  }

  /**
   * The delivery of an owner, as whoever was waiting for it receives it: the same the first one
   * received.
   */
  async function delivered<T extends JsonValue>(
    request: Pick<ResultKey & ServeRequest<T>, "workspaceId" | "digest" | "expiresOf">,
    owner: string,
  ): Promise<ServedResult<T> | undefined> {
    const stored = await readDelivery<T>(request, owner);
    if (stored === undefined) return undefined;
    return { ...stored, origin: "cache", expiresAt: request.expiresOf(stored.storedAt) };
  }

  async function serve<T extends JsonValue>(request: ServeRequest<T>): Promise<ServedResult<T>> {
    const names = resultNames(request);
    const staleMs = Math.max(0, request.staleMs ?? 0);
    const hit = () => lookup<T>(request, staleMs);
    // What is stored here lives what `keepStaleMs` says, or what this reader tolerates.
    const writer = { ...request, keepStaleMs: request.keepStaleMs ?? request.staleMs };

    const found = await hit();
    if (found) return found;

    const started = waitClock();
    let sleepFor = poll.min;
    // The owner of the computation this request is waiting for, once it saw it computing without a
    // delivery.
    let watching: string | undefined;
    for (;;) {
      const turn = await claim(names.flight);
      // Without being able to coordinate, each one computes its own: slower, not wrong.
      if (turn.kind === "failed") return computeAndStore(writer, packOnce());
      if (turn.kind === "won") return leader(writer, names.flight, turn.owner, watching);

      if (request.signal?.aborted) throw request.onAbort();
      const remaining = request.waitMs - (waitClock() - started);
      if (remaining <= 0) throw request.onTimeout();
      const next = await follow(request, names.flight, watching);
      if ("done" in next) return next.done;
      watching = next.watching;
      await defaultSleep(Math.min(sleepFor, remaining), request.signal);
      if (request.signal?.aborted) throw request.onAbort();
      sleepFor = Math.min(poll.max, Math.ceil(sleepFor * 1.5));
      const done = await hit();
      if (done) return done;
      if (watching !== undefined) {
        const theirs = await delivered<T>(request, watching);
        if (theirs) return theirs;
      }
    }
  }

  async function refresh<T extends JsonValue>(request: RefreshRequest<T>): Promise<RefreshOutcome> {
    const names = resultNames(request);
    const turn = await claim(names.flight);
    if (turn.kind === "failed") return { kind: "unavailable" };
    if (turn.kind === "lost") return { kind: "busy" };
    const served = await leader(request, names.flight, turn.owner, undefined);
    return { kind: served.origin === "computed" ? "computed" : "fresh" };
  }

  /** Whoever won the claim: looks again, computes, stores and releases. */
  async function leader<T extends JsonValue>(
    request: Computing<T>,
    flight: string,
    owner: string,
    watching: string | undefined,
  ): Promise<ServedResult<T>> {
    // While computing, renews the claim, and only if it is still its own. If the process dies, it
    // stops being renewed and expires. If renewing says it is no longer its own, the claim expired
    // before it got to renew it, and there are two cases:
    // - It is free: it claims it again with its same owner (`setIfAbsent`, atomic) and goes on
    //   renewing. If it left it free, the next one to arrive would compute the same in parallel.
    // - Another took it (that `setIfAbsent` loses): it does not touch it. It notes it and goes on
    //   computing, because the result is good all the same (the key says it is the same query).
    //   Each heartbeat looks again: if the other ends or dies and the claim is left free, it takes
    //   it back. None of this is decided only once or depends on how long each step takes: each
    //   heartbeat asks again, and each question is an atomic operation of the contract. Renewals
    //   are not awaited among themselves (one that does not finish does not hold back the next
    //   ones, up to the cap further below), so two can come back late at once: one takes the claim
    //   back and the other sees it taken. That is why, before giving it up as someone else's, it
    //   asks again whether it is its own. A failure on renewing is not losing the claim: it is
    //   noted and tried again on the next heartbeat. On finishing, whoever computes does NOT wait
    //   for the renewals in progress: one that never answers would leave hung the request that
    //   already has its result. Instead of waiting, it closes the heartbeat (`closed`) and
    //   releases. A renewal that was left in flight and arrives after releasing looks at `closed`
    //   before each step, and if any gives it back the claim (took it back or renewed it), it
    //   releases it itself, with `releaseIfOwner`: only if it is still its own, never another's,
    //   also if the step fails after closing. If a renewal reached the cache and its answer never
    //   comes back, it cannot release: the claim stays set until it expires (`leaseMs`, with no one
    //   renewing it), never forever and never with two owners.
    let closed = false;
    let mine = true;
    const releaseLate = (): Promise<void> => releaseOrphan(flight, owner);
    const renew = async (): Promise<void> => {
      if (await cache.renewIfOwner(flight, owner, { ttlMs: leaseMs })) {
        if (closed) await releaseLate();
        else mine = true;
        return;
      }
      if (closed) return;
      if (await cache.setIfAbsent(flight, owner, { ttlMs: leaseMs })) {
        if (closed) {
          await releaseLate();
          return;
        }
        mine = true;
        note("result_cache.lease_retaken", new Error("The claim expired and was taken again"));
        return;
      }
      if (closed) return;
      if (await cache.renewIfOwner(flight, owner, { ttlMs: leaseMs })) {
        if (closed) await releaseLate();
        else mine = true;
        return;
      }
      if (closed || !mine) return;
      mine = false;
      note("result_cache.lease_lost", new Error("The claim is no longer this request's"));
    };
    // Unanswered renewals have a cap: with `MAX_PENDING_RENEWALS` in the air no other is launched.
    // Without a cap, a cache that does not answer would pile up one renewal per heartbeat for as
    // long as the computation lasts, each with its connection taken. The cap counts answers, not
    // time: as soon as one comes back (good, bad or late), the next heartbeat renews again.
    // Meanwhile the claim is not renewed and may expire: another takes it and computes the same in
    // parallel (one extra query, never someone else's result), and this request goes on and
    // delivers its own.
    let pending = 0;
    let stalled = false;
    const beat = setInterval(
      () => {
        if (pending >= MAX_PENDING_RENEWALS) {
          if (!stalled) {
            stalled = true;
            note(
              "result_cache.renew_stalled",
              new Error("The claim renewals are not being answered"),
            );
          }
          return;
        }
        stalled = false;
        pending += 1;
        renew()
          .catch(async (error) => {
            if (!closed) {
              note("result_cache.renew_failed", error);
              return;
            }
            // It failed after closing: the step may have reached the cache and taken back the claim
            // without anyone knowing. It is released just in case: with the owner, it does not
            // touch another's.
            await releaseLate();
          })
          .finally(() => {
            pending -= 1;
          });
      },
      Math.max(1, Math.floor(leaseMs / 3)),
    );
    beat.unref?.();
    try {
      // What it delivers to those waiting is the same thing it returns (ADR 0130): what it found
      // current or what it computed, and it goes before releasing. What it received from someone
      // else's delivery does not.
      const packOf = packOnce();
      const { served, relay } = await decide(request, watching, packOf);
      if (!relay) await deliver(request, owner, served, packOf);
      return served;
    } finally {
      clearInterval(beat);
      closed = true;
      // Only if it is still its own: if another took it, what the cache says belongs to that other.
      // With a deadline, like everything: if the release does not answer, whoever asked receives
      // their result all the same. If it arrives later, it releases then; if it never arrives, the
      // claim expires on its own in `leaseMs`.
      try {
        await bounded(cache.releaseIfOwner(flight, owner));
      } catch (error) {
        note("result_cache.release_failed", error);
      }
    }
  }

  /**
   * What whoever won the claim returns. Another request may have finished just before this one
   * claimed: only the current counts, because whoever computes is here because there was nothing to
   * deliver, not even expired. And if this request was waiting for the computation of another owner
   * that ended between its last look and the claim, it receives that owner's delivery instead of
   * computing. `relay` says that what is returned is that delivery: it is not published again under
   * this owner, because that computation already ended and a request arriving while this one holds
   * the claim would receive a result from before it arrived. Those waiting for that owner already
   * look at its delivery.
   */
  async function decide<T extends JsonValue>(
    request: Computing<T>,
    watching: string | undefined,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<{ served: ServedResult<T>; relay: boolean }> {
    const other = await lookup<T>(request, 0);
    if (other !== undefined) return { served: other, relay: false };
    if (watching !== undefined) {
      const theirs = await delivered<T>(request, watching);
      if (theirs !== undefined) return { served: theirs, relay: true };
    }
    return { served: await computeAndStore(request, packOf), relay: false };
  }

  /** Whether what was computed is stored: without `keep`, yes; if `keep` fails, no. */
  async function keeps(keep: (() => Promise<boolean>) | undefined): Promise<boolean> {
    if (keep === undefined) return true;
    try {
      // `keep` belongs to the caller and usually asks a database: with a deadline, like storage.
      return await bounded(keep());
    } catch (error) {
      note("result_cache.keep_failed", error);
      return false;
    }
  }

  /**
   * How long what started being computed at `startedAt` and ended now is good, or `undefined` if it is
   * no longer good and must not be stored. It is the only dating rule of the cache (used by `put` and
   * the direct path, ADR 0041, the team's decision of 22 November 2026): what was computed has the age
   * of the moment the source started being read, not that of when it finished, and a result that
   * already passed its policy or the installation's life cap while being computed is not stored. Dated
   * on finishing, a computation stopped longer than the policy left what it read at the beginning as
   * if it were from now. It never dates from the future: if the clock went back, it is good from now.
   */
  const datingOf = (
    startedAt: Date,
    expiresOf: (storedAt: Date) => Date | null,
    keepStaleMs = 0,
  ): {
    storedAt: Date;
    expiresAt: Date | null;
    ttlMs: number | undefined;
    /**
     * How long the copy for whoever asked for the expired one lives; `undefined` if none is stored.
     */
    staleTtlMs: number | undefined;
  } => {
    const at = now();
    const storedAt = startedAt.getTime() < at.getTime() ? startedAt : at;
    const age = at.getTime() - storedAt.getTime();
    const expiresAt = expiresOf(storedAt);
    const untilExpiry = expiresAt === null ? Infinity : expiresAt.getTime() - at.getTime();
    const untilMaxAge = options.maxAgeMs - age;
    // The entry lives what its policy has left, as always (ADR 0109): with no time left (policy
    // expired, or life cap reached), there is nothing to store.
    const left = Math.min(untilExpiry, untilMaxAge);
    if (!(left > 0)) return { storedAt, expiresAt, ttlMs: undefined, staleTtlMs: undefined };
    // The copy lives `keepStaleMs` longer than the policy, never longer than the life cap. Only if
    // the policy expires: what does not expire has no "expired".
    const staleTtlMs =
      keepStaleMs > 0 && Number.isFinite(untilExpiry)
        ? Math.min(untilExpiry + keepStaleMs, untilMaxAge)
        : undefined;
    return { storedAt, expiresAt, ttlMs: left, staleTtlMs };
  };

  /**
   * Stores what was computed if it is still good, dated from `startedAt`. `keep`, if there is one,
   * is asked only when what was computed is still good, and the currency is measured again after
   * asking: the question may take a while. It never throws for a storage failure.
   */
  async function store(
    key: ResultKey,
    value: JsonValue,
    startedAt: Date,
    expiresOf: (storedAt: Date) => Date | null,
    keep: (() => Promise<boolean>) | undefined,
    keepStaleMs: number,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<void> {
    if (datingOf(startedAt, expiresOf, keepStaleMs).ttlMs === undefined) return;
    if (!(await keeps(keep))) return;
    const { storedAt, ttlMs, staleTtlMs } = datingOf(startedAt, expiresOf, keepStaleMs);
    if (ttlMs === undefined) return;
    try {
      await write(key, await packOf(value), storedAt, ttlMs, staleTtlMs);
    } catch (error) {
      note("result_cache.write_failed", error);
    }
  }

  async function computeAndStore<T extends JsonValue>(
    request: Computing<T>,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<ServedResult<T>> {
    // It is dated on starting to compute, like `put`: what `compute` reads is from this moment.
    const startedAt = now();
    const value = await request.compute();
    await store(
      request,
      value,
      startedAt,
      request.expiresOf,
      request.keep,
      request.keepStaleMs ?? 0,
      packOf,
    );
    const { storedAt, expiresAt } = datingOf(startedAt, request.expiresOf, request.keepStaleMs);
    return { value, storedAt, origin: "computed", expiresAt };
  }

  return {
    read,
    serve,
    async put(request, value) {
      await store(
        request,
        value,
        request.startedAt,
        request.expiresOf,
        undefined,
        request.keepStaleMs ?? 0,
        packOnce(),
      );
    },
    refresh,
    async evict(key) {
      const names = resultNames(key);
      await bounded(cache.delete(names.entry));
      await bounded(cache.delete(names.stale));
      try {
        await bounded(files.delete(names.file), fileOperationMs);
      } catch (error) {
        note("result_cache.evict_failed", error);
      }
    },
  };
}

/**
 * Deletes the files of large results that no longer have their entry in the cache or their copy for whoever
 * asked for the expired one (they expired or were invalidated). The hourly cleanup calls it. A freshly
 * written file, whose entry has not been stored yet, may be deleted by mistake: it happens in a window of
 * milliseconds and the result is simply computed again.
 */
export async function pruneResultFiles(
  cache: Cache,
  files: FileStore,
  onError?: (event: string, error: unknown) => void,
): Promise<number> {
  let removed = 0;
  for (const info of await files.list(`${RESULT_FOLDER}/`)) {
    const match = /^qres\/([0-9a-f-]{36})\/([0-9a-f]{64})\.json\.gz$/.exec(info.key);
    if (!match) continue;
    const [, workspaceId = "", digest = ""] = match;
    try {
      const names = resultNames({ workspaceId, digest });
      if (
        (await cache.get(names.entry)) === undefined &&
        (await cache.get(names.stale)) === undefined
      ) {
        await files.delete(info.key);
        removed += 1;
      }
    } catch (error) {
      onError?.("result_cache.prune_failed", error);
    }
  }
  await pruneDeliveryFiles(cache, files, onError);
  return removed;
}

/**
 * Deletes the files of the deliveries (`qdeliver/`) whose delivery is no longer in the cache: they
 * expired or never got written (ADR 0130). A file written before its entry has the same grace as
 * those of results: if it is deleted in that window of milliseconds, whoever was waiting does not
 * find the delivery and computes. It does not count in what `pruneResultFiles` returns.
 */
async function pruneDeliveryFiles(
  cache: Cache,
  files: FileStore,
  onError?: (event: string, error: unknown) => void,
): Promise<void> {
  for (const info of await files.list(`${DELIVERY_FOLDER}/`)) {
    const match = /^qdeliver\/([0-9a-f-]{36})\/([0-9a-f]{64})\/([0-9a-f-]{36})\.json\.gz$/.exec(
      info.key,
    );
    if (!match) continue;
    const [, workspaceId = "", digest = "", owner = ""] = match;
    try {
      const names = deliveryNames({ workspaceId, digest }, owner);
      if ((await cache.get(names.entry)) === undefined) await files.delete(info.key);
    } catch (error) {
      onError?.("result_cache.prune_failed", error);
    }
  }
}
