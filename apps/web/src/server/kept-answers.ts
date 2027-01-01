/**
 * What is worked out of the data of some datasets and kept to be delivered again (ADR 0371), whether
 * those datasets keep their results or not (ADR 0041): what each column brings, the figures of a
 * model. It goes under the identity of the readings it comes out of (`readingIdentity`), which
 * already carries the access decision of whoever asks, and in the same store as the results: with
 * their encryption, their expiry and their single calculation for several who ask at once.
 */
import { createHash } from "node:crypto";
import { type Actor, AppError } from "@mixto/core";
import type { JsonValue } from "@mixto/platform";
import { cancelledError } from "@mixto/query";
import { type QueryRunDeps, readingIdentity } from "./query-run";

/**
 * How long what came out of a source that is queried live holds, unless it is said otherwise: nobody
 * says when it changed. What comes from a saved copy or from a loaded file holds until there is
 * another.
 */
export const LIVE_ANSWER_MS = 24 * 3_600_000;

export interface KeptRequest<T> {
  /** The datasets it comes out of, with the values they are read with. */
  readonly datasets: readonly { readonly datasetId: string; readonly params: unknown }[];
  /** What is asked of them, with everything that would make the answer another one. */
  readonly question: JsonValue;
  readonly calculate: () => Promise<T>;
  /** What was kept, if it has the shape it has today: another version of the app may have written it. */
  readonly read: (kept: unknown) => T | null;
  /** Whether what was kept is enough for whoever asks now. Without it, it always is. */
  readonly enough?: (kept: T) => boolean;
  /** How long it holds if it came out of a source that is queried live. */
  readonly liveMs?: number;
  readonly signal?: AbortSignal | undefined;
}

export interface KeptAnswer<T> {
  readonly value: T;
  /** When its data started to be read. */
  readonly at: Date;
}

export async function keptAnswer<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  {
    datasets,
    question,
    calculate,
    read,
    enough = () => true,
    liveMs = LIVE_ANSWER_MS,
    signal,
  }: KeptRequest<T>,
): Promise<KeptAnswer<T>> {
  const cache = deps.queryCache;
  const identify = async () => {
    const found = await Promise.all(
      datasets.map((one) => readingIdentity(deps, actor, workspaceId, one)),
    );
    const known = found.filter((one) => one !== null);
    if (known.length < found.length) return null;
    return {
      digest: createHash("sha256")
        .update(JSON.stringify(["answer/v1", known.map((one) => one.digest), question]), "utf8")
        .digest("hex"),
      settled: known.every((one) => one.settled),
    };
  };
  const own = await identify();
  if (cache === undefined || own === null) {
    const at = cache?.now() ?? new Date();
    return { value: await calculate(), at };
  }
  const key = { workspaceId, digest: own.digest };
  const opened = (text: string): T | null => {
    try {
      return read(JSON.parse(text));
    } catch {
      return null;
    }
  };
  const expiresOf = (at: Date) => (own.settled ? null : new Date(at.getTime() + liveMs));
  const kept = await cache.results.read<string>(key);
  if (kept !== undefined) {
    const value = opened(kept.value);
    const age = cache.now().getTime() - kept.storedAt.getTime();
    const current = age < (own.settled ? cache.maxAgeMs : Math.min(cache.maxAgeMs, liveMs));
    if (value !== null && current && enough(value)) return { value, at: kept.storedAt };
    // What is of no use to whoever asks now makes room for what they are going to receive.
    await cache.results.evict(key);
  }
  /** What this call calculated, if it was the one that did it. */
  const made: T[] = [];
  const served = await cache.results.serve<string>({
    ...key,
    expiresOf,
    compute: async () => {
      const value = await calculate();
      made.push(value);
      return JSON.stringify(value);
    },
    // What was read while a copy was being replaced is of neither of the two.
    keep: async () => (await identify())?.digest === own.digest,
    waitMs: deps.limits.timeoutMs,
    signal,
    onAbort: () => cancelledError(),
    onTimeout: () =>
      new AppError("source_error", "The query did not finish within the time limit", {
        details: { errorClass: "timeout", limit: "time", max: deps.limits.timeoutMs },
      }),
  });
  const value = made[0] ?? opened(served.value) ?? (await calculate());
  return { value, at: served.storedAt };
}
