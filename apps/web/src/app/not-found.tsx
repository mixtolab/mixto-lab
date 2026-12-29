import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonSecondary, StatePanel } from "@/components/state-panel";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/** Every route that does not exist answers 404 with this screen. */
export default async function NotFound() {
  // Without a database there is no saved theme; the "not found" page has to be seen all the same.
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
