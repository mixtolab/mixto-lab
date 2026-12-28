/**
 * Lee el tema guardado en la base en cada petición: así un cambio se ve en la petición
 * siguiente, sin recompilar ni reiniciar. Combinarlo con el de fábrica y armar sus variables CSS
 * se guarda en caché por versión (`lib/compiled-theme.ts`).
 */
import {
  type Actor,
  AppError,
  assertCan,
  CURRENT_FACTORY_THEME,
  createLogger,
  onCurrentFactoryTheme,
  readStoredTheme,
  resolveStoredTheme,
  type ThemeTokens,
  themeDocument,
} from "@mixto/core";
import { type Database, recordAudit, theme, workspace } from "@mixto/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type CompiledTheme, createThemeCompiler, themeVersion } from "@/lib/compiled-theme";

const compiler = createThemeCompiler();

/** El tema de fábrica: un tema guardado sin diferencias. */
export function factoryCompiledTheme(): CompiledTheme {
  return compiler.compile({ schemaVersion: 2 });
}

const isDefaultOf = (workspaceId: string) =>
  and(eq(theme.workspaceId, workspaceId), eq(theme.isDefault, true));

/** Tema por defecto de un espacio, compilado. Si falta, el de fábrica. */
export async function workspaceCompiledTheme(
  db: Database,
  workspaceId: string,
): Promise<CompiledTheme> {
  const rows = await db
    .select({ id: theme.id, tokens: theme.tokens })
    .from(theme)
    .where(isDefaultOf(workspaceId))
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

/** Un tema de fábrica nuevo que un espacio con cambios propios todavía no acepta (ADR 0276). */
export interface FactoryThemeOffer {
  /** La versión del tema guardado que se miró: aceptar vale solo para esa. */
  version: string;
  /** El número del tema de fábrica que se ofrece. */
  target: number;
  /** Cómo se ve hoy y cómo se vería al aceptar. */
  now: ThemeTokens;
  next: ThemeTokens;
}

/**
 * Lo guardado sobre el tema de fábrica de hoy, o `null` si no hay nada que aceptar. Un tema que no
 * se leyó entero tampoco se ofrece: aceptar lo guardaría de nuevo, y lo que no se pudo leer se
 * perdería. Ese ya se avisa en el registro (`theme.unreadable`).
 */
function onOffer(stored: unknown) {
  const read = readStoredTheme(stored);
  if (read.ignored.length > 0) return null;
  const next = onCurrentFactoryTheme(read.theme);
  return next ? { now: read.theme, next } : null;
}

/** El tema de fábrica nuevo que el espacio puede aceptar, o `null` si no hay ninguno. */
export async function factoryThemeOffer(
  db: Database,
  workspaceId: string,
): Promise<FactoryThemeOffer | null> {
  const [row] = await db
    .select({ tokens: theme.tokens })
    .from(theme)
    .where(isDefaultOf(workspaceId))
    .limit(1);
  const offer = row ? onOffer(row.tokens) : null;
  if (!row || !offer) return null;
  return {
    version: themeVersion(row.tokens),
    target: CURRENT_FACTORY_THEME,
    now: resolveStoredTheme(offer.now),
    next: resolveStoredTheme(offer.next),
  };
}

/**
 * Pasa el tema de un espacio al tema de fábrica de hoy, con sus cambios intactos. Pide
 * `appearance.edit`. Vale solo para lo que la persona miró: si el tema guardado o el de fábrica
 * cambiaron mientras tanto, no cambia nada y lo dice (`theme_changed`). Deja su fila de auditoría en
 * la misma transacción, con el tema entero de antes.
 */
export async function acceptFactoryTheme(
  db: Database,
  actor: Actor,
  request: { workspaceId: string; version: string; target: number },
): Promise<void> {
  const { workspaceId, version, target } = request;
  assertCan(actor, "appearance.edit", { type: "workspace", workspaceId });
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: theme.id, tokens: theme.tokens })
      .from(theme)
      .where(isDefaultOf(workspaceId))
      .for("update");
    if (!row) throw new AppError("not_found", "Theme not found");
    const offer = onOffer(row.tokens);
    if (!offer || target !== CURRENT_FACTORY_THEME || version !== themeVersion(row.tokens)) {
      throw new AppError("conflict", "The theme changed since it was reviewed", {
        details: { reason: "theme_changed" },
      });
    }
    const tokens = themeDocument.serialize(offer.next);
    await tx.update(theme).set({ tokens }).where(eq(theme.id, row.id));
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "theme.factory_accepted",
      entityType: "theme",
      entityId: row.id,
      // Bajo `theme` y no `tokens`: la auditoría tapa lo que tiene nombre de secreto.
      before: { theme: row.tokens },
      after: { theme: tokens },
    });
  });
}
