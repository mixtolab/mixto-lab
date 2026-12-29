/** A model that says what it was told to (F5a, task 57): tests spend nothing and never vary. */
import type { AnalystEngine, EngineRequest } from "./engine";

export interface ScriptedEngine extends AnalystEngine {
  /** What was asked, in order: exactly what would have left the installation. */
  readonly requests: EngineRequest[];
}

export function scriptedEngine(
  ...replies: (string | ((request: EngineRequest) => string))[]
): ScriptedEngine {
  const requests: EngineRequest[] = [];
  return {
    requests,
    async complete(request) {
      const next = replies[Math.min(requests.length, replies.length - 1)] ?? "";
      requests.push(request);
      return {
        text: typeof next === "string" ? next : next(request),
        complete: true,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
      };
    },
  };
}
