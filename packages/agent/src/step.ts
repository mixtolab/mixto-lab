/**
 * One step of the builder (ADR 0381): the conversation so far and the tools go in, and one reply of
 * the model comes out, with the calls it asks for. Running the calls, asking the person and
 * continuing belong to whoever holds the loop. Like `engine.ts`, nothing here knows which library
 * or provider answers.
 */
import type { EngineUsage } from "./engine";

export interface StepTool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of an object. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface StepCall {
  readonly id: string;
  readonly name: string;
  /** A JSON object. It is **not** checked against the schema of the tool: `runTool` does that. */
  readonly input: Readonly<Record<string, unknown>>;
}

export type StepMessage =
  | { readonly role: "user"; readonly text: string }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly calls: readonly StepCall[];
      /** `StepReply.replay` of that reply, as it arrived. */
      readonly replay?: string | undefined;
    }
  | {
      readonly role: "tool";
      readonly callId: string;
      readonly name: string;
      readonly text: string;
      readonly failed: boolean;
    };

export interface StepRequest {
  readonly instructions: string;
  readonly messages: readonly StepMessage[];
  readonly tools: readonly StepTool[];
  /** Never more than the adapter's own ceiling, nor than the model's. */
  readonly maxOutputTokens?: number | undefined;
  /** For the whole step, from the request to the last byte of the reply. */
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The visible text as it arrives. Reasoning and the input of the calls never come this way. */
  readonly onText?: ((delta: string) => void) | undefined;
}

/** Why no call of a reply can be run. */
export type StepRejection =
  /** A tool that was not offered. */
  | "unknown_tool"
  /** Two calls with one id, or a call without one: their results could not be told apart. */
  | "duplicate_id"
  /** The input of a call is not a JSON object. */
  | "bad_input"
  /** The reply stopped before its calls were whole, or did not stop to ask for them. */
  | "incomplete";

interface StepReplyBase {
  readonly text: string;
  /** Known also for a rejected reply: it was paid for. */
  readonly usage: EngineUsage;
}

export type StepReply = StepReplyBase &
  (
    | {
        /** `done`: the model finished. `length`: it ran out of room and the text stops anywhere. */
        readonly stop: "done" | "length";
        readonly replay: string;
      }
    | {
        readonly stop: "tools";
        readonly calls: readonly StepCall[];
        /**
         * What the provider needs to receive back with this reply, such as the signature of its
         * reasoning. Opaque, may hold reasoning: store it sealed and never log it. It is only used
         * while the text and the calls of its message are still the ones it came with.
         */
        readonly replay: string;
      }
    /** None of its calls is handed over, also not the ones that were fine. */
    | { readonly stop: "rejected"; readonly reason: StepRejection }
  );

export interface BuilderEngine {
  /**
   * One request to the model, sent once: no retry is made here. It fails with `EngineError` when
   * there is no reply, also when it is cancelled or out of time, and then what it cost is unknown.
   */
  step(request: StepRequest): Promise<StepReply>;
}
