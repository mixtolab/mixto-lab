import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * Screens outside a workspace (first run, sign in, accept an invitation): a centered card with the
 * app logo, over the sidebar background, with the installation theme.
 */
export default async function PublicLayout({ children }: { children: ReactNode }) {
  const theme = await installationCompiledThemeOrFactory(getDb);
  return (
    <div className="flex min-h-dvh flex-col items-center bg-sidebar px-4 py-10 sm:justify-center">
      <ThemeStyle theme={theme} />
      <Logo className="mb-6 h-9" />
      <main className="w-full max-w-md rounded-theme-large border bg-card p-6 text-card-foreground sm:p-8">
        {children}
      </main>
    </div>
  );
}
