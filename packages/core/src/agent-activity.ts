/**
 * Switch, limits and activity of the agents that come in through the door (F2b task 12, ADR 0281).
 * The figures here are the factory values: each workspace can set its own.
 */

/** Calls that one grant can make in a 24-hour window. Proposed, not requested. */
export const AGENT_CALLS_PER_DAY_DEFAULT = 5000;
/** The highest cap that can be set. Without a maximum, the limit would limit nothing. */
export const AGENT_CALLS_PER_DAY_MAX = 1_000_000;
/** Days that call activity is kept. Proposed, not requested. */
export const AGENT_CALL_RETENTION_DAYS_DEFAULT = 90;
/** The longest period that can be set. */
export const AGENT_CALL_RETENTION_DAYS_MAX = 3650;
/** The window of the daily cap. */
export const AGENT_CALLS_WINDOW_MS = 24 * 60 * 60_000;

/** How a recorded call ended. It is the list of `@mixto/tools`, copied by hand. */
export const AGENT_CALL_OUTCOMES = [
  "ok",
  "denied",
  "limited",
  "rejected",
  "interrupted",
  "withheld",
  "failed",
] as const;
export type AgentCallOutcome = (typeof AGENT_CALL_OUTCOMES)[number];

/** Why a call was stopped without being made (`agents_off`: the workspace switch was off). */
export const AGENT_LIMIT_REASONS = ["per_minute", "per_day", "agents_off"] as const;
export type AgentLimitReason = (typeof AGENT_LIMIT_REASONS)[number];

/** What is kept for a workspace. Without a row, the door is off and the factory figures apply. */
export interface AgentSettings {
  readonly enabled: boolean;
  /** Null: `AGENT_CALLS_PER_DAY_DEFAULT` applies. */
  readonly callsPerDay: number | null;
  /** Days that activity is kept. Null: `AGENT_CALL_RETENTION_DAYS_DEFAULT` applies. */
  readonly retentionDays: number | null;
}

export const AGENT_SETTINGS_OFF: AgentSettings = Object.freeze({
  enabled: false,
  callsPerDay: null,
  retentionDays: null,
});

export const effectiveCallsPerDay = (settings: AgentSettings): number =>
  settings.callsPerDay ?? AGENT_CALLS_PER_DAY_DEFAULT;

export const effectiveRetentionDays = (settings: AgentSettings): number =>
  settings.retentionDays ?? AGENT_CALL_RETENTION_DAYS_DEFAULT;
