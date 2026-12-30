import { describe, expect, it } from "vitest";
import { agentActivityHref, parseAgentActivityQuery } from "./agent-activity-query";

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const AFTER = { at: "2026-12-28T10:00:00.123456Z", id: ID };

describe("what the agents screen shows, in its address", () => {
  it("reads the agent, the level and the cursor", () => {
    expect(
      parseAgentActivityQuery({ agent: ID, level: "data", after: `${AFTER.at}_${AFTER.id}` }),
    ).toEqual({ grantId: ID, level: "data", after: AFTER });
  });

  it("ignores what is not valid and warns of a broken cursor", () => {
    expect(parseAgentActivityQuery({ agent: "no", level: "data" })).toEqual({});
    expect(parseAgentActivityQuery({ agent: ID, level: "all" })).toEqual({ grantId: ID });
    expect(parseAgentActivityQuery({ agent: [ID, ID] })).toEqual({});
    expect(parseAgentActivityQuery({ agent: ID, after: "broken" })).toEqual({
      grantId: ID,
      staleCursor: true,
    });
  });

  it("a level or a cursor without an agent say nothing", () => {
    expect(parseAgentActivityQuery({ level: "data", after: "broken" })).toEqual({});
  });

  it("connecting comes first, also on the way back from the provider", () => {
    expect(parseAgentActivityQuery({ connect: "1", reauth: "failed", agent: ID })).toEqual({
      connect: true,
    });
  });

  it("writes back the same", () => {
    for (const query of [
      {},
      { connect: true } as const,
      { grantId: ID },
      { grantId: ID, level: "drafts", after: AFTER } as const,
    ]) {
      const { searchParams } = new URL(agentActivityHref("/w/x", query), "http://a");
      expect(parseAgentActivityQuery(Object.fromEntries(searchParams))).toEqual(query);
    }
  });
});
