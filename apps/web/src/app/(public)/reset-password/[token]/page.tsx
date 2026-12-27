import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { PASSWORD_MIN_LENGTH } from "@/server/auth";
import { getOidc } from "@/server/auth/instance";
import { findPasswordReset } from "@/server/auth/password-reset";
import { FORGOT_PASSWORD_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { resetPasswordAction } from "./actions";
import { ResetForm } from "./reset-form";

export async function generateMetadata() {
  const t = await getTranslations("auth.reset");
  return {
    title: t("title"),
    // La dirección de esta página lleva el token: no se le pasa a ningún otro sitio ni se indexa.
    referrer: "no-referrer" as const,
    robots: { index: false, follow: false },
  };
}

/**
 * Elegir una contraseña nueva con el enlace. Abrir la página no gasta el enlace: solo se usa al
 * guardar la contraseña. Un enlace vencido, usado o reemplazado muestra que ya no sirve.
 */
export default async function ResetPasswordPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const [t, reset] = await Promise.all([
    getTranslations("auth.reset"),
    findPasswordReset(getDb(), token, new Date(), { providerConfigured: getOidc() !== null }),
  ]);
  if (!reset) {
    return (
      <StatePanel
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
