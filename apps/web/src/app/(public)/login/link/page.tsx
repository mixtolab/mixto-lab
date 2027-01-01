import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSignInProviders, usesSecureCookies } from "@/server/auth/instance";
import { loginPathWithError, oidcCookieNames } from "@/server/auth/oidc-http";
import { LinkForm } from "./link-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.link");
  return { title: t("title") };
}

/**
 * First sign-in with the identity provider to an account that already existed: before linking, the
 * account password is asked for, only once. With nothing pending, it goes back to sign-in.
 */
export default async function LinkPage() {
  // What is pending says whose it is: any of them opens it.
  const [provider] = await getSignInProviders();
  if (!provider) notFound();
  const jar = await cookies();
  const pending = await provider.oidc.readPendingLink(
    jar.get(oidcCookieNames(usesSecureCookies()).link)?.value,
  );
  if (!pending) redirect(loginPathWithError("oidc_failed"));
  const t = await getTranslations("auth.link");
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-heading font-strong">{t("title")}</h1>
        <p className="text-body text-muted-foreground">{t("body", { email: pending.email })}</p>
      </header>
      <LinkForm email={pending.email} />
    </div>
  );
}
