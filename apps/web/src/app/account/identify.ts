/**
 * Identify again with the password (SA-15, ADR 0117), for the action of any screen that asks for it:
 * the sessions of the account and the keys of the agents (ADR 0317). This session gets a new token:
 * the new cookie goes in the response. Failures count on this session, together with those of the
 * password change.
 */
import { createLogger } from "@mixto/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getPresentedSession, issueSessionCookie } from "@/server/auth";
import { reidentifyWithPassword } from "@/server/auth/account";
import { LOGIN_PATH } from "@/server/auth/paths";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import type { IdentifyState } from "./types";

/** `screen` is the path that asks for it: it is rebuilt, or returned to after signing in. */
export async function identifyWithPassword(form: FormData, screen: string): Promise<IdentifyState> {
  const signInAgain = (): never => redirect(`${LOGIN_PATH}?next=${encodeURIComponent(screen)}`);
  const presented = await getPresentedSession();
  if (!presented) return signInAgain();
  const currentPassword = form.get("currentPassword");
  if (typeof currentPassword !== "string" || currentPassword === "") {
    return { errors: { currentPassword: "required" } };
  }
  const logger = createLogger({ level: getConfig().LOG_LEVEL });
  let result: Awaited<ReturnType<typeof reidentifyWithPassword>>;
  try {
    result = await reidentifyWithPassword(
      { db: getDb(), logger, issueSessionCookie },
      {
        userId: presented.current.user.id,
        sessionId: presented.current.session.id,
        sessionToken: presented.token,
        currentPassword,
      },
    );
  } catch (error) {
    logger.error("auth.reidentify_failed", { error });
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
      case "session_closed":
        return signInAgain();
    }
  }
  // The screen is rebuilt, now identified: it reads the new cookie (ADR 0112, point 3).
  revalidatePath(screen);
  return { errors: {} };
}
