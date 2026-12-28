import { describe, expect, it } from "vitest";
import {
  AGENT_EXTREMES,
  AGENT_OUTPUT_LEVELS,
  AGENT_SUMMARY_INITIAL,
  type AgentAnswer,
  agentOutputCovers,
} from "./agent-output";

const summary = { kind: "aggregates", ...AGENT_SUMMARY_INITIAL } as const;

describe("lo que cubre el nivel de una conexión", () => {
  it("cada nivel cubre lo suyo y lo que está más cerrado", () => {
    const covers = (answer: AgentAnswer) =>
      AGENT_OUTPUT_LEVELS.filter((level) =>
        agentOutputCovers({ level, ...AGENT_SUMMARY_INITIAL }, answer),
      );
    expect(covers(summary)).toEqual(["aggregates", "rows"]);
    expect(covers({ kind: "rows" })).toEqual(["rows"]);
  });

  it("una cifra armada con una regla más floja que la elegida no se cubre", () => {
    const policy = { level: "aggregates", minRows: 5, extremes: "ranges" } as const;
    const minimums = [1, 4, 5, 6].filter((minRows) =>
      agentOutputCovers(policy, { ...summary, minRows }),
    );
    expect(minimums).toEqual([5, 6]);
    const extremes = AGENT_EXTREMES.filter((each) =>
      agentOutputCovers(policy, { ...summary, minRows: 5, extremes: each }),
    );
    expect(extremes).toEqual(["none", "ranges"]);
  });
});
