import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ThemeStyle } from "@/components/theme-style";
import { getSession } from "@/server/auth";
import { ACCOUNT_PATH, LOGIN_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * The account of whoever is in no workspace: for the rest it is in Settings (ADR 0382). It uses the
 * installation theme, like the other screens that do not belong to a workspace (ADR 0008). Without
 * a session, to sign in; on returning, the person arrives here again.
 */
export default async function AccountLayout({ children }: { children: ReactNode }) {
  const current = await getSession();
  if (!current) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);
  const theme = await installationCompiledThemeOrFactory(getDb);
  return (
    <div className="min-h-dvh">
      <ThemeStyle theme={theme} />
      <main
        id="content"
        className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-4 py-6 md:px-7 md:py-7"
      >
        {children}
      </main>
    </div>
  );
}
