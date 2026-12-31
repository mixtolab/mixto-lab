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
 * App entry. Without users, to first run; without a session, to sign in; with a session, to the
 * person's first workspace. If the person is no longer a member of any workspace, they are told.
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
      align="start"
      title={t("noWorkspaceTitle")}
      body={t("noWorkspaceBody")}
      action={
        // Signing out is a normal submission to a route, not an action: its response carries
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
