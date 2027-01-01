"use server";

/**
 * Account actions (ADR 0060). Each one reads the session from the cookie again: the person and
 * their session come from there, never from the form. `screen` is the path that shows the form, the
 * same in Settings of any workspace as outside them (ADR 0382): it is rebuilt, or returned to after
 * signing in. It comes from the browser, so it is only followed if it is of this app. Without a
 * session, to sign in. Seeing and
 * closing sessions asks for having identified again recently (ADR 0117): with the password here
 * (`identifyAction`) or with the provider, through the route that starts its sign-in.
 */
import { createLogger, isAppError } from "@mixto/core";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { fieldErrors } from "@/lib/workspace-settings";
import {
  getPresentedSession,
  issueSessionCookie,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordErrorKey,
} from "@/server/auth";
import {
  changeOwnName,
  changeOwnPassword,
  closeOwnSessions,
  createOwnPassword,
  type SessionRef,
} from "@/server/auth/account";
import { clientAddress } from "@/server/auth/address";
import { disconnectProvider } from "@/server/auth/identities";
import { getSignInProviders } from "@/server/auth/instance";
import { LOGIN_PATH, safeReturnPath } from "@/server/auth/paths";
import { renderPasswordChangedMail } from "@/server/auth/reset-mail";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
import { identifyWithPassword } from "./identify";
import type {
  DisconnectState,
  IdentifyState,
  NameState,
  PasswordState,
  SessionsState,
} from "./types";

const passwordSchema = z.object({
  currentPassword: z
    .string()
    .min(1, "required")
    .max(PASSWORD_MAX_LENGTH + 1, "tooLong"),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, "passwordShort")
    .max(PASSWORD_MAX_LENGTH, "tooLong"),
});

function text(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

/**
 * The session of whoever asks, with the token its cookie brought: seeing, closing and the mark
 * check that the session still has that token (ADR 0117). If it no longer has a session, it signs
 * in again and then arrives here again.
 */
async function sessionOrSignIn(screen: string): Promise<SessionRef> {
  const presented = await getPresentedSession();
  if (!presented) return signInAgain(screen);
  return {
    userId: presented.current.user.id,
    sessionId: presented.current.session.id,
    sessionToken: presented.token,
  };
}

const signInAgain = (screen: string): never =>
  redirect(`${LOGIN_PATH}?next=${encodeURIComponent(safeReturnPath(screen))}`);

/** Changes the name of whoever asks, in all their workspaces. */
export async function changeNameAction(
  screen: string,
  _previous: NameState,
  form: FormData,
): Promise<NameState> {
  const current = await sessionOrSignIn(screen);
  const config = getConfig();
  try {
    const result = await changeOwnName(getDb(), {
      userId: current.userId,
      name: text(form, "name"),
      address: clientAddress(await headers(), config),
    });
    if (!result.ok) return signInAgain(screen);
    // The name is seen in the frame of the workspace too, not only on this screen.
    revalidatePath("/", "layout");
    return { errors: {}, saved: result.name };
  } catch (error) {
    if (isAppError(error) && error.code === "validation_failed") {
      return { errors: { name: error.details.problem === "empty" ? "required" : "tooLong" } };
    }
    // A redirect is an exception too: it goes on.
    unstable_rethrow(error);
    createLogger({ level: config.LOG_LEVEL }).error("auth.name_change_failed", { error });
    return { errors: { form: "unexpected" } };
  }
}

/**
 * Changes the password of whoever asks, with the current one. Leaves this session open, with a new token and
 * its cookie in the response, and closes the others. With mail configured, it notifies the account's mailbox
 * in case it was not its owner.
 */
export async function changePasswordAction(
  screen: string,
  _previous: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const current = await sessionOrSignIn(screen);
  const parsed = passwordSchema.safeParse({
    currentPassword: text(form, "currentPassword"),
    password: text(form, "password"),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let result: Awaited<ReturnType<typeof changeOwnPassword>>;
  try {
    result = await changeOwnPassword(
      { db: getDb(), logger, issueSessionCookie },
      {
        userId: current.userId,
        sessionId: current.sessionId,
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.password,
        address: clientAddress(await headers(), config),
      },
    );
  } catch (error) {
    if (isAppError(error) && error.code === "validation_failed") {
      return { errors: { password: passwordErrorKey(error) ?? "invalid" } };
    }
    logger.error("auth.password_change_failed", { error });
    return { errors: { form: "unexpected" } };
  }

  if (!result.ok) {
    switch (result.reason) {
      case "wrong_password":
        return { errors: { currentPassword: "wrongPassword" } };
      case "too_many_attempts":
        return { errors: {}, blockedMinutes: Math.ceil(result.retryAfterSeconds / 60) };
      case "no_password":
        return { errors: { form: "noLocalPassword" } };
      case "changed_meanwhile":
        return { errors: { currentPassword: "passwordChangedMeanwhile" } };
      case "session_closed":
        return signInAgain(screen);
    }
  }

  const mailer = getMailer();
  if (mailer) {
    // Notice to the account's mailbox, in case it was not its owner. If it fails, the change is
    // already done.
    const notice = { to: result.email, name: result.name, locale: result.locale };
    after(async () => {
      try {
        await mailer.send(await renderPasswordChangedMail(notice, config.APP_URL, "account"));
      } catch (error) {
        logger.error("auth.password_change_notice_failed", { error });
      }
    });
  }
  revalidatePath(safeReturnPath(screen));
  return { errors: {}, sessionsClosed: result.sessionsClosed };
}

/**
 * Gives a password to whoever signs in only with a provider (ADR 0383). There is no current one to
 * ask for: what it asks is that this session identified itself again recently (ADR 0117).
 */
export async function createPasswordAction(
  screen: string,
  _previous: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const current = await sessionOrSignIn(screen);
  const parsed = passwordSchema.shape.password.safeParse(text(form, "password"));
  if (!parsed.success) {
    return { errors: { password: parsed.error.issues[0]?.message ?? "invalid" } };
  }
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let result: Awaited<ReturnType<typeof createOwnPassword>>;
  try {
    result = await createOwnPassword(
      { db: getDb(), logger },
      {
        ...current,
        newPassword: parsed.data,
        address: clientAddress(await headers(), config),
      },
    );
  } catch (error) {
    if (isAppError(error) && error.code === "validation_failed") {
      return { errors: { password: passwordErrorKey(error) ?? "invalid" } };
    }
    logger.error("auth.password_create_failed", { error });
    return { errors: { form: "unexpected" } };
  }
  if (!result.ok && result.reason === "session_closed") return signInAgain(screen);
  // In the other two cases the screen is out of date: rebuilt, it asks for what is missing.
  revalidatePath(safeReturnPath(screen));
  if (!result.ok) return { errors: {} };
  const mailer = getMailer();
  if (mailer) {
    const notice = { to: result.email, name: result.name, locale: result.locale };
    after(async () => {
      try {
        await mailer.send(await renderPasswordChangedMail(notice, config.APP_URL, "created"));
      } catch (error) {
        logger.error("auth.password_create_notice_failed", { error });
      }
    });
  }
  return { errors: {}, created: true };
}

/** Removes a provider from what whoever asks signs in with (ADR 0383), and closes their other sessions. */
export async function disconnectProviderAction(
  screen: string,
  providerId: string,
  _previous: DisconnectState,
  _form: FormData,
): Promise<DisconnectState> {
  const current = await sessionOrSignIn(screen);
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let result: Awaited<ReturnType<typeof disconnectProvider>>;
  try {
    const providers = await getSignInProviders();
    const provider = providers.find(({ id }) => id === providerId);
    if (!provider) {
      revalidatePath(safeReturnPath(screen));
      return {};
    }
    result = await disconnectProvider(
      { db: getDb(), logger },
      current,
      provider.issuer,
      providers.map(({ issuer }) => issuer),
      clientAddress(await headers(), config),
    );
  } catch (error) {
    logger.error("auth.provider_disconnect_failed", { error });
    return { error: "unexpected" };
  }
  if (!result.ok && result.reason === "session_closed") return signInAgain(screen);
  revalidatePath(safeReturnPath(screen));
  if (result.ok) return { sessionsClosed: result.sessionsClosed };
  // Without a recent identification the screen, rebuilt, asks for it.
  return result.reason === "only_way_in" ? { error: "only_way_in" } : {};
}

/**
 * Identify again with the password, to see and close the sessions for a few minutes (SA-15, ADR
 * 0117).
 */
export async function identifyAction(
  screen: string,
  _previous: IdentifyState,
  form: FormData,
): Promise<IdentifyState> {
  return identifyWithPassword(form, safeReturnPath(screen));
}

/**
 * Closes one of the other sessions of whoever asks (`only`) or all the others (`others`). Not one's
 * own: for that there is signing out. Before that this session has to have identified again
 * recently (SA-15, ADR 0117); if not, it closes nothing and the screen asks for it again.
 */
export async function closeSessionsAction(
  screen: string,
  _previous: SessionsState,
  form: FormData,
): Promise<SessionsState> {
  const current = await sessionOrSignIn(screen);
  const only = text(form, "only");
  // The submission brings none of the close buttons: nothing is closed.
  if (only === "" && text(form, "others") === "") return { errors: {} };
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let result: Awaited<ReturnType<typeof closeOwnSessions>>;
  try {
    result = await closeOwnSessions(
      { db: getDb(), logger },
      {
        ...current,
        ...(only === "" ? {} : { only }),
        address: clientAddress(await headers(), config),
      },
    );
  } catch (error) {
    logger.error("auth.sessions_close_failed", { error });
    return { errors: { form: "unexpected" } };
  }
  if (!result.ok) {
    switch (result.reason) {
      // The session that asked was already closed, or its cookie is no longer that of the session:
      // it closed nothing. It goes to sign in; if its browser already has the new cookie, from
      // there it goes back to the account.
      case "session_closed":
        return signInAgain(screen);
      case "identify_first":
        // The term ran out: the screen is rebuilt and asks to identify again.
        revalidatePath(safeReturnPath(screen));
        return { errors: {} };
    }
  }
  revalidatePath(safeReturnPath(screen));
  return { errors: {}, closed: result.closed };
}
