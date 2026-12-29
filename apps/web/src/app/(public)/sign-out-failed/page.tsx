import { getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/state-panel";
import { SIGN_OUT_PATH } from "@/server/auth/paths";

export async function generateMetadata() {
  const t = await getTranslations("auth.signOutFailed");
  return { title: t("title") };
}

/**
 * Signing out could not delete the session (ADR 0245). This screen appears when the database fails,
 * so it does not read it: neither the session nor whether there are users.
 */
export default async function SignOutFailedPage() {
  const t = await getTranslations("auth.signOutFailed");
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-heading font-strong">{t("title")}</h1>
      <p role="alert" className="text-body">
        {t("body")}
      </p>
      <form method="post" action={SIGN_OUT_PATH}>
        <button type="submit" className={buttonSecondary}>
          {t("retry")}
        </button>
      </form>
    </div>
  );
}
