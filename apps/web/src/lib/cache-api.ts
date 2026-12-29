/**
 * The shape of what goes into and comes out of the cache policy routes (F1 task 10, ADR 0041). The
 * server uses it (to validate) and the editor (to know what it receives), so it imports nothing
 * from the server.
 */
import { CACHE_DURATION_MAX_SECONDS, CACHE_DURATION_MIN_SECONDS } from "@mixto/core";
import { z } from "zod";

/** The longest the expired is delivered: seven days. */
export const STALE_MAX_SECONDS = 7 * 24 * 60 * 60;

export const cachePolicyDto = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("manual") }),
  z.strictObject({
    kind: z.literal("duration"),
    seconds: z.number().int().min(CACHE_DURATION_MIN_SECONDS).max(CACHE_DURATION_MAX_SECONDS),
  }),
  z.strictObject({
    kind: z.literal("daily_at"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
]);
export type CachePolicyDto = z.output<typeof cachePolicyDto>;

/** Change the policy: `null` removes the own one and inherits again. */
export const cachePolicyInput = z.strictObject({ policy: cachePolicyDto.nullable() });

export const cacheSettingsDto = z.strictObject({
  /** The own one; `null` if it inherits. */
  own: cachePolicyDto.nullable(),
  /** That of the dataset's connection, if it has one. Only in a dataset's sheet. */
  connection: cachePolicyDto.nullable().optional(),
  /** That of the installation. */
  installation: cachePolicyDto,
  /** The one that rules today and where it comes from. */
  effective: z.strictObject({
    policy: cachePolicyDto,
    source: z.enum(["dataset", "connection", "installation"]),
  }),
  /**
   * "Serve and refresh" (ADR 0111). Only in a dataset's sheet. `seconds`: how long after expiry
   * what was saved is delivered, or `null` if never. `available`: the source allows it. `applies`:
   * the policy that rules today expires by time (with "manual" or "no cache" it does nothing).
   * `unconfirmedReads`: the connection has a warning threshold, and refreshes do not ask to
   * confirm.
   */
  stale: z
    .strictObject({
      seconds: z.number().int().min(1).max(STALE_MAX_SECONDS).nullable(),
      available: z.boolean(),
      applies: z.boolean(),
      unconfirmedReads: z.boolean(),
    })
    .optional(),
  /** Prewarming (ADR 0043). Only in a dataset's sheet. */
  prewarm: z
    .strictObject({
      enabled: z.boolean(),
      /** Who turned it on: prewarming runs with their permissions. */
      byUserId: z.string().nullable(),
      /** Whether whoever turned it on can already make it run and no default value is missing. */
      active: z.boolean(),
      /** The required parameters without a default value of the published version (ADR 0116). */
      blocked: z.array(z.string()),
    })
    .optional(),
});
export type CacheSettingsDto = z.output<typeof cacheSettingsDto>;

/** The units a duration is written in. It is saved in seconds. */
export const DURATION_UNITS = [
  { unit: "seconds", factor: 1 },
  { unit: "minutes", factor: 60 },
  { unit: "hours", factor: 3600 },
] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number]["unit"];

/** The largest unit in which a duration gives an integer, to show it ("2 hours", not "7200 s"). */
export function splitDuration(seconds: number): { amount: number; unit: DurationUnit } {
  for (const { unit, factor } of [...DURATION_UNITS].reverse()) {
    if (seconds % factor === 0) return { amount: seconds / factor, unit };
  }
  return { amount: seconds, unit: "seconds" };
}

export function joinDuration(amount: number, unit: DurationUnit): number {
  const found = DURATION_UNITS.find((entry) => entry.unit === unit);
  return amount * (found?.factor ?? 1);
}

/** Turn a dataset's "serve and refresh" on or off: `null` turns it off. */
export const staleInput = z.strictObject({
  seconds: z.number().int().min(1).max(STALE_MAX_SECONDS).nullable(),
});

/** Turn a dataset's prewarming on or off. */
export const prewarmInput = z.strictObject({ enabled: z.boolean() });

/** What invalidating answers: how far and when. */
export const cacheInvalidationDto = z.strictObject({
  scope: z.enum(["all", "connection", "dataset"]),
  invalidatedAt: z.string(),
});
export type CacheInvalidationDto = z.output<typeof cacheInvalidationDto>;
