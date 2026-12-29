"use server";

import { createLogger, isAppError } from "@mixto/core";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { fieldErrors } from "@/lib/workspace-settings";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordErrorKey } from "@/server/auth";
import { clientAddress } from "@/server/auth/address";
import { getOidc } from "@/server/auth/instance";
import { type CompletedReset, completePasswordReset } from "@/server/auth/password-reset";
import { LOGIN_PATH, RESET_PASSWORD_PATH } from "@/server/auth/paths";
import { renderPasswordChangedMail } from "@/server/auth/reset-mail";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
import type { ResetState } from "./types";

const passwordSchema = z
  .object({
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
 * Changes the password with the link. On finishing it leaves nobody signed in: the person signs in
 * with the new password, as proof that they know it.
 */
export async function resetPasswordAction(
  token: string,
  _previous: ResetState,
  form: FormData,
): Promise<ResetState> {
  const parsed = passwordSchema.safeParse({
    password: text(form, "password"),
    passwordConfirm: text(form, "passwordConfirm"),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let done: CompletedReset;
  try {
    done = await completePasswordReset(
      getDb(),
      {
        token,
        password: parsed.data.password,
        address: clientAddress(await headers(), config),
      },
      new Date(),
      { providerConfigured: getOidc() !== null },
    );
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") {
      // The link no longer serves: the page explains it on reloading.
      redirect(`${RESET_PASSWORD_PATH}/${encodeURIComponent(token)}`);
    }
    // The password is one of the common ones or is built with the email or the name: which is said,
    // and the link goes on serving.
    const password = passwordErrorKey(error);
    if (password) return { errors: { password } };
    logger.error("auth.password_reset.complete_failed", { error });
    return { errors: { form: "unexpected" } };
  }

  logger.info("auth.password_reset.completed", { userId: done.userId, origin: done.origin });
  const mailer = getMailer();
  if (mailer) {
    // Notice to the account's mailbox, in case it was not its owner. If it fails, the change is
    // already done.
    after(async () => {
      try {
        await mailer.send(
          await renderPasswordChangedMail(
            { to: done.email, name: done.name, locale: done.locale },
            config.APP_URL,
          ),
        );
      } catch (error) {
        logger.error("auth.password_reset.notice_failed", { error });
      }
    });
  }
  redirect(`${LOGIN_PATH}?reset=done`);
}
