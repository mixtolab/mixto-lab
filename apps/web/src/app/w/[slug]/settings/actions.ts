"use server";

/**
 * Actions of settings, members and invitations. Each one reads the session and the actor again
 * (getWorkspaceContext) and decides with `can` / `decideMemberChange`: what the screen shows is not
 * what gives permission.
 */
import { createLogger, isAppError } from "@mixto/core";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { notFound, redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { identifyWithPassword } from "@/app/account/identify";
import type { IdentifyState } from "@/app/account/types";
import { workspaceHref } from "@/lib/nav";
import {
  type FieldErrors,
  fieldErrors,
  settingsFromForm,
  workspaceSettingsSchema,
} from "@/lib/workspace-settings";
import { getWorkspaceContext, type WorkspaceContext } from "@/server/access";
import {
  createAgentKeyFromSettings,
  parseAgentKeyForm,
  parseAgentSettings,
  updateAgentSettings,
} from "@/server/agent-settings";
import { removeAnalystSettings, saveAnalystSettings } from "@/server/analyst-settings";
import { getPresentedSession, normalizeEmail, revokeUserSessions } from "@/server/auth";
import { clientAddress } from "@/server/auth/address";
import { revokeAgentGrant } from "@/server/auth/agent-grants";
import { registerActionDenied } from "@/server/auth/denied";
import { getResetSetup, reachProvider } from "@/server/auth/instance";
import { createResetLinkAsAdmin, resetLink } from "@/server/auth/password-reset";
import { LOGIN_PATH } from "@/server/auth/paths";
import { PASSWORD_RESET_TTL_MS } from "@/server/auth/policy";
import { isProviderKind, type ProviderKind } from "@/server/auth/provider-kinds";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { isUniqueViolation, violatesConstraint } from "@/server/db-errors";
import { createInvitation, revokeInvitation } from "@/server/invitations";
import { getMailer } from "@/server/mail";
import { closeMemberSessions, removeMember, setMemberRole } from "@/server/members";
import { getSecretBox } from "@/server/secrets";
import {
  type ProviderChange,
  removeProvider,
  saveProvider,
  setProviderEnabled,
} from "@/server/sign-in-settings";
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
  /** How many sessions of the member were closed. */
  closed?: number;
}

export interface AgentKeyState extends FormState {
  /** The key just created. It travels in this response only: nothing else has it whole. */
  created?: { id: string; name: string; key: string };
}

const KNOWN_REASONS = new Set([
  "tooManyKeys",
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
  "own_way_in",
  "provider_not_from_app",
  "provider_on",
]);

/** Notes a `403` of an action in the security log (ADR 0122). */
function noteDenied(error: unknown, ctx: WorkspaceContext): Promise<void> {
  return registerActionDenied(error, {
    userId: ctx.viewer.id,
    workspaceId: ctx.workspace.id,
    slug: ctx.workspace.slug,
  });
}

/**
 * Takes an error to a language key of `forms.errors`. The unexpected stays in the log, and a `403`
 * in the security log.
 */
async function errorKey(error: unknown, action: string, ctx: WorkspaceContext): Promise<string> {
  await noteDenied(error, ctx);
  if (isAppError(error)) {
    const reason = error.details.reason;
    if (typeof reason === "string" && KNOWN_REASONS.has(reason)) return reason;
    if (error.code === "forbidden") return "forbidden";
    if (error.code === "not_found") return "notFound";
  }
  // The database rejects leaving the workspace without an owner even if two changes arrive at once.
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

/** Saves one thing of the agents' settings and leaves the rest as it is (ADR 0318). */
async function changeAgentSettings(
  slug: string,
  change: Parameters<typeof parseAgentSettings>[0],
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await updateAgentSettings(getDb(), ctx.actor, ctx.workspace.id, parseAgentSettings(change));
  } catch (error) {
    const field = isAppError(error) ? error.details.field : undefined;
    // Only a value that is not valid is shown next to its field; the rest goes through `errorKey`.
    if (field === "retentionDays" || field === "callsPerDay") {
      return { errors: { [field]: "invalid" } };
    }
    return { errors: { form: await errorKey(error, "agent_settings.update", ctx) } };
  }
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/agents"));
  return { errors: {}, saved: true };
}

/** Turns the agents' door on or off (ADR 0281). */
export async function setAgentsEnabledAction(slug: string, enabled: boolean): Promise<FormState> {
  return changeAgentSettings(slug, { enabled });
}

/** Sets one of the two numbers. Empty leaves the factory value; what is not an integer is not saved. */
export async function setAgentLimitAction(
  slug: string,
  field: "callsPerDay" | "retentionDays",
  value: string,
): Promise<FormState> {
  const raw = String(value).trim();
  const number = raw === "" ? null : /^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
  return changeAgentSettings(
    slug,
    field === "retentionDays" ? { retentionDays: number } : { callsPerDay: number },
  );
}

/**
 * Creates a key for an agent of whoever asks (ADR 0317). The whole key goes only in this response.
 * If the session has to confirm who it is again, nothing is created and the screen asks for it.
 */
export async function createAgentKeyAction(
  slug: string,
  _prev: AgentKeyState,
  form: FormData,
): Promise<AgentKeyState> {
  const ctx = await getWorkspaceContext(slug);
  const screen = workspaceHref(ctx.workspace.slug, "/settings/agents");
  const parsed = parseAgentKeyForm({
    name: text(form, "name"),
    scope: text(form, "scope"),
    expiresInDays: text(form, "expiresInDays"),
  });
  if (!parsed.ok) return { errors: parsed.errors };
  const presented = await getPresentedSession();
  if (!presented) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(screen)}`);
  try {
    const { key, grant } = await createAgentKeyFromSettings(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      session: { sessionId: presented.current.session.id, sessionToken: presented.token },
      ...parsed.key,
    });
    revalidatePath(screen);
    return { errors: {}, created: { id: grant.id, name: grant.name, key } };
  } catch (error) {
    if (isAppError(error) && error.details.reason === "identifyFirst") {
      // The term ran out while the form was open: the screen is rebuilt and asks for it again.
      revalidatePath(screen);
      return { errors: {} };
    }
    return { errors: { form: await errorKey(error, "agent_grant.create", ctx) } };
  }
}

/** Confirms with the password who is asking, to create keys for a few minutes (ADR 0117). */
export async function identifyForAgentKeysAction(
  slug: string,
  _prev: IdentifyState,
  form: FormData,
): Promise<IdentifyState> {
  const ctx = await getWorkspaceContext(slug);
  return identifyWithPassword(form, workspaceHref(ctx.workspace.slug, "/settings/agents"));
}

/** Revokes a key: the next call of its agent does not get in. */
export async function revokeAgentKeyAction(
  slug: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await revokeAgentGrant(getDb(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      grantId: text(form, "grantId"),
    });
  } catch (error) {
    return { errors: { form: await errorKey(error, "agent_grant.revoke", ctx) } };
  }
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/agents"));
  return { errors: {}, saved: true };
}

/**
 * Moves the workspace theme to today's factory one, if it is still the one the person looked at (ADR
 * 0276).
 */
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
 * Generates the link for a member to choose another password. It is the way of an installation
 * without mail. The link is shown only once; only its hash stays in the database.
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
      { mailConfigured: getMailer() !== null, ...(await getResetSetup()) },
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
 * Closes all the sessions of a member without removing them from the workspace (ADR 0060). The
 * person signs in again whenever they want; if it was a theft, whoever has their device is left
 * out.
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
    // One's own are closed from the account, which leaves the session of whoever asks alive. It is
    // a 403.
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
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/analyst"));
  return { errors: {}, saved: true };
}

/** Deletes the key: the pages stop showing the analyst. */
export async function removeAnalystAction(slug: string): Promise<void> {
  const ctx = await getWorkspaceContext(slug);
  await removeAnalystSettings({ db: getDb() }, ctx.actor, ctx.workspace.id);
  revalidatePath(workspaceHref(ctx.workspace.slug, "/settings/analyst"));
}

export interface SignInProviderState extends FormState {
  /** What was typed, to not lose it. The secret never comes back. */
  typed?: { clientId: string; teamId: string; issuer: string; name: string };
  /** How many people would be left without a way in: it is done if it is asked for again. */
  leavesOut?: number;
}

const signInDeps = () => ({
  db: getDb(),
  box: getSecretBox(),
  config: getConfig(),
  reach: reachProvider,
});

/** The sign-in screen changes too, and the list of Settings says what is on. */
function afterProviderChange(change: ProviderChange, ctx: WorkspaceContext): SignInProviderState {
  if (!change.ok) return { errors: {}, leavesOut: change.leavesOut };
  revalidatePath(workspaceHref(ctx.workspace.slug), "layout");
  return { errors: {}, saved: true };
}

/** The kind comes from the browser with the rest: only the three there are. */
function kindOr404(kind: string): ProviderKind {
  if (!isProviderKind(kind)) notFound();
  return kind;
}

/** Tries the keys of a provider and, if they are good, saves them and turns it on (ADR 0383). */
export async function saveSignInProviderAction(
  slug: string,
  kind: string,
  _prev: SignInProviderState,
  form: FormData,
): Promise<SignInProviderState> {
  const ctx = await getWorkspaceContext(slug);
  const typed = {
    clientId: text(form, "clientId"),
    teamId: text(form, "teamId"),
    issuer: text(form, "issuer"),
    name: text(form, "name"),
  };
  try {
    const change = await saveProvider(
      signInDeps(),
      ctx.actor,
      ctx.workspace.id,
      kindOr404(kind),
      { ...typed, keyId: text(form, "keyId"), secret: text(form, "secret") },
      text(form, "confirmed") === "1",
    );
    return { ...afterProviderChange(change, ctx), typed };
  } catch (error) {
    unstable_rethrow(error);
    const { field, problem } = isAppError(error) ? error.details : {};
    if (typeof field === "string" && typeof problem === "string") {
      return { errors: { [field]: problem }, typed };
    }
    return { errors: { form: await errorKey(error, "sign_in_provider.save", ctx) }, typed };
  }
}

/** Turns a provider on or off, without forgetting its keys. */
export async function turnSignInProviderAction(
  slug: string,
  kind: string,
  _prev: SignInProviderState,
  form: FormData,
): Promise<SignInProviderState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    const change = await setProviderEnabled(
      signInDeps(),
      ctx.actor,
      ctx.workspace.id,
      kindOr404(kind),
      text(form, "on") === "1",
      text(form, "confirmed") === "1",
    );
    return afterProviderChange(change, ctx);
  } catch (error) {
    unstable_rethrow(error);
    return { errors: { form: await errorKey(error, "sign_in_provider.turn", ctx) } };
  }
}

/** Forgets a provider that is off, with its keys. */
export async function removeSignInProviderAction(
  slug: string,
  kind: string,
  _prev: SignInProviderState,
  _form: FormData,
): Promise<SignInProviderState> {
  const ctx = await getWorkspaceContext(slug);
  try {
    await removeProvider(signInDeps(), ctx.actor, ctx.workspace.id, kindOr404(kind));
  } catch (error) {
    unstable_rethrow(error);
    return { errors: { form: await errorKey(error, "sign_in_provider.remove", ctx) } };
  }
  return afterProviderChange({ ok: true }, ctx);
}
