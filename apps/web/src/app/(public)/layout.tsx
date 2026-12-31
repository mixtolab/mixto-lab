import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { PublicFrame } from "@/components/public-frame";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * Screens outside a workspace (first run, sign in, accept an invitation): the app logo and the form
 * on a wall lit through the arches of that logo, with the installation theme (ADR 0355).
 */
export default async function PublicLayout({ children }: { children: ReactNode }) {
  const theme = await installationCompiledThemeOrFactory(getDb);
  return (
    <>
      <ThemeStyle theme={theme} />
      <PublicFrame logo={<Logo className="mb-6 h-8" />}>{children}</PublicFrame>
    </>
  );
}
