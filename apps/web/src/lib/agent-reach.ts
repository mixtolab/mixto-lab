/**
 * How far each key of an agent may go and how far it went (ADR 0318): the three levels a person
 * gives, with what the agent did in each one. It is what the agents screen draws; it reads nothing.
 */
import type { AgentUseRow } from "@mixto/db";
import type { ToolEffect, ToolScope } from "@mixto/tools";

/** From the narrowest to the widest: each one includes the previous one. */
export const REACH_LEVELS = ["structure", "data", "drafts"] as const satisfies readonly ToolScope[];

/** What a level adds to the previous one, as the note of each call says it. */
export const LEVEL_EFFECT = {
  structure: "read_structure",
  data: "read_data",
  drafts: "write_draft",
} as const satisfies Record<ToolScope, ToolEffect>;

/** The tool that starts a page: the drafts of the headline are the ones it made. */
const NEW_DRAFT_TOOL = "create_page";

/** With this many days left or fewer, the screen says when a key stops working. */
const ENDS_SOON_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface LevelUse {
  level: ToolScope;
  /** The key reaches this level. What it does not reach was refused, and is only in the list. */
  allowed: boolean;
  calls: number;
  /** Those that ended well: in `drafts`, the changes that were made. */
  succeeded: number;
  rows: number;
  /** Which tools and how many times, from the most used. */
  tools: { tool: string; calls: number }[];
}

export interface AgentReach {
  levels: LevelUse[];
  /** All its calls, also those of a tool that does not exist. */
  calls: number;
  /** Those no level of the track counts: beyond what the key reaches, or of no tool. All refused. */
  outside: number;
  /** The tool of its first call; undefined if it has made none. */
  firstTool: string | null | undefined;
}

/** What one key did, by level. */
export function agentReach(
  key: { id: string; scope: ToolScope },
  use: readonly AgentUseRow[],
): AgentReach {
  const own = use.filter((row) => row.grantId === key.id);
  const sum = (rows: readonly AgentUseRow[], of: "calls" | "succeeded" | "rows") =>
    rows.reduce((total, row) => total + row[of], 0);
  const limit = REACH_LEVELS.indexOf(key.scope);
  const first = own.reduce<AgentUseRow | undefined>(
    (found, row) => (found && found.firstAt <= row.firstAt ? found : row),
    undefined,
  );
  const levels = REACH_LEVELS.map((level, index): LevelUse => {
    const rows = own.filter((row) => row.effect === LEVEL_EFFECT[level]);
    return {
      level,
      allowed: index <= limit,
      calls: sum(rows, "calls"),
      succeeded: sum(rows, "succeeded"),
      rows: sum(rows, "rows"),
      tools: rows
        .flatMap((row) => (row.tool === null ? [] : [{ tool: row.tool, calls: row.calls }]))
        .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)),
    };
  });
  const calls = sum(own, "calls");
  const drawn = levels.reduce((total, one) => total + (one.allowed ? one.calls : 0), 0);
  return { calls, outside: calls - drawn, firstTool: first?.tool, levels };
}

/** The drafts agents started, of every key: also of those that no longer get in. */
export const draftsMade = (use: readonly AgentUseRow[]): number =>
  use.reduce((total, row) => (row.tool === NEW_DRAFT_TOOL ? total + row.succeeded : total), 0);

/** The whole days a key has left, if they are few; null if there is time. */
export function daysLeft(expiresAt: Date, now: Date): number | null {
  const days = Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);
  return days <= ENDS_SOON_DAYS ? Math.max(days, 0) : null;
}
