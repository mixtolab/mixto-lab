import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { buttonSecondary } from "@/components/state-panel";
import { settingsHref, workspaceSlugFromPath } from "@/lib/nav";
import { getSession } from "@/server/auth";
import { ACCOUNT_PATH, HOME_PATH, LOGIN_PATH, SIGN_OUT_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { workspacesOfUser } from "@/server/workspaces";
import { AccountSection, PreferencesSection, SessionsSection } from "./sections";

export async function generateMetadata() {
  const t = await getTranslations("account");
  return { title: t("title") };
}

/**
 * The address of the account from before it lived in Settings (ADR 0382). It still works: it leads
 * to the same thing in the workspace one comes from (`from`), or in the person's first one. Whoever
 * is in no workspace has no Settings to go to, and keeps their account here.
 */
export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string | string[];
    reauth?: string | string[];
    connect?: string | string[];
  }>;
}) {
  const current = await getSession();
  if (!current) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);
  const { from, reauth, connect } = await searchParams;
  const failed = reauth === "failed";
  const workspaces = await workspacesOfUser(getDb(), current.user.id);
  const cameFrom = typeof from === "string" ? workspaceSlugFromPath(from) : null;
  const workspace = workspaces.find((w) => w.slug === cameFrom) ?? workspaces[0];
  if (workspace) {
    redirect(
      failed
        ? `${settingsHref(workspace.slug, "sessions")}?reauth=failed`
        : settingsHref(workspace.slug, "account"),
    );
  }

  const [t, tAuth] = await Promise.all([getTranslations("account"), getTranslations("auth")]);
  return (
    <>
      <PageHeader
        back={{ href: HOME_PATH, label: t("back") }}
        title={current.user.name}
        actions={
          // Signing out is a normal submission to a route (ADR 0058).
          <form method="post" action={SIGN_OUT_PATH}>
            <button type="submit" className={buttonSecondary}>
              {tAuth("signOut")}
            </button>
          </form>
        }
      />
      <AccountSection screen={ACCOUNT_PATH} reauth={reauth} connect={connect} />
      <PreferencesSection />
      <SessionsSection screen={ACCOUNT_PATH} failed={failed} />
    </>
  );
}
