/** The list of agents with their reach (ADR 0318), as the server's HTML. */
import type { AgentUseRow } from "@mixto/db";
import type { ToolScope } from "@mixto/tools";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { agentReach } from "@/lib/agent-reach";
import { appFormat } from "@/lib/format";
import en from "../../../../../../messages/en.json";
import { AgentTable } from "./agent-table";

const NOW = new Date("2026-12-30T15:00:00Z");
const DAY = 86_400_000;

function agent(scope: ToolScope, use: Partial<AgentUseRow>[], days = 90) {
  const key = {
    id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
    userId: "u",
    name: "Monday report",
    scope,
    ending: "abcd",
    status: "active",
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + days * DAY),
    lastUsedAt: use.length > 0 ? new Date(NOW.getTime() - 2 * 3_600_000) : null,
    revokedAt: null,
    userName: "Ana",
    userEmail: "ana@ejemplo.test",
  } as const;
  const rows = use.map((row) => ({
    grantId: key.id,
    tool: "list_pages",
    effect: "read_structure",
    calls: 1,
    succeeded: 1,
    rows: 0,
    firstAt: NOW,
    ...row,
  }));
  return { key, reach: agentReach(key, rows) };
}

const render = (
  rows: ReturnType<typeof agent>[],
  change: Partial<ComponentProps<typeof AgentTable>> = {},
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <AgentTable
        rows={rows}
        base="/w/x/settings/agents"
        query={{}}
        selectedId={null}
        enabled
        toolTitle={(tool) => tool}
        format={appFormat({ locale: "en", timeZone: "UTC" }, (reason) => reason)}
        now={NOW}
        detail={null}
        footer={null}
        {...change}
      />
    </NextIntlClientProvider>,
  );

const parts = (html: string) =>
  [...html.matchAll(/aria-label="Monday report, ([^"]*)"/g)].map((m) => m[1]);

describe("the list of agents", () => {
  it("fills what was used, says what was not and draws how far the key goes", () => {
    const html = render([agent("drafts", [{ calls: 8 }, { effect: "write_draft", succeeded: 1 }])]);
    expect(parts(html)).toEqual([
      "See what there is: 8 calls. Show only that",
      "Build pages: 1 change. Show only that",
    ]);
    expect(html).toContain('data-reach="drafts"');
    expect(html.match(/not used/g)).toHaveLength(1);
    expect(html).toContain("2 hours ago");
  });

  it("what the key does not reach is not there, even if the agent tried", () => {
    const html = render([agent("structure", [{ effect: "write_draft", succeeded: 0 }])]);
    expect(parts(html)).toEqual([]);
    expect(html.match(/not used/g)).toHaveLength(1);
  });

  it("a draft that failed is a call, not a change", () => {
    const html = render([agent("drafts", [{ effect: "write_draft", calls: 2, succeeded: 0 }])]);
    expect(parts(html)).toEqual(["Build pages: 2 calls. Show only that"]);
  });

  it("a key never used and about to end says both", () => {
    const html = render([agent("data", [], 6)]);
    expect(html).toContain("never");
    expect(html).toContain("expires in 6 days");
  });

  it("the part being looked at takes back to everything", () => {
    const one = agent("data", [{ calls: 3 }]);
    const html = render([one], { query: { grantId: one.key.id, level: "structure" } });
    expect(parts(html)).toEqual(["See what there is: 3 calls. Show everything"]);
    expect(html).toContain(`href="/w/x/settings/agents?agent=${one.key.id}"`);
  });

  it("without keys that work, it says so", () => {
    expect(render([])).toContain(en.settings.agents.table.empty);
  });
});

describe("the calls the list refused", () => {
  it("counts those beyond the reach, so the agent does not read as never used", () => {
    const html = render([
      agent("structure", [
        { tool: "query_dataset", effect: "read_data", calls: 3, succeeded: 0 },
        { tool: null, effect: null, calls: 2, succeeded: 0 },
      ]),
    ]);
    expect(html).toContain("5 refused");
  });

  it("counts one", () => {
    const html = render([agent("data", [{ effect: "write_draft", succeeded: 0 }])]);
    expect(html).toContain("1 refused");
  });

  it("says nothing of an agent whose calls are all in its reach, or that made none", () => {
    expect(render([agent("drafts", [{ calls: 8 }])])).not.toContain("refused");
    expect(render([agent("data", [])])).not.toContain("refused");
  });
});
