import { engineCatalog } from "@mixto/agent/pi";
import { ANALYST_QUESTIONS_PER_DAY_DEFAULT } from "@mixto/core";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { SettingsSection } from "@/components/settings/section";
import { StatusChip } from "@/components/status-chip";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getAnalystSettings } from "@/server/analyst-settings";
import { getDb } from "@/server/db";
import { removeAnalystAction, saveAnalystAction } from "../actions";
import { AnalystForm } from "./analyst-form";

/** The analyst of the pages: its model, its key and its daily limit (ADR 0300). */
export default async function AnalystSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.analyst"),
  ]);
  if (!ctx.allowed("agent.configure")) return <Forbidden ctx={ctx} permission="agent.configure" />;
  const [format, analyst] = await Promise.all([
    getAppFormat(ctx.workspace),
    getAnalystSettings(getDb(), ctx.workspace.id),
  ]);
  return (
    <SettingsSection title={t("title")} intro={t("intro")}>
      <div role="status" data-testid="analyst-state" className="flex flex-col items-start gap-1.5">
        <StatusChip tone={analyst ? "success" : "neutral"}>
          {analyst ? t("on") : t("off")}
        </StatusChip>
        <p className="text-body">{analyst ? t("stateOn") : t("stateOff")}</p>
      </div>
      <AnalystForm
        key={analyst?.provider ?? "off"}
        action={saveAnalystAction.bind(null, ctx.workspace.slug)}
        remove={removeAnalystAction.bind(null, ctx.workspace.slug)}
        providers={engineCatalog()}
        initial={analyst}
        defaultPerDay={format.number(ANALYST_QUESTIONS_PER_DAY_DEFAULT)}
      />
    </SettingsSection>
  );
}
