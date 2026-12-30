"use server";

/**
 * Account actions (ADR 0060). Each one reads the session from the cookie again: the person and
 * their session come from there, never from the form. Without a session, to sign in. Seeing and
 * closing sessions asks for having identified again recently (ADR 0117): with the password here
 * (`identifyAction`) or with the provider, through the route that starts its sign-in.
 */
import { createLogger, isAppError } from "@mixto/core";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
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
import { changeOwnPassword, closeOwnSessions, type SessionRef } from "@/server/auth/account";
import { clientAddress } from "@/server/auth/address";
import { ACCOUNT_PATH, LOGIN_PATH } from "@/server/auth/paths";
import { renderPasswordChangedMail } from "@/server/auth/reset-mail";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
import { identifyWithPassword } from "./identify";
import type { IdentifyState, PasswordState, SessionsState } from "./types";

const passwordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "required")
      .max(PASSWORD_MAX_LENGTH + 1, "tooLong"),
    password: z
      .string()
      .min(PASSWORD_MIN_LENGTH, "passwordShort")
      .max(PASSWORD_MAX_LENGTH, "tooLong"),
    passwordConfirm: z.string(),
  })
  .refine((v) => v.password === v.passwordConfirm, {
    path: ["passwordConfirm"],
    message: "passwordMismatch",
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
async function sessionOrSignIn(): Promise<SessionRef> {
  const presented = await getPresentedSession();
  if (!presented) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);
  return {
    userId: presented.current.user.id,
    sessionId: presented.current.session.id,
    sessionToken: presented.token,
  };
}

const signInAgain = (): never => redirect(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);

/**
 * Changes the password of whoever asks, with the current one. Leaves this session open, with a new token and
 * its cookie in the response, and closes the others. With mail configured, it notifies the account's mailbox
 * in case it was not its owner.
 */
export async function changePasswordAction(
  _previous: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const current = await sessionOrSignIn();
  const parsed = passwordSchema.safeParse({
    currentPassword: text(form, "currentPassword"),
    password: text(form, "password"),
    passwordConfirm: text(form, "passwordConfirm"),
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
        return signInAgain();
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
  revalidatePath(ACCOUNT_PATH);
  return { errors: {}, sessionsClosed: result.sessionsClosed };
}

/**
 * Identify again with the password, to see and close the sessions for a few minutes (SA-15, ADR
 * 0117).
 */
export async function identifyAction(
  _previous: IdentifyState,
  form: FormData,
): Promise<IdentifyState> {
  return identifyWithPassword(form, ACCOUNT_PATH);
}

/**
 * Closes one of the other sessions of whoever asks (`only`) or all the others (`others`). Not one's
 * own: for that there is signing out. Before that this session has to have identified again
 * recently (SA-15, ADR 0117); if not, it closes nothing and the screen asks for it again.
 */
export async function closeSessionsAction(
  _previous: SessionsState,
  form: FormData,
): Promise<SessionsState> {
  const current = await sessionOrSignIn();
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
        return signInAgain();
      case "identify_first":
        // The term ran out: the screen is rebuilt and asks to identify again.
        revalidatePath(ACCOUNT_PATH);
        return { errors: {} };
    }
  }
  revalidatePath(ACCOUNT_PATH);
  return { errors: {}, closed: result.closed };
}
