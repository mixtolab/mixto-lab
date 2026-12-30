import type { AgentUseRow } from "@mixto/db";
import { TOOL_EFFECTS, TOOL_SCOPES } from "@mixto/tools";
import { describe, expect, it } from "vitest";
import { agentReach, daysLeft, draftsMade, LEVEL_EFFECT, REACH_LEVELS } from "./agent-reach";

const AT = new Date("2026-12-30T15:00:00Z");
const row = (change: Partial<AgentUseRow>): AgentUseRow => ({
  grantId: "one",
  tool: "list_pages",
  effect: "read_structure",
  calls: 1,
  succeeded: 1,
  rows: 0,
  firstAt: AT,
  ...change,
});

describe("how far an agent went", () => {
  it("has a level for each scope and each effect a tool can declare", () => {
    expect([...REACH_LEVELS]).toEqual([...TOOL_SCOPES]);
    expect(REACH_LEVELS.map((level) => LEVEL_EFFECT[level])).toEqual([...TOOL_EFFECTS]);
  });

  it("adds up its own calls by level, with the most used tool first", () => {
    const reach = agentReach({ id: "one", scope: "drafts" }, [
      row({ calls: 2, firstAt: new Date(AT.getTime() + 1000) }),
      row({ tool: "describe_space", calls: 5 }),
      row({ tool: "query_dataset", effect: "read_data", calls: 3, succeeded: 2, rows: 90 }),
      row({ grantId: "two", calls: 100 }),
    ]);
    expect(reach.calls).toBe(10);
    expect(reach.firstTool).toBe("describe_space");
    expect(reach.levels.map(({ allowed, calls, rows }) => [allowed, calls, rows])).toEqual([
      [true, 7, 0],
      [true, 3, 90],
      [true, 0, 0],
    ]);
    expect(reach.levels[0]?.tools).toEqual([
      { tool: "describe_space", calls: 5 },
      { tool: "list_pages", calls: 2 },
    ]);
  });

  it("what was refused beyond its reach is not something it reached", () => {
    const reach = agentReach({ id: "one", scope: "structure" }, [
      row({ tool: "create_page", effect: "write_draft", succeeded: 0 }),
    ]);
    expect(reach.levels.map((one) => one.allowed)).toEqual([true, false, false]);
    expect(reach.calls).toBe(1);
  });

  it("a key without calls has no first tool, and one that named a wrong tool does", () => {
    const key = { id: "one", scope: "data" } as const;
    expect(agentReach(key, []).firstTool).toBeUndefined();
    expect(agentReach(key, [row({ tool: null, effect: null })]).firstTool).toBeNull();
  });

  it("counts the drafts that were made, not the changes nor the failed ones", () => {
    expect(
      draftsMade([
        row({ tool: "create_page", calls: 3, succeeded: 2 }),
        row({ tool: "create_page", grantId: null, calls: 1, succeeded: 1 }),
        row({ tool: "change_page", calls: 9, succeeded: 9 }),
      ]),
    ).toBe(3);
  });

  it("says the days left only when they are few", () => {
    const inDays = (days: number) => new Date(AT.getTime() + days * 86_400_000);
    expect(daysLeft(inDays(5.2), AT)).toBe(6);
    expect(daysLeft(inDays(14), AT)).toBe(14);
    expect(daysLeft(inDays(14.1), AT)).toBeNull();
    expect(daysLeft(inDays(-1), AT)).toBe(0);
  });
});
