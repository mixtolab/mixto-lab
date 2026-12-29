import { engineCatalog } from "@mixto/agent/pi";
import {
  AGENT_CALL_OUTCOMES,
  AGENT_CALL_RETENTION_DAYS_DEFAULT,
  AGENT_CALLS_PER_DAY_DEFAULT,
  type AgentCallOutcome,
  ANALYST_QUESTIONS_PER_DAY_DEFAULT,
} from "@mixto/core";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { FormPanel } from "@/components/form-panel";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { agentActivityHref, parseAgentActivityQuery } from "@/lib/agent-activity-query";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { readAgentActivity } from "@/server/agent-activity";
import { getAnalystSettings } from "@/server/analyst-settings";
import { getDb } from "@/server/db";
import { removeAnalystAction, saveAnalystAction, updateAgentSettingsAction } from "../actions";
import { ActivityFilters } from "./activity-filters";
import { AgentsForm } from "./agents-form";
import { AnalystForm } from "./analyst-form";

/**
 * Agentes: el interruptor general, el tope de llamadas y lo que hizo cada autorización (F2b
 * tarea 12, ADR 0281). Pide `agent.configure`. Nunca muestra lo que mandó un agente ni los valores
 * que leyó: solo quién llamó, a qué, cómo terminó y de qué datasets salieron las filas.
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
  const analyst = await getAnalystSettings(db, workspaceId);
  const outcomeLabel = (outcome: AgentCallOutcome | null) =>
    outcome === null ? t("outcomes.unfinished") : t(`outcomes.${outcome}`);

  /** El color del punto de un resultado: lo bueno, lo que se frenó o rechazó y lo que falló. */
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
                    {row.tool === "" ? t("unknownTool") : row.tool}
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
                    {row.tool ?? t("unknownTool")}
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
                    {row.reason ? ` · ${row.reason}` : ""}
                  </p>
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
