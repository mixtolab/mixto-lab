import {
  AGENT_CALL_RETENTION_DAYS_DEFAULT,
  AGENT_CALL_RETENTION_DAYS_MAX,
  AGENT_CALLS_PER_DAY_DEFAULT,
  AGENT_CALLS_PER_DAY_MAX,
  effectiveCallsPerDay,
  effectiveRetentionDays,
} from "@mixto/core";
import { cn } from "@mixto/ui";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { IdentifyPanel } from "@/components/identify-panel";
import { SettingsSection } from "@/components/settings/section";
import { agentActivityHref, parseAgentActivityQuery } from "@/lib/agent-activity-query";
import { agentReach, daysLeft, draftsMade, LEVEL_EFFECT } from "@/lib/agent-reach";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { readAgentCalls, readAgentUse } from "@/server/agent-activity";
import { AGENTS_OFF_REASON } from "@/server/agent-door/host";
import { getToolRegistry } from "@/server/agent-door/registry";
import { AGENT_KEY_TERMS, agentDoorUrl } from "@/server/agent-settings";
import { getPresentedSession } from "@/server/auth";
import { identificationOptions, identifiedRecently } from "@/server/auth/account";
import { AGENT_KEY_DEFAULT_DAYS, listWorkspaceAgentGrants } from "@/server/auth/agent-grants";
import { getOidc } from "@/server/auth/instance";
import { OIDC_START_PATH } from "@/server/auth/paths";
import { REAUTH_WINDOW_MS } from "@/server/auth/policy";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import {
  createAgentKeyAction,
  identifyForAgentKeysAction,
  revokeAgentKeyAction,
  setAgentLimitAction,
  setAgentsEnabledAction,
} from "../actions";
import { AgentDetail, type DetailAgent } from "./agent-detail";
import { AgentTable } from "./agent-table";
import { AgentsBoard } from "./agents-board";
import { LimitField } from "./limit-field";
import { RevokeKey } from "./revoke-key";

/**
 * Agents: who can get in, how far and what each one did (ADR 0318), over the switch, the caps and
 * the activity (ADR 0281) and the keys (ADR 0317). It asks for `agent.configure`. It never shows
 * what an agent sent or the values it read.
 */
export default async function AgentsSettings({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const [ctx, t, raw] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.agents"),
    searchParams,
  ]);
  if (!ctx.allowed("agent.configure")) return <Forbidden ctx={ctx} permission="agent.configure" />;
  const query = parseAgentActivityQuery(raw);
  const db = getDb();
  const workspaceId = ctx.workspace.id;
  const base = workspaceHref(ctx.workspace.slug, "/settings/agents");
  const oidc = getOidc();
  const [format, view, keys, presented, can, locale] = await Promise.all([
    getAppFormat(ctx.workspace),
    readAgentUse(db, ctx.actor, workspaceId),
    listWorkspaceAgentGrants(db, ctx.actor, workspaceId),
    getPresentedSession(),
    identificationOptions(db, ctx.viewer.id, oidc !== null),
    getLocale(),
  ]);
  const { settings, days, use, limited } = view;
  const now = new Date();
  // From the manifest of each tool. One that is no longer installed keeps only its internal name.
  const titles = new Map(
    getToolRegistry()
      .list()
      .map((tool) => [tool.name, tool.title[locale]]),
  );
  const toolTitle = (name: string) => titles.get(name) ?? name;

  const live = keys
    .filter((key) => key.status === "active")
    .map((key) => ({ key, reach: agentReach(key, use) }));
  const known = new Set(keys.map((key) => key.id));
  // The activity outlives the key: one already deleted is still there with what it did.
  const deleted = new Map(
    view.grants.filter((grant) => !known.has(grant.id)).map((grant) => [grant.id, grant.name]),
  );
  const ended: DetailAgent[] = [
    ...keys
      .filter((key) => key.status !== "active")
      .map((key) => ({ id: key.id, name: key.name, key })),
    ...[...deleted].map(([id, name]) => ({ id, name, key: null })),
  ];
  const agents: DetailAgent[] = [
    ...live.map(({ key }) => ({ id: key.id, name: key.name, key })),
    ...ended,
  ];
  const asked = agents.find((agent) => agent.id === query.grantId);
  // An address with an agent that is not of this workspace is the screen without any chosen.
  const shown = asked ? query : query.connect ? query : {};
  const calls = asked
    ? await readAgentCalls(db, ctx.actor, workspaceId, {
        filter: {
          grantId: asked.id,
          ...(shown.level ? { effect: LEVEL_EFFECT[shown.level] } : {}),
        },
        ...(shown.after ? { after: shown.after } : {}),
      })
    : null;
  // The gate is `createAgentKey`: this only chooses what to show.
  const identified =
    presented !== null &&
    (await identifiedRecently(db, {
      userId: presented.current.user.id,
      sessionId: presented.current.session.id,
      sessionToken: presented.token,
    }));

  const soonest = live
    .map(({ key }) => ({ name: key.name, left: daysLeft(key.expiresAt, now) }))
    .reduce<{ name: string; left: number } | null>(
      (found, { name, left }) =>
        left !== null && (found === null || left < found.left) ? { name, left } : found,
      null,
    );
  const headline =
    agents.length === 0
      ? t("headlineNone")
      : settings.enabled
        ? t("headline", { agents: live.length, days, drafts: draftsMade(use) })
        : t("headlineOff");
  const note =
    agents.length === 0
      ? null
      : !settings.enabled
        ? live.length > 0
          ? t("noteOff")
          : null
        : soonest
          ? t.rich("noteEnds", {
              name: soonest.name,
              days: soonest.left,
              isolate: (chunks) => <bdi>{chunks}</bdi>,
            })
          : t("noteDrafts");

  const detail =
    asked && calls ? (
      <AgentDetail
        key={asked.id}
        agent={asked}
        page={calls}
        held={limited.filter((row) => row.subjectId === asked.id)}
        query={shown}
        base={base}
        agentsOffReason={AGENTS_OFF_REASON}
        revoke={
          asked.key?.status === "active" ? (
            <RevokeKey
              grantId={asked.id}
              name={asked.name}
              action={revokeAgentKeyAction.bind(null, ctx.workspace.slug)}
            />
          ) : null
        }
        toolTitle={toolTitle}
        format={format}
      />
    ) : null;
  const askedEnded = asked !== undefined && ended.includes(asked);

  const footer = (
    <>
      <p className="px-4 py-2.5 text-caption text-muted-foreground">
        {t.rich("table.limits", {
          days,
          calls: () => (
            <LimitField
              what={t("table.callsPerDay")}
              value={settings.callsPerDay}
              shown={format.number(effectiveCallsPerDay(settings))}
              hint={t("table.limitHint", {
                max: format.number(AGENT_CALLS_PER_DAY_MAX),
                count: format.number(AGENT_CALLS_PER_DAY_DEFAULT),
              })}
              save={setAgentLimitAction.bind(null, ctx.workspace.slug, "callsPerDay")}
            />
          ),
          retention: () => (
            <LimitField
              what={t("table.retentionDays")}
              value={settings.retentionDays}
              shown={format.number(effectiveRetentionDays(settings))}
              hint={t("table.limitHint", {
                max: format.number(AGENT_CALL_RETENTION_DAYS_MAX),
                count: format.number(AGENT_CALL_RETENTION_DAYS_DEFAULT),
              })}
              save={setAgentLimitAction.bind(null, ctx.workspace.slug, "retentionDays")}
            />
          ),
        })}
      </p>
      {ended.length > 0 ? (
        <details open={askedEnded} className="border-t">
          <summary className="cursor-pointer px-4 py-2.5 text-caption text-muted-foreground">
            {t("table.ended", { count: ended.length })}
          </summary>
          <ul data-testid="agent-keys-ended" className="pb-2">
            {ended.map((agent) => (
              <li key={agent.id}>
                <Link
                  href={agentActivityHref(base, { grantId: agent.id })}
                  scroll={false}
                  data-agent={agent.id}
                  aria-current={agent === asked ? "true" : undefined}
                  className={cn(
                    "flex min-h-9 items-center justify-between gap-4 px-4 text-support hover:bg-accent/45 max-md:min-h-touch",
                    agent === asked && "bg-primary/7",
                  )}
                >
                  <bdi className="min-w-0 wrap-anywhere">{agent.name}</bdi>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {agent.key
                      ? `${t(`keys.status.${agent.key.status}`)} · ${format.date(agent.key.revokedAt ?? agent.key.expiresAt, "medium")}`
                      : t("table.deleted")}
                  </span>
                </Link>
                {agent === asked ? <div className="border-y">{detail}</div> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );

  return (
    <SettingsSection title={t("title")} wide>
      <AgentsBoard
        headline={headline}
        note={note}
        enabled={settings.enabled}
        setEnabled={setAgentsEnabledAction.bind(null, ctx.workspace.slug)}
        connecting={query.connect === true || (live.length === 0 && asked === undefined)}
        connectHref={agentActivityHref(base, { connect: true })}
        agentHref={`${base}?agent=`}
        base={base}
        createKey={createAgentKeyAction.bind(null, ctx.workspace.slug)}
        connect={{
          address: agentDoorUrl(getConfig().APP_URL),
          terms: AGENT_KEY_TERMS,
          defaultTerm: AGENT_KEY_DEFAULT_DAYS,
          arrivals: Object.fromEntries(
            live.flatMap(({ key, reach }) =>
              reach.firstTool === undefined
                ? []
                : [
                    [
                      key.id,
                      reach.firstTool === null ? t("unknownTool") : toolTitle(reach.firstTool),
                    ],
                  ],
            ),
          ),
          identify: identified ? null : (
            <IdentifyPanel
              intro={t("keys.identifyIntro", { minutes: REAUTH_WINDOW_MS / 60_000 })}
              failed={raw.reauth === "failed" ? t("keys.identifyFailed") : null}
              none={t("keys.identifyNone")}
              action={identifyForAgentKeysAction.bind(null, ctx.workspace.slug)}
              password={can.password}
              provider={
                can.provider && oidc
                  ? {
                      startPath: OIDC_START_PATH,
                      returnTo: agentActivityHref(base, { connect: true }),
                      name: oidc.name ?? null,
                    }
                  : null
              }
            />
          ),
        }}
        table={
          agents.length === 0 ? null : (
            <AgentTable
              rows={live}
              base={base}
              query={shown}
              enabled={settings.enabled}
              toolTitle={toolTitle}
              format={format}
              now={now}
              detail={detail}
              footer={footer}
            />
          )
        }
      />
    </SettingsSection>
  );
}
