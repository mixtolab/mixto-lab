import type { Permission } from "@mixto/core";
import { getTranslations } from "next-intl/server";
import type { WorkspaceContext } from "@/server/access";
import { registerPageDenied } from "@/server/auth/denied";
import { StatePanel } from "./state-panel";

/**
 * Estado "sin permiso" de una pantalla. Es el único lugar donde se dibuja, y por eso el único donde
 * se anota que alguien pidió una pantalla que su rol no abre (el evento de permiso negado, ADR 0122): cada
 * página le dice quién pide y qué permiso le faltó.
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
