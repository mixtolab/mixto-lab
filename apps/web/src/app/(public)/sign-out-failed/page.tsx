import { getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/state-panel";
import { SIGN_OUT_PATH } from "@/server/auth/paths";

export async function generateMetadata() {
  const t = await getTranslations("auth.signOutFailed");
  return { title: t("title") };
}

/**
 * La salida no pudo borrar la sesión (ADR 0245). Esta pantalla aparece cuando la base falla, así
 * que no la lee: ni la sesión ni si hay usuarios.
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
