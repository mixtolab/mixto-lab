/**
 * The contract of the analyst's engine (ADR 0300): one request, one written reply. Nothing here
 * knows which library or provider answers; only `pi-engine.ts` does.
 */

/** The providers the installation can talk to. */
export const ENGINE_PROVIDERS = ["anthropic", "openai", "google"] as const;
export type EngineProvider = (typeof ENGINE_PROVIDERS)[number];

export interface EngineChoice {
  readonly provider: EngineProvider;
  readonly model: string;
  /** The workspace's own key. There is no fallback: without it nothing is sent. */
  readonly apiKey: string;
}

export interface EngineRequest {
  /** The rules the model follows. */
  readonly instructions: string;
  /** What it is asked, with the data it may use. */
  readonly message: string;
  readonly signal?: AbortSignal | undefined;
}

export interface EngineUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** In the provider's billing currency (US dollars), as its price list says; `null` if unknown. */
  readonly costUsd: number | null;
}

export interface EngineReply {
  readonly text: string;
  /** False when the model ran out of room: the text stops anywhere, also inside a figure. */
  readonly complete: boolean;
  readonly usage: EngineUsage;
}

export interface AnalystEngine {
  complete(request: EngineRequest): Promise<EngineReply>;
}

/**
 * Why there is no reply. The provider's own message is never passed on: it can repeat what was
 * sent.
 */
export type EngineFailure = "key_rejected" | "rate_limited" | "unavailable";

export class EngineError extends Error {
  constructor(readonly failure: EngineFailure) {
    super(`The model did not answer: ${failure}`);
    this.name = "EngineError";
  }
}

export interface EngineModel {
  readonly id: string;
  readonly name: string;
}

export interface EngineCatalog {
  readonly id: EngineProvider;
  readonly name: string;
  readonly models: readonly EngineModel[];
}
