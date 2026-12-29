import type { Permission } from "@mixto/core";
import { getTranslations } from "next-intl/server";
import type { WorkspaceContext } from "@/server/access";
import { registerPageDenied } from "@/server/auth/denied";
import { StatePanel } from "./state-panel";

/**
 * "No permission" state of a screen. It is the only place where it is drawn, and therefore the only one
 * where it is noted that someone asked for a screen their role does not open (the permission denied event,
 * ADR 0122): each page tells it who asks and which permission they lacked.
 */
export async function Forbidden({
  ctx,
  permission,
}: {
  ctx: WorkspaceContext;
  permission: Permission | "settings.open";
}) {
  await registerPageDenied(
    { userId: ctx.viewer.id, workspaceId: ctx.workspace.id, slug: ctx.workspace.slug },
    permission,
  );
  const t = await getTranslations("states");
  return <StatePanel role="status" title={t("forbiddenTitle")} body={t("forbiddenBody")} />;
}
