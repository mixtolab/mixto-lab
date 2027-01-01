import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { PASSWORD_MIN_LENGTH } from "@/server/auth";
import { getResetSetup } from "@/server/auth/instance";
import { findPasswordReset } from "@/server/auth/password-reset";
import { FORGOT_PASSWORD_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { TOKEN_REFERRER_POLICY } from "@/server/security-headers";
import { resetPasswordAction } from "./actions";
import { ResetForm } from "./reset-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.reset");
  return {
    title: t("title"),
    // The address of this page carries the token: it is not passed to any other site or indexed.
    referrer: TOKEN_REFERRER_POLICY,
    robots: { index: false, follow: false },
  };
}

/**
 * Choose a new password with the link. Opening the page does not spend the link: it is only used on
 * saving the password. An expired, used or replaced link shows that it no longer serves.
 */
export default async function ResetPasswordPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const [t, reset] = await Promise.all([
    getTranslations("auth.reset"),
    getResetSetup().then((setup) => findPasswordReset(getDb(), token, new Date(), setup)),
  ]);
  if (!reset) {
    return (
      <StatePanel
        align="start"
        title={t("invalidTitle")}
        body={t("invalidBody")}
        action={
          <Link href={FORGOT_PASSWORD_PATH} className={buttonPrimary}>
            {t("requestAnother")}
          </Link>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">{t("title")}</h1>
        <p className="text-body text-muted-foreground">{t("intro", { email: reset.email })}</p>
      </header>
      <ResetForm action={resetPasswordAction.bind(null, token)} passwordMin={PASSWORD_MIN_LENGTH} />
    </div>
  );
}
