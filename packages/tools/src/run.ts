/**
 * Running a call. It is the only path: neither the door server nor an agent's loop call a tool's
 * `run` on their own. What is the same for all lives here, and that way a tool cannot forget it
 * (ADR 0258). In order:
 *
 * 1. Who is calling is read, again on each call: a revoked key or a removed permission cut the next
 *    one.
 * 2. Turn. A call without a turn is added to a count, it does not leave its own note: if it did, an
 *    agent in a loop would write without a cap just when the limit holds it back.
 * 3. The call is recorded before doing anything else. If it cannot be recorded, it is not done.
 *    Then, scope, permissions and input. With any of them against, `run` does not run.
 * 4. `run`, with its deadline.
 * 5. The output is validated, shortened if needed and the cut is reported.
 * 6. How it ended is recorded. If it cannot be recorded, the data does not come out.
 *
 * `runTool` does not throw: everything ends in a response for the agent.
 */

import { type Logger, problemsFromZod, uuidv7 } from "@mixto/core";
import { closestNames } from "@mixto/core/close-names";
import {
  scopeAllows,
  TOOL_MAX_ROWS,
  type ToolEffect,
  type ToolSource,
  toolSourcesSchema,
} from "./manifest";
import {
  missingPermission,
  type RegisteredTool,
  type ToolCaller,
  type ToolRegistry,
} from "./registry";
import {
  errorText,
  fitReply,
  isRejection,
  jsonBytes,
  replyError,
  type ToolReply,
  type ToolReplyError,
  toolError,
} from "./reply";
import { RUNNER } from "./runner";

/** Who called and what. */
export interface ToolCallSubject {
  /** Null if the agent named a tool that does not exist. */
  readonly tool: string | null;
  readonly effect: ToolEffect | null;
  readonly userId: string;
  readonly workspaceId: string;
  readonly grantId: string | null;
}

/** A call just started, as it is recorded. It never carries the input or a value. */
export interface ToolCallStart extends ToolCallSubject {
  readonly callId: string;
  /** Keyed fingerprint of the input (`ToolHost.fingerprint`): it serves to see repeats. */
  readonly inputFingerprint: string;
}

export const TOOL_CALL_OUTCOMES = [
  "ok",
  /** The person or the scope are not enough. */
  "denied",
  /**
   * A service asked to wait. The one that goes past the call limit does not get here: it goes to
   * the count.
   */
  "limited",
  /** The input is wrong, or the service rejected it with a reason. */
  "rejected",
  /** The deadline expired, or whoever asked left. */
  "interrupted",
  /** It went well, but whoever serves the agent held back the response (`ToolHost.holdReply`). */
  "withheld",
  /** A failure of the app. */
  "failed",
] as const;
export type ToolCallOutcome = (typeof TOOL_CALL_OUTCOMES)[number];

export interface ToolCallEnd {
  readonly callId: string;
  readonly outcome: ToolCallOutcome;
  /** Null if it went well. */
  readonly reason: string | null;
  readonly durationMs: number;
  readonly replyBytes: number;
  /** Data rows that came out. */
  readonly rows: number;
  readonly cut: boolean;
  readonly sources: readonly ToolSource[];
  /** A write that failed after starting: the draft may have been saved. */
  readonly uncertain: boolean;
}

/** Where the calls are recorded. One that started and did not end is one that was cut. */
export interface ToolJournal {
  /**
   * Adds a call without a turn to the count of its authorization, its tool and its minute. It
   * always writes on the same count: never a row per call.
   */
  limited(call: ToolCallSubject): Promise<void>;
  start(call: ToolCallStart): Promise<void>;
  finish(call: ToolCallEnd): Promise<void>;
}

/** Why whoever serves the agent does not deliver an already calculated response. */
export interface ToolHold {
  readonly reason: string;
  readonly message: string;
  readonly hint: string;
}

export type ToolTurn =
  | { readonly granted: true }
  | { readonly granted: false; readonly retryAfterSeconds: number };

/** What whoever serves the agent provides. */
export interface ToolHost<Services> {
  /** Who is calling, read now. Throws `unauthenticated` if the authorization is no longer valid. */
  caller(): Promise<ToolCaller>;
  readonly services: Services;
  readonly journal: ToolJournal;
  /** Counts the call and says whether it fits. `perMinute` is null if the tool does not exist. */
  takeTurn(use: {
    readonly caller: ToolCaller;
    readonly tool: string | null;
    readonly perMinute: number | null;
  }): Promise<ToolTurn>;
  /**
   * It is asked with the response already ready and before recording the end. If it answers with a hold,
   * the response does not go out: the agent receives the reason and the note says `withheld`, with what was
   * read. It is not a failure of the note, nor logged as such. It is what allows cutting access with a call
   * in progress.
   */
  holdReply?(caller: ToolCaller): Promise<ToolHold | null>;
  /** A keyed fingerprint: without it, a short input is guessed by trying. */
  fingerprint(text: string): string;
  /** It is cut if whoever asked leaves. */
  readonly signal: AbortSignal;
  readonly logger: Logger;
}

export interface ToolOutcome {
  readonly callId: string;
  readonly reply: ToolReply;
  /** The exact text that was measured. It is what is sent to the model. */
  readonly text: string;
  /** What is drawn in the app. It is not sent to the model. */
  readonly screen: unknown;
}

/** Deadline of a call to a tool that does not exist: it is only counted, recorded and rejected. */
const DEFAULT_TIMEOUT_MS = 30_000;
/** A deadline of its own to record the end: that of the call may already be expired. */
const FINISH_TIMEOUT_MS = 10_000;

const UNCERTAIN_HINT =
  "The draft may have been saved anyway. Read it before trying again, so it is not written twice.";

/** The wait was cut by its signal. */
class Interrupted extends Error {}

/** Waits for `work`, and stops waiting when the signal is cut even if `work` does not heed it. */
function within<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Interrupted());
      return;
    }
    const stop = () => reject(new Interrupted());
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve()
      .then(work)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/** A deadline that can be released. */
function deadline(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, release: () => clearTimeout(timer) };
}

/** How a call ended up before recording it. */
interface Settled {
  readonly outcome: ToolCallOutcome;
  readonly reply: string;
  readonly reason: string | null;
  readonly screen?: unknown;
  readonly rows?: number;
  readonly cut?: boolean;
  readonly sources?: readonly ToolSource[];
  readonly uncertain?: boolean;
}

const refused = (outcome: ToolCallOutcome, error: ToolReplyError): Settled => ({
  outcome,
  reply: errorText(error),
  reason: error.reason,
});

/** A result of `run` that does not meet what its manifest promises. */
const badResult = (detail: string) => new Error(`The tool returned a bad result: ${detail}`);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parseInput<S>(tool: RegisteredTool<S>, input: unknown, bytes: number): unknown {
  const { maxInputBytes } = tool.manifest.limits;
  if (bytes > maxInputBytes) {
    throw toolError("validation_failed", "The input is too large", {
      reason: "input_too_large",
      hint: `Send at most ${maxInputBytes} bytes.`,
    });
  }
  const parsed = tool.definition.input.safeParse(input);
  if (parsed.success) return parsed.data;
  throw toolError("validation_failed", "The input is not valid", {
    reason: "invalid_input",
    hint: "Fix each field listed in problems and call the tool again.",
    problems: problemsFromZod(parsed.error.issues, input),
  });
}

/** Validates what `run` returned against what the tool declares, and builds the response. */
function settle<S>(tool: RegisteredTool<S>, raw: unknown): Settled {
  const { manifest, definition } = tool;
  const { list, effect } = manifest;
  if (raw === null || typeof raw !== "object") throw badResult("not an object");
  const result = raw as Partial<
    Record<"output" | "total" | "rows" | "sources" | "screen", unknown>
  >;
  const output = definition.output.safeParse(result.output);
  if (!output.success) {
    const at = problemsFromZod(output.error.issues, result.output).map((p) => p.path || "/");
    throw badResult(`the output does not match its schema at ${at.slice(0, 5).join(", ")}`);
  }
  // As it is going to travel: what JSON does not know how to say is resolved here, before
  // measuring.
  const data = JSON.parse(JSON.stringify(output.data)) as Record<string, unknown>;

  const listed = list ? data[list.field] : [];
  const count = Array.isArray(listed) ? listed.length : 0;
  const { total } = result;
  if (list && total !== null && !(isCount(total) && total >= count)) {
    throw badResult("total is missing or lower than the list");
  }
  const parsedSources = toolSourcesSchema.safeParse(result.sources ?? []);
  if (!parsedSources.success) throw badResult("a source is not a known kind with its id");
  const sources = parsedSources.data;
  if (effect === "read_data" && sources.length === 0) throw badResult("no sources");
  const countsRows = list?.holds === "rows";
  if (effect === "read_data" && !countsRows) {
    if (!isCount(result.rows)) throw badResult("no rows");
    if (result.rows > TOOL_MAX_ROWS) throw badResult(`more than ${TOOL_MAX_ROWS} rows`);
  }
  if (effect !== "read_data" && isCount(result.rows) && result.rows > 0) {
    throw badResult("rows in a tool that does not read data");
  }

  let screen: unknown = null;
  if (result.screen !== undefined) {
    if (!definition.screen) throw badResult("a screen that is not declared");
    const drawn = definition.screen.schema.safeParse(result.screen);
    if (!drawn.success) throw badResult("the screen does not match its schema");
    screen = drawn.data;
  }

  const fitted = fitReply(manifest, data, isCount(total) ? total : null);
  if (!fitted.fits) {
    throw toolError("validation_failed", "The reply does not fit in this tool's size limit", {
      reason: "reply_too_large",
      hint: "Ask for less: fewer columns, a narrower filter or a smaller object.",
    });
  }
  return {
    outcome: "ok",
    reply: fitted.text,
    reason: null,
    screen,
    rows: countsRows ? fitted.items : isCount(result.rows) ? result.rows : 0,
    cut: fitted.cut !== null,
    sources,
  };
}

export async function runTool<Services>(
  registry: ToolRegistry<Services>,
  call: { readonly name: string; readonly input: unknown },
  host: ToolHost<Services>,
): Promise<ToolOutcome> {
  const callId = uuidv7();
  const started = performance.now();
  const tool = registry.get(call.name);
  const write = tool?.manifest.effect === "write_draft";
  const limit = deadline(tool?.manifest.limits.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = AbortSignal.any([limit.signal, host.signal]);
  const log = host.logger.child({ callId, tool: tool?.manifest.name ?? null });
  let recorded = false;
  let running = false;

  const failed = (error: unknown): Settled => {
    if (error instanceof Interrupted) {
      const late = limit.signal.aborted;
      // Without a start note, the log is the only thing that tells the call existed.
      if (!recorded) log.warn("tool.interrupted_before_start", { late });
      return {
        ...refused("interrupted", {
          code: "internal",
          reason: late ? "timeout" : "cancelled",
          message: late ? "The tool took too long and was stopped" : "The call was cancelled",
          hint: running && write ? UNCERTAIN_HINT : "Ask for less, or try again later.",
        }),
        uncertain: running && write,
      };
    }
    if (isRejection(error)) {
      const outcome =
        error.code === "rate_limited"
          ? "limited"
          : error.code === "forbidden" || error.code === "unauthenticated"
            ? "denied"
            : "rejected";
      return refused(outcome, replyError(error));
    }
    log.error("tool.failed", { error });
    const uncertain = running && write;
    const reply = replyError(error);
    return {
      ...refused("failed", uncertain ? { ...reply, hint: UNCERTAIN_HINT } : reply),
      uncertain,
    };
  };

  const attempt = async (): Promise<Settled> => {
    const caller = await within(signal, () => host.caller());
    const subject: ToolCallSubject = {
      tool: tool?.manifest.name ?? null,
      effect: tool?.manifest.effect ?? null,
      userId: caller.actor.userId,
      workspaceId: caller.actor.workspaceId,
      grantId: caller.grantId,
    };
    const turn = await within(signal, () =>
      host.takeTurn({
        caller,
        tool: subject.tool,
        perMinute: tool?.manifest.limits.perMinute ?? null,
      }),
    );
    if (!turn.granted) {
      try {
        await within(signal, () => host.journal.limited(subject));
      } catch (error) {
        // Nothing was done and no data comes out: the rejection holds all the same, and the lack
        // stays in the log.
        log.error("tool.not_recorded", { error, outcome: "limited" });
      }
      throw toolError("rate_limited", "Too many calls", {
        reason: "too_many_calls",
        hint: "Wait before calling again.",
        retryAfterSeconds: turn.retryAfterSeconds,
      });
    }

    const input = call.input === undefined ? {} : call.input;
    const inputText = JSON.stringify(input) ?? "null";
    const start = { callId, ...subject, inputFingerprint: host.fingerprint(inputText) };
    await within(signal, () => host.journal.start(start));
    recorded = true;

    if (!tool) {
      const names = registry.offered(caller).map((offered) => offered.name);
      throw toolError("not_found", "There is no tool with that name", {
        reason: "unknown_tool",
        hint: "List the tools again and use one of their names.",
        suggestions: closestNames(call.name, names),
      });
    }
    const { manifest } = tool;
    if (!scopeAllows(caller.scope, manifest.effect)) {
      throw toolError("forbidden", "This authorization does not include that kind of tool", {
        reason: "missing_scope",
        hint: "Ask the person to authorize this agent with a wider scope.",
      });
    }
    const missing = missingPermission(caller.actor, manifest);
    if (missing !== null) {
      throw toolError("forbidden", `This person does not have the permission ${missing}`, {
        reason: "missing_permission",
        hint: "Tell the person. Someone who manages members can grant it.",
      });
    }
    const parsed = parseInput(tool, input, jsonBytes(inputText));
    const run = registry[RUNNER](manifest.name);
    if (!run) throw new Error(`The registry has no runner for "${manifest.name}"`);
    running = true;
    const result = await within(signal, () =>
      run(parsed, {
        actor: caller.actor,
        services: host.services,
        signal,
        maxItems: manifest.limits.maxItems,
        callId,
      }),
    );
    let ready: Settled;
    try {
      ready = settle(tool, result);
    } catch (error) {
      // The write is already done: that the response does not fit does not undo it, and it has to
      // be said.
      if (write && isRejection(error)) throw badResult(error.message);
      throw error;
    }
    const hold = await within(signal, async () => host.holdReply?.(caller) ?? null);
    if (hold === null) return ready;
    // What was read is recorded; what comes out is the reason. A write is already done: it is said.
    return {
      ...ready,
      ...refused("withheld", {
        code: "forbidden",
        reason: hold.reason,
        message: hold.message,
        hint: write ? `${hold.hint} ${UNCERTAIN_HINT}` : hold.hint,
      }),
      screen: null,
      uncertain: write,
    };
  };

  let settled: Settled;
  try {
    settled = await attempt();
  } catch (error) {
    settled = failed(error);
  } finally {
    limit.release();
  }

  if (recorded) {
    const end: ToolCallEnd = {
      callId,
      outcome: settled.outcome,
      reason: settled.reason,
      durationMs: Math.round(performance.now() - started),
      replyBytes: jsonBytes(settled.reply),
      rows: settled.rows ?? 0,
      cut: settled.cut ?? false,
      sources: settled.sources ?? [],
      uncertain: settled.uncertain ?? false,
    };
    const finish = deadline(FINISH_TIMEOUT_MS);
    try {
      await within(finish.signal, () => host.journal.finish(end));
    } catch (error) {
      log.error("tool.not_recorded", { error, outcome: end.outcome });
      // Without a note no data comes out. A rejection carries none: it comes out all the same.
      if (settled.outcome === "ok") {
        settled = refused("failed", {
          ...replyError(null),
          ...(write ? { hint: UNCERTAIN_HINT } : {}),
        });
      }
    } finally {
      finish.release();
    }
  }
  return {
    callId,
    reply: JSON.parse(settled.reply) as ToolReply,
    text: settled.reply,
    screen: settled.screen ?? null,
  };
}
