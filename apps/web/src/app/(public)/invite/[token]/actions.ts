"use server";

import { createLogger, isAppError } from "@mixto/core";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { workspaceHref } from "@/lib/nav";
import { fieldErrors } from "@/lib/workspace-settings";
import {
  createUserWithPassword,
  getSession,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordErrorKey,
  startSession,
} from "@/server/auth";
import { registerActionDenied } from "@/server/auth/denied";
import { usesSecureCookies } from "@/server/auth/instance";
import {
  LAST_WAY_ATTRIBUTES,
  LAST_WAY_COOKIE,
  LAST_WAY_PASSWORD,
} from "@/server/auth/pass-cookies";
import { invitePath } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { acceptInvitation } from "@/server/invitations";
import type { AcceptState } from "./types";

const accountSchema = z.object({
  name: z.string().trim().min(1, "required").max(120, "tooLong"),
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
 * Accepts the invitation and leaves the person inside the workspace with their role. If they had no
 * account, it creates it with what they typed; if they already had it, they have to be signed in
 * with it.
 */
export async function acceptInvitationAction(
  token: string,
  _prev: AcceptState,
  form: FormData,
): Promise<AcceptState> {
  const current = await getSession();
  const name = text(form, "name");
  const account = current
    ? null
    : accountSchema.safeParse({
        name,
        password: text(form, "password"),
      });
  if (account && !account.success) return { name, errors: fieldErrors(account.error) };

  let result: { userId: string; workspaceSlug: string };
  try {
    result = await acceptInvitation(getDb(), {
      token,
      signedInUserId: current?.user.id ?? null,
      newAccount: account?.success
        ? (tx, email) =>
            createUserWithPassword(tx, {
              email,
              name: account.data.name,
              password: account.data.password,
            })
        : null,
    });
  } catch (error) {
    // A 403 here is signing in with another account than that of the invitation: it is noted (ADR
    // 0122).
    await registerActionDenied(error, { userId: current?.user.id ?? null });
    if (isAppError(error) && (error.code === "not_found" || error.code === "forbidden")) {
      // The link no longer serves or belongs to another person: the page explains it on reloading.
      redirect(invitePath(token));
    }
    // The password is one of the common ones or is built with the email or the name: which is said.
    const password = passwordErrorKey(error);
    if (password) return { name, errors: { password } };
    createLogger().error("invitation.accept_failed", { error });
    return { name, errors: { form: "unexpected" } };
  }

  if (!current) {
    await startSession(result.userId);
    (await cookies()).set(LAST_WAY_COOKIE, LAST_WAY_PASSWORD, {
      ...LAST_WAY_ATTRIBUTES,
      secure: usesSecureCookies(),
    });
  }
  redirect(workspaceHref(result.workspaceSlug));
}
