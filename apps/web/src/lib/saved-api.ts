/**
 * The shape of what goes into and comes out of the routes of a saved dataset (F4 task 3, ADR 0269).
 * The server uses it (to validate) and the editor (to know what it receives), so it imports nothing
 * from the server.
 */
import { SAVED_DATASET_FALLBACKS } from "@mixto/core";
import { z } from "zod";

const count = z.number().int().min(0);
/** An integer from 1. How far it goes is said by the installation (`ceilings`) or nobody. */
const positive = z.number().int().min(1);

export const savedSettingsInput = z.strictObject({
  /** Saved, or live. */
  enabled: z.boolean(),
  /** The most the copy can have. `null`: the installation cap. */
  maxRows: positive.nullable(),
  maxBytes: positive.nullable(),
  /** How often it is expected up to date. `null`: not declared. */
  expectedSeconds: positive.nullable(),
  /**
   * What happens if there is no copy that counts: the source is queried, or it is said that it is
   * not there.
   */
  fallback: z.enum(SAVED_DATASET_FALLBACKS),
});
export type SavedSettingsDto = z.output<typeof savedSettingsInput>;

export const savedDatasetDto = z.strictObject({
  settings: savedSettingsInput,
  /**
   * What the installation allows to save: per dataset, and all the copies of the workspace
   * together.
   */
  ceilings: z.strictObject({ maxRows: count, maxBytes: count, workspaceBytes: count }),
  /**
   * `null`: there are copies with rows whoever asks does not receive, and this number would count
   * them.
   */
  workspaceBytesUsed: count.nullable(),
  /**
   * Whether whoever asks can change the mode and refresh: they have to see the whole connection.
   */
  mayChange: z.boolean(),
  published: z.boolean(),
  /** What prevents the published version from being saved. */
  blockers: z.strictObject({ parameters: z.array(z.string()), variables: z.array(z.string()) }),
  copy: z
    .strictObject({
      version: count,
      readAt: z.string(),
      /** `null` both: whoever asks does not receive all the rows of the dataset, and it is said. */
      rowCount: count.nullable(),
      bytes: count.nullable(),
      sizesWithheld: z.boolean(),
      /**
       * Why it is no longer read: another version was published, or the connection or the workspace
       * changed.
       */
      outdated: z.enum(["version", "source"]).nullable(),
      late: z.boolean(),
      /** Some of the copies it came from already has a newer one (ADR 0275). */
      behindSources: z.boolean(),
    })
    .nullable(),
  refreshing: z.strictObject({ startedAt: z.string() }).nullable(),
  /** The last refresh failed, and since then none finished well. */
  failure: z
    .strictObject({
      failedAt: z.string(),
      code: z.string(),
      reason: z.string().nullable(),
      errorClass: z.string().nullable(),
      limit: z.string().nullable(),
    })
    .nullable(),
});
export type SavedDatasetDto = z.output<typeof savedDatasetDto>;

export const savedRefreshInput = z.strictObject({
  /** What whoever asks accepted to read, if the connection asks to confirm (ADR 0090). */
  confirmRead: z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional(),
});
export type SavedRefreshInput = z.output<typeof savedRefreshInput>;

const savedEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("progress"), phase: z.enum(["waiting", "copying"]), rows: count }),
  z.object({ type: z.literal("done"), saved: savedDatasetDto }),
  z.object({
    type: z.literal("error"),
    error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).optional() }),
  }),
]);
export type SavedEvent = z.output<typeof savedEvent>;

/** A progress line of a refresh, if it has the shape the screen expects. */
export function parseSavedEvent(line: string): SavedEvent | null {
  try {
    const parsed = savedEvent.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
