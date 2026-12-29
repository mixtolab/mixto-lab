"use server";

/**
 * Acciones de ajustes, miembros e invitaciones. Cada una vuelve a leer la sesión y el actor
 * (getWorkspaceContext) y decide con `can` / `decideMemberChange`: lo que muestra la pantalla no
 * es lo que da el permiso.
 */
import { createLogger, isAppError } from "@mixto/core";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { workspaceHref } from "@/lib/nav";
import {
  type FieldErrors,
  fieldErrors,
  settingsFromForm,
  workspaceSettingsSchema,
} from "@/lib/workspace-settings";
import { getWorkspaceContext, type WorkspaceContext } from "@/server/access";
import { parseAgentSettings, updateAgentSettings } from "@/server/agent-settings";
import { removeAnalystSettings, saveAnalystSettings } from "@/server/analyst-settings";
import { normalizeEmail, revokeUserSessions } from "@/server/auth";
import { clientAddress } from "@/server/auth/address";
import { registerActionDenied } from "@/server/auth/denied";
import { getOidc } from "@/server/auth/instance";
import { createResetLinkAsAdmin, resetLink } from "@/server/auth/password-reset";
import { PASSWORD_RESET_TTL_MS } from "@/server/auth/policy";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { isUniqueViolation, violatesConstraint } from "@/server/db-errors";
import { createInvitation, revokeInvitation } from "@/server/invitations";
import { getMailer } from "@/server/mail";
import { closeMemberSessions, removeMember, setMemberRole } from "@/server/members";
import { getSecretBox } from "@/server/secrets";
import { acceptFactoryTheme } from "@/server/theme";
import { updateWorkspaceSettings } from "@/server/workspaces";

export interface FormState {
  errors: FieldErrors;
  saved?: boolean;
}

export interface InviteState extends FormState {
  created?: { email: string; link: string };
}

export interface ResetLinkState extends FormState {
  created?: { email: string; link: string; minutes: number };
}

export interface CloseSessionsState extends FormState {
  /** Cuántas sesiones del miembro se cerraron. */
  closed?: number;
}

const KNOWN_REASONS = new Set([
  "last_owner",
  "role_exceeds_actor",
  "target_exceeds_actor",
  "unknown_role",
  "alreadyMember",
  "self_target",
  "member_of_other_workspace",
  "mail_configured",
  "signs_in_with_provider",
  "theme_changed",
]);

/** Anota un `403` de una acción en el registro de seguridad (ADR 0122). */
function noteDenied(error: unknown, ctx: WorkspaceContext): Promise<void> {
  return registerActionDenied(error, {
    userId: ctx.viewer.id,
    workspaceId: ctx.workspace.id,
    slug: ctx.workspace.slug,
  });
}

/**
 * Lleva un error a una clave de idioma de `forms.errors`. Lo inesperado queda en el registro, y un
 * `403` en el registro de seguridad.
 */
async function errorKey(error: unknown, action: string, ctx: WorkspaceContext): Promise<string> {
  await noteDenied(error, ctx);
  if (isAppError(error)) {
    const reason = error.details.reason;
    if (typeof reason === "string" && KNOWN_REASONS.has(reason)) return reason;
    if (error.code === "forbidden") return "forbidden";
    if (error.code === "not_found") return "notFound";
  }
  // La base rechaza dejar el espacio sin propietario aunque dos cambios lleguen a la vez.
  if (violatesConstraint(error, "member_keep_one_owner")) return "last_owner";
  createLogger().error(`${action}.failed`, { error });
  return "unexpected";
}

function text(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

export async function updateGeneralAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  const parsed = workspaceSettingsSchema.safeParse(settingsFromForm(form));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  let newSlug: string;
  try {
    const { after } = await updateWorkspaceSettings(
      getDb(),
      ctx.actor,
      ctx.workspace.id,
      parsed.data,
    );
    newSlug = after.slug;
  } catch (error) {
    if (isUniqueViolation(error, "workspace_slug_unique")) return { errors: { slug: "slugTaken" } };
    return { errors: { form: await errorKey(error, "workspace.update", ctx) } };
  }
  if (newSlug !== ctx.workspace.slug) redirect(workspaceHref(newSlug, "/settings/general"));
  revalidatePath(workspaceHref(newSlug), "layout");
  return { errors: {}, saved: true };
}

/**
 * Enciende o apaga la puerta de los agentes y fija su tope diario (ADR 0281). Un tope vacío deja
 * el valor de fábrica.
 */
export async function updateAgentSettingsAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  // Un campo vacío deja el valor de fábrica; lo que no es un entero no se guarda.
  const whole = (key: string): number | null => {
    const raw = text(form, key).trim();
    return raw === "" ? null : /^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
  };
  const errors: FieldErrors = {};
  let settings: ReturnType<typeof parseAgentSettings> | undefined;
  try {
    settings = parseAgentSettings({
      enabled: form.get("enabled") === "on",
      callsPerDay: whole("callsPerDay"),
      retentionDays: whole("retentionDays"),
    });
  } catch (error) {
    const field = isAppError(error) ? error.details.field : undefined;
    // Solo un valor que no vale se muestra junto a su campo; lo demás pasa por `errorKey`.
    if (field !== "retentionDays" && field !== "callsPerDay") {
      return { errors: { form: await errorKey(error, "agent_settings.update", ctx) } };
    }
    errors[field] = "invalid";
  }
  if (!settings) return { errors };
  try {
    await updateAgentSettings(getDb(), ctx.actor, ctx.workspace.id, settings);
  } catch (error) {
    return { errors: { form: await errorKey(error, "agent_settings.update", ctx) } };
  }
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/agents"));
  return { errors: {}, saved: true };
}

/** Pasa el tema del espacio al de fábrica de hoy, si sigue siendo el que la persona miró (ADR 0276). */
export async function acceptFactoryThemeAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await acceptFactoryTheme(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      version: text(form, "version"),
      target: Number(text(form, "target")),
    });
  } catch (error) {
    return { errors: { form: await errorKey(error, "theme.accept", ctx) } };
  }
  revalidatePath(workspaceHref(slug), "layout");
  return { errors: {}, saved: true };
}

export async function changeRoleAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await setMemberRole(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      userId: text(form, "userId"),
      role: text(form, "role"),
    });
  } catch (error) {
    return { errors: { form: await errorKey(error, "member.setRole", ctx) } };
  }
  revalidatePath(workspaceHref(slug), "layout");
  return { errors: {}, saved: true };
}

export async function removeMemberAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await removeMember(
      getDb(),
      ctx.actor,
      { workspaceId: ctx.workspace.id, userId: text(form, "userId") },
      revokeUserSessions,
    );
  } catch (error) {
    return { errors: { form: await errorKey(error, "member.remove", ctx) } };
  }
  revalidatePath(workspaceHref(slug), "layout");
  return { errors: {}, saved: true };
}

const inviteSchema = z.object({
  email: z.string().trim().max(254, "tooLong").email("email"),
  role: z.string().min(1, "required").max(64, "tooLong"),
});

export async function inviteAction(
  slug: string,
  _prev: InviteState,
  form: FormData,
): Promise<InviteState> {
  const ctx = await getWorkspaceContext(slug);
  const parsed = inviteSchema.safeParse({ email: text(form, "email"), role: text(form, "role") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const email = normalizeEmail(parsed.data.email);
  try {
    const { token } = await createInvitation(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      email,
      role: parsed.data.role,
    });
    revalidatePath(workspaceHref(slug), "layout");
    const link = new URL(`/invite/${token}`, getConfig().APP_URL).toString();
    return { errors: {}, created: { email, link } };
  } catch (error) {
    return { errors: { form: await errorKey(error, "invitation.create", ctx) } };
  }
}

export async function revokeInvitationAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await revokeInvitation(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      invitationId: text(form, "invitationId"),
    });
  } catch (error) {
    return { errors: { form: await errorKey(error, "invitation.revoke", ctx) } };
  }
  revalidatePath(workspaceHref(slug), "layout");
  return { errors: {}, saved: true };
}

/**
 * Genera el enlace para que un miembro elija otra contraseña. Es el camino de una instalación
 * sin correo. El enlace se muestra una sola vez; en la base queda solo su hash.
 */
export async function createResetLinkAction(
  slug: string,
  _prev: ResetLinkState,
  form: FormData,
): Promise<ResetLinkState> {
  const ctx = await getWorkspaceContext(slug);
  const config = getConfig();
  try {
    const created = await createResetLinkAsAdmin(
      getDb(),
      ctx.actor,
      {
        workspaceId: ctx.workspace.id,
        userId: text(form, "userId"),
        address: clientAddress(await headers(), config),
      },
      { mailConfigured: getMailer() !== null, providerConfigured: getOidc() !== null },
    );
    return {
      errors: {},
      created: {
        email: created.email,
        link: resetLink(config.APP_URL, created.token),
        minutes: Math.round(PASSWORD_RESET_TTL_MS / 60_000),
      },
    };
  } catch (error) {
    return { errors: { form: await errorKey(error, "passwordReset.create", ctx) } };
  }
}

/**
 * Cierra todas las sesiones de un miembro sin quitarlo del espacio (ADR 0060). La persona
 * vuelve a entrar cuando quiera; si fue un robo, quien tenga su equipo queda fuera.
 */
export async function closeMemberSessionsAction(
  slug: string,
  _prev: CloseSessionsState,
  form: FormData,
): Promise<CloseSessionsState> {
  const ctx = await getWorkspaceContext(slug);
  const config = getConfig();
  try {
    const closed = await closeMemberSessions(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      userId: text(form, "userId"),
      address: clientAddress(await headers(), config),
    });
    return { errors: {}, closed: closed.sessionsClosed };
  } catch (error) {
    // Las propias se cierran desde la cuenta, que deja viva la sesión de quien pide. Es un 403.
    await noteDenied(error, ctx);
    if (isAppError(error) && error.details.reason === "self_target") {
      return { errors: { form: "ownSessions" } };
    }
    return { errors: { form: await errorKey(error, "member.closeSessions", ctx) } };
  }
}

/** The model and key of the analyst (ADR 0300). The key goes one way: it is never sent back. */
export async function saveAnalystAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  const limit = text(form, "questionsPerDay").trim();
  try {
    await saveAnalystSettings({ db: getDb(), box: getSecretBox() }, ctx.actor, ctx.workspace.id, {
      provider: text(form, "provider"),
      model: text(form, "model"),
      apiKey: text(form, "apiKey"),
      questionsPerDay: limit === "" ? null : /^\d{1,9}$/.test(limit) ? Number(limit) : Number.NaN,
    });
  } catch (error) {
    const field = isAppError(error) ? error.details.field : undefined;
    if (typeof field === "string") return { errors: { [field]: "invalid" } };
    return { errors: { form: await errorKey(error, "analyst_settings.update", ctx) } };
  }
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/agents"));
  return { errors: {}, saved: true };
}

/** Deletes the key: the pages stop showing the analyst. */
export async function removeAnalystAction(slug: string): Promise<void> {
  const ctx = await getWorkspaceContext(slug);
  await removeAnalystSettings({ db: getDb() }, ctx.actor, ctx.workspace.id);
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/agents"));
}
