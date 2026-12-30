import { engineCatalog } from "@mixto/agent/pi";
import {
  AGENT_CALL_OUTCOMES,
  AGENT_CALL_RETENTION_DAYS_DEFAULT,
  AGENT_CALLS_PER_DAY_DEFAULT,
  type AgentCallOutcome,
  ANALYST_QUESTIONS_PER_DAY_DEFAULT,
} from "@mixto/core";
import { getLocale, getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { FormPanel } from "@/components/form-panel";
import { IdentifyPanel } from "@/components/identify-panel";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { agentActivityHref, parseAgentActivityQuery } from "@/lib/agent-activity-query";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { readAgentActivity } from "@/server/agent-activity";
import { AGENTS_OFF_REASON } from "@/server/agent-door/host";
import { getToolRegistry } from "@/server/agent-door/registry";
import { AGENT_KEY_TERMS, agentDoorUrl } from "@/server/agent-settings";
import { getAnalystSettings } from "@/server/analyst-settings";
import { getPresentedSession } from "@/server/auth";
import { identificationOptions, identifiedRecently } from "@/server/auth/account";
import {
  AGENT_KEY_DEFAULT_DAYS,
  listWorkspaceAgentGrants,
  type WorkspaceAgentGrantRow,
} from "@/server/auth/agent-grants";
import { getOidc } from "@/server/auth/instance";
import { OIDC_START_PATH } from "@/server/auth/paths";
import { REAUTH_WINDOW_MS } from "@/server/auth/policy";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import {
  createAgentKeyAction,
  identifyForAgentKeysAction,
  removeAnalystAction,
  revokeAgentKeyAction,
  saveAnalystAction,
  updateAgentSettingsAction,
} from "../actions";
import { ActivityFilters } from "./activity-filters";
import { ConnectAgent, RevokeKey } from "./agent-keys";
import { AgentsForm } from "./agents-form";
import { AnalystForm } from "./analyst-form";

/** The section of the keys, to go back to it after confirming with the provider. */
const CONNECT_ID = "agents-connect";

/**
 * Agents: the general switch, the call cap and what each authorization did (F2b task 12, ADR 0281),
 * and the keys: create one, connect the agent with it and revoke it (ADR 0317).
 * It asks for `agent.configure`. It never shows what an agent sent or the values it read: only who
 * called, what, how it ended and from which datasets the rows came.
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
  const format = await getAppFormat(ctx.workspace);
  const query = parseAgentActivityQuery(raw);
  const db = getDb();
  const workspaceId = ctx.workspace.id;
  const { settings, page, grants, limited } = await readAgentActivity(db, ctx.actor, workspaceId, {
    filter: {
      ...(query.grantId ? { grantId: query.grantId } : {}),
      ...(query.outcome ? { outcome: query.outcome } : {}),
    },
    ...(query.after ? { after: query.after } : {}),
  });
  const base = workspaceHref(ctx.workspace.slug, "/settings/agents");
  const oidc = getOidc();
  const [analyst, keys, presented, can, locale] = await Promise.all([
    getAnalystSettings(db, workspaceId),
    listWorkspaceAgentGrants(db, ctx.actor, workspaceId),
    getPresentedSession(),
    identificationOptions(db, ctx.viewer.id, oidc !== null),
    getLocale(),
  ]);
  // The gate is `createAgentKey`: this only chooses what to show.
  const identified =
    presented !== null &&
    (await identifiedRecently(db, {
      userId: presented.current.user.id,
      sessionId: presented.current.session.id,
      sessionToken: presented.token,
    }));
  // From the manifest of each tool. One that is no longer installed keeps only its internal name.
  const toolTitles = new Map(
    getToolRegistry()
      .list()
      .map((tool) => [tool.name, tool.title[locale]]),
  );
  const toolLabel = (name: string) => {
    const title = toolTitles.get(name);
    return title === undefined ? (
      <code className="font-mono">{name}</code>
    ) : (
      <>
        {title}{" "}
        <code className="font-mono font-regular text-caption text-muted-foreground">{name}</code>
      </>
    );
  };
  const outcomeLabel = (outcome: AgentCallOutcome | null) =>
    outcome === null ? t("outcomes.unfinished") : t(`outcomes.${outcome}`);

  /** The color of the dot of an outcome: the good, what was stopped or rejected and what failed. */
  const outcomeTone = (outcome: AgentCallOutcome | null) =>
    outcome === "ok"
      ? "success"
      : outcome === "failed"
        ? "danger"
        : outcome === null || outcome === "interrupted"
          ? "neutral"
          : "warning";
  const selects = [
    {
      name: "grant",
      label: t("activity.filterGrant"),
      value: query.grantId ?? "",
      options: [
        { value: "", label: t("activity.grantAll") },
        ...grants.map((grant) => ({ value: grant.id, label: grant.name })),
      ],
    },
    {
      name: "outcome",
      label: t("activity.filterOutcome"),
      value: query.outcome ?? "",
      options: [
        { value: "", label: t("activity.resultAll") },
        ...[...AGENT_CALL_OUTCOMES, "unfinished" as const].map((outcome) => ({
          value: outcome,
          label: t(`outcomes.${outcome}`),
        })),
      ],
    },
  ];

  const live = keys.filter((key) => key.status === "active");
  const ended = keys.filter((key) => key.status !== "active");
  const keyRow = (key: WorkspaceAgentGrantRow) => (
    <li
      key={key.id}
      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2 font-emphasis">
          {/* Someone else's text: it may bring letters that change the direction of the rest. */}
          <bdi className="min-w-0 break-words">{key.name}</bdi>
          <StatusChip tone={key.status === "active" ? "success" : "neutral"}>
            {t(`keys.status.${key.status}`)}
          </StatusChip>
        </p>
        <p className="text-body break-words text-muted-foreground">
          {t("keys.line", {
            person: key.userName || key.userEmail,
            scope: t(`keys.scopes.${key.scope}`),
            ending: key.ending,
          })}
        </p>
        <p className="text-caption text-muted-foreground">
          {key.revokedAt
            ? t("keys.revokedAt", { when: format.dateTime(key.revokedAt, "medium", "short") })
            : t(key.status === "expired" ? "keys.expiredAt" : "keys.expiresAt", {
                when: format.dateTime(key.expiresAt, "medium", "short"),
              })}
          {" · "}
          {key.lastUsedAt
            ? t("keys.lastUsed", { when: format.dateTime(key.lastUsedAt, "medium", "short") })
            : t("keys.neverUsed")}
        </p>
      </div>
      {key.status === "active" ? (
        <RevokeKey
          grantId={key.id}
          name={key.name}
          action={revokeAgentKeyAction.bind(null, ctx.workspace.slug)}
        />
      ) : null}
    </li>
  );

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h2 className="text-subtitle font-strong">{t("title")}</h2>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </header>

      <FormPanel title={t("settingsTitle")} titleId="agents-settings" intro={t("settingsIntro")}>
        <div role="status" data-testid="agents-state" className="flex flex-col items-start gap-1.5">
          <StatusChip tone={settings.enabled ? "success" : "neutral"}>
            {settings.enabled ? t("chipOn") : t("chipOff")}
          </StatusChip>
          <p className="text-body">{settings.enabled ? t("stateOn") : t("stateOff")}</p>
        </div>
        <AgentsForm
          action={updateAgentSettingsAction.bind(null, ctx.workspace.slug)}
          initial={settings}
          defaultCap={format.number(AGENT_CALLS_PER_DAY_DEFAULT)}
          defaultRetention={format.number(AGENT_CALL_RETENTION_DAYS_DEFAULT)}
        />
      </FormPanel>

      <FormPanel title={t("keys.title")} titleId={CONNECT_ID} intro={t("keys.intro")}>
        {settings.enabled ? null : (
          <p
            role="status"
            data-testid="agents-off-warning"
            className="max-w-2xl rounded-theme border border-warning px-3 py-2 text-body"
          >
            {t.rich("keys.doorOff", {
              link: (chunks) => (
                <a href="#agents-settings" className="underline">
                  {chunks}
                </a>
              ),
            })}
          </p>
        )}
        <ConnectAgent
          action={createAgentKeyAction.bind(null, ctx.workspace.slug)}
          address={agentDoorUrl(getConfig().APP_URL)}
          terms={AGENT_KEY_TERMS}
          defaultTerm={AGENT_KEY_DEFAULT_DAYS}
          identify={
            identified ? null : (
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
                        returnTo: `${base}#${CONNECT_ID}`,
                        name: oidc.name ?? null,
                      }
                    : null
                }
              />
            )
          }
        />
      </FormPanel>

      <Panel title={t("keys.listTitle")}>
        {live.length === 0 ? (
          <p className="border-t px-4 py-3 text-body text-muted-foreground">{t("keys.empty")}</p>
        ) : (
          <ul className="divide-y border-t" data-testid="agent-keys">
            {live.map(keyRow)}
          </ul>
        )}
        {ended.length > 0 ? (
          <details className="border-t">
            <summary className="cursor-pointer px-4 py-3 text-body">
              {t("keys.ended", { count: ended.length })}
            </summary>
            <ul className="divide-y border-t" data-testid="agent-keys-ended">
              {ended.map(keyRow)}
            </ul>
          </details>
        ) : null}
      </Panel>

      <FormPanel title={t("analyst.title")} titleId="agents-analyst" intro={t("analyst.intro")}>
        <div
          role="status"
          data-testid="analyst-state"
          className="flex flex-col items-start gap-1.5"
        >
          <StatusChip tone={analyst ? "success" : "neutral"}>
            {analyst ? t("chipOn") : t("chipOff")}
          </StatusChip>
          <p className="text-body">{analyst ? t("analyst.stateOn") : t("analyst.stateOff")}</p>
        </div>
        <AnalystForm
          key={analyst?.provider ?? "off"}
          action={saveAnalystAction.bind(null, ctx.workspace.slug)}
          remove={removeAnalystAction.bind(null, ctx.workspace.slug)}
          providers={engineCatalog()}
          initial={analyst}
          defaultPerDay={format.number(ANALYST_QUESTIONS_PER_DAY_DEFAULT)}
        />
      </FormPanel>

      <Panel title={t("limitedPanel")}>
        <div className="border-t">
          <p className="px-4 pt-3 text-caption text-muted-foreground">{t("limited.window")}</p>
          {limited.length === 0 ? (
            <p className="px-4 py-3 text-body text-muted-foreground">{t("limited.empty")}</p>
          ) : (
            <ul className="divide-y">
              {limited.map((row) => (
                <li
                  key={`${row.subjectId}:${row.tool}:${row.reason}`}
                  className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:justify-between"
                >
                  <p className="font-emphasis">
                    {row.grantName ?? t("unknownGrant")} ·{" "}
                    {row.reason === AGENTS_OFF_REASON
                      ? t("limited.beforeTool")
                      : row.tool === ""
                        ? t("unknownTool")
                        : toolLabel(row.tool)}
                  </p>
                  <p className="text-body text-muted-foreground">
                    {t("limited.line", {
                      reason: t(`limited.reasons.${row.reason}`),
                      calls: row.calls,
                      when: format.dateTime(row.lastMinute, "medium", "short"),
                    })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      <Panel title={t("activityPanel")}>
        <div className="flex flex-col gap-3 border-t px-4 py-3">
          <p className="text-body text-muted-foreground">{t("activity.intro")}</p>
          {query.staleCursor ? (
            <p role="status" className="text-body text-warning">
              {t("activity.staleCursor")}
            </p>
          ) : null}
          <ActivityFilters selects={selects} />
        </div>
        {page.rows.length === 0 ? (
          <p className="border-t px-4 py-3 text-body text-muted-foreground">
            {t("activity.empty")}
          </p>
        ) : (
          <ul className="divide-y border-t" data-testid="agents-activity">
            {page.rows.map((row) => (
              <li key={row.id} className="flex flex-col gap-1 px-4 py-3">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <p className="flex flex-wrap items-center gap-2 font-emphasis">
                    <span>{row.tool === null ? t("unknownTool") : toolLabel(row.tool)}</span>
                    <StatusChip tone={outcomeTone(row.outcome)}>
                      {outcomeLabel(row.outcome)}
                    </StatusChip>
                  </p>
                  <time
                    dateTime={row.startedAt.toISOString()}
                    className="numeric text-caption text-muted-foreground"
                  >
                    {format.dateTime(row.startedAt, "medium", "medium")}
                  </time>
                </div>
                <p className="text-body text-muted-foreground">
                  {t("activity.by", {
                    grant: row.grantName ?? t("unknownGrant"),
                    person: row.userName || row.userEmail || t("unknownPerson"),
                  })}
                </p>
                {row.outcome !== null ? (
                  <p className="text-caption text-muted-foreground">
                    {t("activity.detail", {
                      ms: format.number(row.durationMs ?? 0),
                      rows: format.number(row.rows ?? 0),
                      bytes: format.bytes(row.replyBytes ?? 0),
                    })}
                    {row.reason && row.reason !== AGENTS_OFF_REASON ? ` · ${row.reason}` : ""}
                  </p>
                ) : null}
                {row.reason === AGENTS_OFF_REASON ? (
                  <p className="text-caption text-muted-foreground">{t("activity.agentsOff")}</p>
                ) : null}
                {row.cut ? (
                  <p className="text-caption text-muted-foreground">{t("activity.cut")}</p>
                ) : null}
                {row.uncertain ? (
                  <p role="status" className="text-caption text-warning">
                    {t("activity.uncertain")}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {page.next ? (
          <div className="border-t px-4 py-3">
            <a
              href={agentActivityHref(base, { ...query, after: page.next })}
              className="text-body underline"
            >
              {t("activity.older")}
            </a>
          </div>
        ) : null}
      </Panel>
    </section>
  );
}
