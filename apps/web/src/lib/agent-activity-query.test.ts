import { describe, expect, it } from "vitest";
import { agentActivityHref, parseAgentActivityQuery } from "./agent-activity-query";

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

describe("los filtros de la actividad de los agentes", () => {
  it("lee la autorización, el resultado y el cursor", () => {
    const after = { at: "2026-12-28T10:00:00.123456Z", id: ID };
    const query = parseAgentActivityQuery({
      grant: ID,
      outcome: "failed",
      after: `${after.at}_${after.id}`,
    });
    expect(query).toEqual({ grantId: ID, outcome: "failed", after });
    expect(parseAgentActivityQuery({ outcome: "unfinished" })).toEqual({ outcome: "unfinished" });
  });

  it("ignora lo que no es válido y avisa del cursor roto", () => {
    expect(parseAgentActivityQuery({ grant: "no", outcome: "otro" })).toEqual({});
    expect(parseAgentActivityQuery({ after: "roto" })).toEqual({ staleCursor: true });
  });

  it("escribe de vuelta los mismos filtros", () => {
    const after = { at: "2026-12-28T10:00:00.123456Z", id: ID };
    const href = agentActivityHref("/w/x/settings/agents", { grantId: ID, outcome: "ok", after });
    expect(
      parseAgentActivityQuery(Object.fromEntries(new URL(href, "http://a").searchParams)),
    ).toEqual({
      grantId: ID,
      outcome: "ok",
      after,
    });
  });
});
