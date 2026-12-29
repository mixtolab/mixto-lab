/**
 * The shape of what goes into and comes out of the two routes of task 30: the run history
 * (`GET queries/runs`) and the estimate (`POST queries/estimate`). The server (to validate input
 * and output), the editor and, later, the agent use them: it imports nothing from the server.
 * Instants travel as ISO text.
 *
 * What comes out is a closed list of fields, not whatever the database saved: no row lets through a
 * field this schema does not name (ADR 0090).
 */
import { z } from "zod";

/** How many runs a page brings if no other amount is asked. */
export const RUN_HISTORY_DEFAULT_PAGE = 25;
/** The most a page brings. */
export const RUN_HISTORY_MAX_PAGE = 100;

export const RUN_HISTORY_ORIGINS = ["editor", "page", "agent", "prewarm", "refresh"] as const;
export const RUN_HISTORY_STATUSES = ["succeeded", "failed", "cancelled"] as const;

const uuid = z.uuid();
/**
 * An instant with its zone (`Z` or an offset): without a zone it is not known which instant it is.
 */
const instant = z.iso.datetime({ offset: true });

/**
 * What can be asked of the history. A name that is not here is an error (`strictObject`): a
 * misspelled filter is not silently ignored, because it would return more than was asked.
 */
export const runHistoryQuery = z
  .strictObject({
    datasetId: uuid.optional(),
    connectionId: uuid.optional(),
    /** Who ran it. Whoever does not see other people's can only ask for their own. */
    userId: uuid.optional(),
    status: z.enum(RUN_HISTORY_STATUSES).optional(),
    origin: z.enum(RUN_HISTORY_ORIGINS).optional(),
    /** From this instant, included. */
    from: instant.optional(),
    /** Up to this instant, excluded. */
    to: instant.optional(),
    limit: z.coerce.number().int().min(1).max(RUN_HISTORY_MAX_PAGE).optional(),
    /** Where the list continues: the `next` of the previous page. */
    after: z.string().min(1).max(200).optional(),
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    {
      message: "from_after_to",
      path: ["from"],
    },
  );
export type RunHistoryQuery = z.output<typeof runHistoryQuery>;

/**
 * The error of a run, as whoever lists sees it. It always brings the code and, if the source said
 * it, its class and reason; `message` is the connector's fixed message, which carries no names or
 * values. The original message of the source (`sourceMessage`) only reaches whoever ran that run
 * and today sees their whole connection: it can repeat a value (ADR 0031 and 0090). It goes
 * trimmed.
 */
export const runErrorDto = z.strictObject({
  code: z.string(),
  errorClass: z.string().nullable(),
  reason: z.string().nullable(),
  limit: z.string().nullable(),
  message: z.string().nullable(),
  sourceMessage: z.string().nullable(),
  /** The source message was longer and was trimmed. */
  sourceMessageTruncated: z.boolean(),
});
export type RunErrorDto = z.output<typeof runErrorDto>;

export const runHistoryItemDto = z.strictObject({
  id: z.string(),
  at: z.string(),
  /** Who ran it. `name` goes only for whoever sees the runs of all people. */
  user: z.strictObject({ id: z.string(), name: z.string().nullable() }).nullable(),
  origin: z.enum(RUN_HISTORY_ORIGINS),
  status: z.enum(RUN_HISTORY_STATUSES),
  fromCache: z.boolean(),
  /** Empty if the connection or the dataset were deleted afterwards: the run is kept. */
  connectionId: z.string().nullable(),
  datasetId: z.string().nullable(),
  /** The version that ran; empty if a draft or a loose query ran. */
  datasetVersion: z.number().int().nullable(),
  durationMs: z.number().int(),
  rowCount: z.number().int().nullable(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  resultBytes: z.number().int().nullable(),
  bytesRead: z.number().nullable(),
  /**
   * Whoever lists does not receive today all the rows of this run's dataset, so they are not handed
   * the figures that count what they do not see: `bytesRead` always and, if the run is another
   * person's, also `rowCount`, `resultBytes` and `truncatedBy`. They go empty: they are not a zero.
   */
  sizesWithheld: z.boolean(),
  /**
   * It ran over its connection's warning threshold without anyone confirming it, because there was
   * nobody to: prewarming asked for it (ADR 0090).
   */
  readUnconfirmed: z.boolean(),
  error: runErrorDto.nullable(),
});
export type RunHistoryItemDto = z.output<typeof runHistoryItemDto>;

export const runHistoryDto = z.strictObject({
  runs: z.array(runHistoryItemDto),
  /** The `after` of the next page, or nothing if there are no more. */
  next: z.string().nullable(),
  /** `all`: those of all people in the workspace. `own`: only those of whoever asks. */
  scope: z.enum(["all", "own"]),
});
export type RunHistoryDto = z.output<typeof runHistoryDto>;

/**
 * What the source says a query would cost, without running it. There is no price or currency: the
 * source reports bytes and rows, and the product does not know how much it charges (ADR 0090).
 *
 * - `unsupported`: the source cannot estimate.
 * - `unknown`: it can, but this time it reported nothing.
 * - `estimated`: what it reported; what it did not report goes empty. `overLimit` says the bytes go
 *   past the read cap that would apply on running (and then it would not run).
 */
export const estimateDto = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unsupported") }),
  z.strictObject({
    kind: z.literal("unknown"),
    maxBytesRead: z.number(),
    confirmReadBytes: z.number().nullable(),
  }),
  z.strictObject({
    kind: z.literal("estimated"),
    bytesRead: z.number().nullable(),
    rows: z.number().nullable(),
    maxBytesRead: z.number(),
    overLimit: z.boolean(),
    /** The connection threshold, in bytes: from there on the engine asks to confirm on running. */
    confirmReadBytes: z.number().nullable(),
    overConfirm: z.boolean(),
    /**
     * The source reported, but the number is not delivered: whoever asks has a row filter and the
     * estimate is from before that filter. `bytesRead` and `rows` go empty.
     */
    withheld: z.boolean(),
  }),
]);
export type EstimateDto = z.output<typeof estimateDto>;
