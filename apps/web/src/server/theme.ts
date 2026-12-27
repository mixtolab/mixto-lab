/**
 * Lee el tema guardado en la base en cada petición: así un cambio se ve en la petición
 * siguiente, sin recompilar ni reiniciar. Combinarlo con el de fábrica y armar sus variables CSS
 * se guarda en caché por versión (`lib/compiled-theme.ts`).
 */
import { createLogger, type ThemeTokens } from "@mixto/core";
import { type Database, theme, workspace } from "@mixto/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type CompiledTheme, createThemeCompiler } from "@/lib/compiled-theme";

const compiler = createThemeCompiler();

/** El tema de fábrica: un tema guardado sin diferencias. */
export function factoryCompiledTheme(): CompiledTheme {
  return compiler.compile({ schemaVersion: 2 });
}

/** Tema por defecto de un espacio, compilado. Si falta, el de fábrica. */
export async function workspaceCompiledTheme(
  db: Database,
  workspaceId: string,
): Promise<CompiledTheme> {
  const rows = await db
    .select({ id: theme.id, tokens: theme.tokens })
    .from(theme)
    .where(and(eq(theme.workspaceId, workspaceId), eq(theme.isDefault, true)))
    .limit(1);
  const row = rows[0];
  if (!row) return factoryCompiledTheme();
  // Un tema dañado no puede dejar la app sin pantalla: se usa lo que se pueda leer, el resto es
  // lo de fábrica, y se avisa.
  return compiler.compile(row.tokens, (ignored, error) =>
    createLogger().error("theme.unreadable", { themeId: row.id, ignored, error }),
  );
}

export async function workspaceTheme(db: Database, workspaceId: string): Promise<ThemeTokens> {
  return (await workspaceCompiledTheme(db, workspaceId)).tokens;
}

/**
 * Tema de las pantallas que están fuera de un espacio (primer arranque, entrar, aceptar una
 * invitación): el del primer espacio creado en la instalación o, si no hay ninguno, el de
 * fábrica.
 */
export async function installationCompiledTheme(db: Database): Promise<CompiledTheme> {
  const rows = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(isNull(workspace.deletedAt))
    .orderBy(asc(workspace.createdAt), asc(workspace.id))
    .limit(1);
  const first = rows[0];
  return first ? workspaceCompiledTheme(db, first.id) : factoryCompiledTheme();
}

export async function installationTheme(db: Database): Promise<ThemeTokens> {
  return (await installationCompiledTheme(db)).tokens;
}

/**
 * El tema de la instalación o, si no se puede leer (falta la configuración de la base, o la base
 * no responde), el de fábrica: una pantalla fuera de un espacio nunca queda sin colores. Recibe
 * cómo abrir la base, porque abrirla también puede fallar.
 */
export async function installationCompiledThemeOrFactory(
  db: () => Database,
): Promise<CompiledTheme> {
  try {
    return await installationCompiledTheme(db());
  } catch {
    return factoryCompiledTheme();
  }
}

export async function installationThemeOrFactory(db: () => Database): Promise<ThemeTokens> {
  return (await installationCompiledThemeOrFactory(db)).tokens;
}
