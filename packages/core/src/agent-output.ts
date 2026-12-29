/**
 * What an agent can receive from a connection's data (ADR 0271). Whoever administers the connection
 * chooses it; without a choice, the level that the installation sets applies.
 *
 * It does not depend on who authorized the agent: a person can see the rows in the app and their
 * agent cannot. The query engine applies it on every run that an agent asks for, not each tool.
 */

/** From the most closed to the most open. */
export const AGENT_OUTPUT_LEVELS = [
  /** Names, columns and types. No values. */
  "structure",
  /** Also, figures that come from putting rows together, under the `AgentSummaryRule` rule. */
  "aggregates",
  /** Also, rows, with the sensitive columns empty. */
  "rows",
] as const;
export type AgentOutputLevel = (typeof AGENT_OUTPUT_LEVELS)[number];

/**
 * Which columns it receives the lowest and highest value of, which are the value of one row. From
 * fewer to more.
 */
export const AGENT_EXTREMES = ["none", "ranges", "all"] as const;
export type AgentExtremes = (typeof AGENT_EXTREMES)[number];

/**
 * With "summarized figures only", what counts as summarized. Whoever administers the connection
 * chooses it.
 */
export interface AgentSummaryRule {
  /** How many rows there have to be behind a figure to hand it over. With 1, any. */
  readonly minRows: number;
  /** `ranges`: only of numbers, dates and times. */
  readonly extremes: AgentExtremes;
}

/** What a connection starts with, until someone chooses something else on its screen. */
export const AGENT_SUMMARY_INITIAL: AgentSummaryRule = { minRows: 2, extremes: "ranges" };

/** What a connection chose, with the level already resolved. */
export interface AgentOutputPolicy extends AgentSummaryRule {
  readonly level: AgentOutputLevel;
}

/** What a run is going to hand to an agent. */
export type AgentAnswer =
  | { readonly kind: "rows" }
  | ({ readonly kind: "aggregates" } & AgentSummaryRule);

/** Whether what was chosen is enough to hand that over. */
export function agentOutputCovers(policy: AgentOutputPolicy, answer: AgentAnswer): boolean {
  if (policy.level === "rows") return true;
  if (policy.level === "structure" || answer.kind === "rows") return false;
  return (
    answer.minRows >= policy.minRows &&
    AGENT_EXTREMES.indexOf(answer.extremes) <= AGENT_EXTREMES.indexOf(policy.extremes)
  );
}
