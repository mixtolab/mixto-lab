import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { buttonSecondary, StatePanel } from "@/components/state-panel";
import { workspaceHref } from "@/lib/nav";
import { getSession } from "@/server/auth";
import { LOGIN_PATH, SIGN_OUT_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { hasAnyUser } from "@/server/setup";
import { workspacesOfUser } from "@/server/workspaces";

/**
 * Entrada de la app. Sin usuarios, al primer arranque; sin sesión, a entrar; con sesión, al
 * primer espacio de la persona. Si la persona ya no es miembro de ningún espacio, se le dice.
 */
export default async function Root() {
  const db = getDb();
  if (!(await hasAnyUser(db))) redirect("/setup");
  const current = await getSession();
  if (!current) redirect(LOGIN_PATH);
  const [first] = await workspacesOfUser(db, current.user.id);
  if (first) redirect(workspaceHref(first.slug));
  const [t, tAuth] = await Promise.all([getTranslations("states"), getTranslations("auth")]);
  return (
    <StatePanel
      title={t("noWorkspaceTitle")}
      body={t("noWorkspaceBody")}
      action={
        // Salir es un envío normal a una ruta, no una acción: su respuesta lleva
        // `Clear-Site-Data` (ADR 0058).
        <form method="post" action={SIGN_OUT_PATH}>
          <button type="submit" className={buttonSecondary}>
            {tAuth("signOut")}
          </button>
        </form>
      }
    />
  );
}
