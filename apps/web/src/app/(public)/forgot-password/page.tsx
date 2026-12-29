import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/state-panel";
import { LOGIN_PATH } from "@/server/auth/paths";
import { PASSWORD_RESET_TTL_MS } from "@/server/auth/policy";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
import { hasAnyUser } from "@/server/setup";
import { ForgotForm } from "./forgot-form";

// It depends on the installation (whether it has users and mail): it is built on each request.
export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("auth.forgot");
  return { title: t("title") };
}

/**
 * Recover the password. With mail configured, the person asks here for their link. Without mail,
 * the screen says whom to ask: whoever administers their workspace generates it.
 */
export default async function ForgotPasswordPage() {
  if (!(await hasAnyUser(getDb()))) redirect("/setup");
  const t = await getTranslations("auth.forgot");
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-heading font-strong">{t("title")}</h1>
      {getMailer() ? (
        <ForgotForm loginHref={LOGIN_PATH} minutes={Math.round(PASSWORD_RESET_TTL_MS / 60_000)} />
      ) : (
        <div className="flex flex-col gap-4">
          <h2 className="text-subtitle font-strong">{t("noMailTitle")}</h2>
          <p className="text-body">{t("noMailBody")}</p>
          <Link href={LOGIN_PATH} className={buttonSecondary}>
            {t("back")}
          </Link>
        </div>
      )}
    </div>
  );
}
