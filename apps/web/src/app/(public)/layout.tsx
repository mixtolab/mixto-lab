import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * Pantallas fuera de un espacio de trabajo (primer arranque, entrar, aceptar una invitación):
 * una columna centrada con el logo de la app, con el tema de la instalación.
 */
export default async function PublicLayout({ children }: { children: ReactNode }) {
  const theme = await installationCompiledThemeOrFactory(getDb);
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-10 sm:justify-center">
      <ThemeStyle theme={theme} />
      <Logo className="mb-6 h-9" />
      <main className="w-full max-w-lg rounded-theme border bg-surface p-6 text-surface-foreground sm:p-8">
        {children}
      </main>
    </div>
  );
}
