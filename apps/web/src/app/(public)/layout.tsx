import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { ThemeStyle } from "@/components/theme-style";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * Pantallas fuera de un espacio de trabajo (primer arranque, entrar, aceptar una invitación):
 * una tarjeta centrada con el logo de la app, sobre el fondo de la barra lateral, con el tema de la
 * instalación.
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
