import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getOidc, usesSecureCookies } from "@/server/auth/instance";
import { loginPathWithError, oidcCookieNames } from "@/server/auth/oidc-http";
import { LinkForm } from "./link-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.link");
  return { title: t("title") };
}

/**
 * Primera entrada con el proveedor de identidad a una cuenta que ya existía: antes de enlazar
 * se pide la contraseña de la cuenta, una sola vez. Sin nada pendiente, vuelve a la entrada.
 */
export default async function LinkPage() {
  const oidc = getOidc();
  if (!oidc) notFound();
  const jar = await cookies();
  const pending = await oidc.readPendingLink(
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
