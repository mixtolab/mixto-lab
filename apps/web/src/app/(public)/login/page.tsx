import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrivedAs, ProviderButtons } from "@/components/sign-in/provider-buttons";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { getSession } from "@/server/auth";
import {
  getPasses,
  getSignInProviders,
  inDesktopApp,
  usesSecureCookies,
} from "@/server/auth/instance";
import { isLoginError } from "@/server/auth/oidc-http";
import { LAST_WAY_COOKIE, passCookieName } from "@/server/auth/pass-cookies";
import { LOGIN_PATH, OIDC_START_PATH, safeReturnPath } from "@/server/auth/paths";
import type { SignInProvider } from "@/server/auth/sign-in-providers";
import { getDb } from "@/server/db";
import { hasAnyUser } from "@/server/setup";
import { LoginForm } from "./login-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.signIn");
  return { title: t("title") };
}

/**
 * Sign in: with the providers the installation has on and with email and password (ADR 0383).
 * Without users yet there is nobody to let in: it leads to first run.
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
  const [t, providers, jar] = await Promise.all([
    getTranslations("auth.signIn"),
    getSignInProviders(),
    cookies(),
  ]);
  if (error === "oidc_no_account") {
    const stranger = await getPasses().read(
      "stranger",
      jar.get(passCookieName("stranger", usesSecureCookies()))?.value,
    );
    return (
      <Stranger
        next={returnPath}
        provider={providers.find(({ id }) => id === stranger?.provider) ?? null}
        email={stranger?.email ?? null}
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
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
      <ProviderButtons
        providers={providers.map(({ id, kind, name }) => ({ id, kind, name }))}
        fields={{ next: returnPath }}
        last={jar.get(LAST_WAY_COOKIE)?.value ?? null}
        or={t("or")}
      />
      <LoginForm next={returnPath} />
      {/* There is no sign-up (ADR 0009). On one's own computer there is nobody to ask. */}
      {inDesktopApp() ? null : (
        <p className="text-balance text-body text-muted-foreground">{t("noAccount")}</p>
      )}
    </div>
  );
}

/**
 * Whoever signed in well with the provider and has no account here. It says with which one they
 * arrived, which is what is most often wrong, and what to do.
 */
async function Stranger({
  next,
  provider,
  email,
}: {
  next: string;
  provider: Pick<SignInProvider, "id" | "kind" | "name"> | null;
  email: string | null;
}) {
  const t = await getTranslations("auth.signIn.stranger");
  const name = provider?.name ?? null;
  const other = name ? t("other", { name }) : t("otherGeneric");
  const back = next === "/" ? LOGIN_PATH : `${LOGIN_PATH}?next=${encodeURIComponent(next)}`;
  return (
    <div className="flex flex-col gap-5">
      <div role="alert" className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">{t("title")}</h1>
        <p className="text-body text-muted-foreground">
          {inDesktopApp() ? t("bodyDesktop") : name ? t("body", { name }) : t("bodyGeneric")}
        </p>
      </div>
      {email ? <ArrivedAs kind={provider?.kind ?? "other"} title={email} /> : null}
      <div className="flex flex-col gap-2">
        {provider ? (
          <form method="post" action={OIDC_START_PATH} className="flex flex-col">
            <input type="hidden" name="next" value={next} />
            <button type="submit" name="provider" value={provider.id} className={buttonPrimary}>
              {other}
            </button>
          </form>
        ) : null}
        <Link href={back} className={buttonSecondary}>
          {t("email")}
        </Link>
      </div>
    </div>
  );
}
