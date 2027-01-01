/**
 * What the list of Settings says of each section without opening it: how many people there are, how
 * many agents can come in, whether the analyst is on. Only of the sections the person opens.
 */
import type { DatabaseExecutor } from "@mixto/db";
import { getTranslations } from "next-intl/server";
import type { SettingsSection } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import type { WorkspaceContext } from "./access";
import { getAnalystSettings } from "./analyst-settings";
import { countLiveAgentGrants } from "./auth/agent-grants";
import { countMembers } from "./members";

export async function settingsValues(
  db: DatabaseExecutor,
  ctx: Pick<WorkspaceContext, "workspace" | "actor">,
  sections: readonly SettingsSection["id"][],
): Promise<Partial<Record<SettingsSection["id"], string>>> {
  const workspaceId = ctx.workspace.id;
  const [t, format, members, agents, analyst] = await Promise.all([
    getTranslations("settings"),
    getAppFormat(ctx.workspace),
    sections.includes("members") ? countMembers(db, workspaceId) : null,
    sections.includes("agents") ? countLiveAgentGrants(db, ctx.actor, workspaceId) : null,
    sections.includes("analyst") ? getAnalystSettings(db, workspaceId) : undefined,
  ]);
  return {
    ...(members === null ? {} : { members: format.number(members) }),
    ...(agents === null ? {} : { agents: format.number(agents) }),
    ...(analyst === undefined ? {} : { analyst: t(analyst ? "values.on" : "values.off") }),
  };
}
