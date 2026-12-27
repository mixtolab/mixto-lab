import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ThemeStyle } from "@/components/theme-style";
import { getSession } from "@/server/auth";
import { ACCOUNT_PATH, LOGIN_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { installationCompiledThemeOrFactory } from "@/server/theme";

/**
 * La cuenta está fuera de los espacios: es una sola para toda la instalación. Usa el tema de la
 * instalación, como las demás pantallas que no son de un espacio (ADR 0008). Sin sesión, a
 * entrar; al volver, la persona llega aquí de nuevo.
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
        className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6 md:px-8 md:py-10"
      >
        {children}
      </main>
    </div>
  );
}
