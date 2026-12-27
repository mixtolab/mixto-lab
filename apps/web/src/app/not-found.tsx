import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonSecondary, StatePanel } from "@/components/state-panel";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/** Toda ruta que no existe responde 404 con esta pantalla. */
export default async function NotFound() {
  // Sin base no hay tema guardado; la página de "no encontrado" igual tiene que verse.
  const [t, theme] = await Promise.all([
    getTranslations("states"),
    installationCompiledThemeOrFactory(getDb),
  ]);
  return (
    <main>
      <ThemeStyle theme={theme} />
      <StatePanel
        title={t("notFoundTitle")}
        body={t("notFoundBody")}
        action={
          <Link href="/" className={buttonSecondary}>
            {t("backHome")}
          </Link>
        }
      />
    </main>
  );
}
