import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/state-panel";
import { getSession } from "@/server/auth";
import { getOidc } from "@/server/auth/instance";
import { isLoginError } from "@/server/auth/oidc-http";
import { FORGOT_PASSWORD_PATH, OIDC_START_PATH, safeReturnPath } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { hasAnyUser } from "@/server/setup";
import { LoginForm } from "./login-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.signIn");
  return { title: t("title") };
}

/**
 * Sign in: with email and password and, if the installation configured one, with its identity
 * provider. Without users yet there is nobody to let in: it leads to first run.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[];
    error?: string | string[];
    reset?: string | string[];
  }>;
}) {
  const { next, error, reset } = await searchParams;
  const returnPath = safeReturnPath(next);
  if (await getSession()) redirect(returnPath);
  if (!(await hasAnyUser(getDb()))) redirect("/setup");
  const t = await getTranslations("auth.signIn");
  const oidc = getOidc();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-heading font-strong">{t("title")}</h1>
      {isLoginError(error) ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {t(`errors.${error}`)}
        </p>
      ) : null}
      {reset === "done" ? (
        <p role="status" className="rounded-theme border px-3 py-2 text-body">
          {t("passwordChanged")}
        </p>
      ) : null}
      <LoginForm next={returnPath} />
      <Link href={FORGOT_PASSWORD_PATH} className="text-center text-body text-primary underline">
        {t("forgot")}
      </Link>
      {oidc ? (
        // A normal submission to a route, not an action: it works the same with the page ready,
        // before its scripts load and without JavaScript, and the response carries `Refresh` (ADR
        // 0058).
        <form method="post" action={OIDC_START_PATH} className="flex flex-col gap-4">
          <p className="text-center text-body text-muted-foreground">{t("or")}</p>
          <input type="hidden" name="next" value={returnPath} />
          <button type="submit" className={buttonSecondary}>
            {oidc.name ? t("withProvider", { name: oidc.name }) : t("withProviderGeneric")}
          </button>
        </form>
      ) : null}
      {/* There is no sign-up (ADR 0009). The notice of the provider already says it. */}
      {error === "oidc_no_account" ? null : (
        <p className="text-balance text-center text-body text-muted-foreground">{t("noAccount")}</p>
      )}
    </div>
  );
}
