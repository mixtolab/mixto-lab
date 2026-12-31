/** Why a call did not go well, in words and in the language of whoever looks (ADR 0318). */
import type { AgentCallRow } from "@mixto/db";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { appFormat } from "@/lib/format";
import en from "../../../../../../messages/en.json";
import es from "../../../../../../messages/es.json";
import { AgentDetail } from "./agent-detail";

const call = (id: string, reason: string): AgentCallRow => ({
  id,
  startedAt: new Date("2026-12-30T15:00:00Z"),
  finishedAt: new Date("2026-12-30T15:00:01Z"),
  userId: "u",
  grantId: "g",
  grantName: "Monday report",
  userName: "Ana",
  userEmail: "ana@ejemplo.test",
  tool: "query_dataset",
  effect: "read_data",
  outcome: "denied",
  reason,
  durationMs: 1,
  replyBytes: 1,
  rows: 0,
  cut: false,
  uncertain: false,
  sources: [],
});

const render = (locale: "en" | "es", reasons: string[]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : es}>
      <AgentDetail
        agent={{ id: "g", name: "Monday report", key: null }}
        page={{ rows: reasons.map((reason, at) => call(String(at), reason)), next: null }}
        held={[]}
        query={{}}
        base="/w/x/settings/agents"
        agentsOffReason="agents_off"
        revoke={null}
        toolTitle={(tool) => tool}
        format={appFormat({ locale, timeZone: "UTC" }, (reason) => reason)}
      />
    </NextIntlClientProvider>,
  );

describe("the reason of a refused call", () => {
  it.each([
    ["en", "Not allowed · The key does not reach that far"],
    ["es", "Sin permiso · La clave no llega a tanto"],
  ] as const)("is written in words in %s", (locale, words) => {
    const html = render(locale, ["missing_scope"]);
    expect(html).toContain(words);
    expect(html).not.toContain("missing_scope");
  });

  it("stays as its code when it has no words yet", () => {
    expect(render("en", ["brand_new_reason"])).toContain("Not allowed · brand_new_reason");
  });
});
