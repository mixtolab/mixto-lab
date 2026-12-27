"use server";

import { createLogger, isAppError } from "@mixto/core";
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
import { getDb } from "@/server/db";
import { acceptInvitation } from "@/server/invitations";
import type { AcceptState } from "./types";

const accountSchema = z
  .object({
    name: z.string().trim().min(1, "required").max(120, "tooLong"),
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
 * Acepta la invitación y deja a la persona dentro del espacio con su rol. Si no tenía cuenta, la
 * crea con lo que escribió; si ya la tenía, tiene que estar dentro con ella.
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
        passwordConfirm: text(form, "passwordConfirm"),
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
    // Un 403 aquí es entrar con otra cuenta que la de la invitación: se anota (ADR 0122).
    await registerActionDenied(error, { userId: current?.user.id ?? null });
    if (isAppError(error) && (error.code === "not_found" || error.code === "forbidden")) {
      // El enlace ya no sirve o es de otra persona: la página lo explica al recargar.
      redirect(`/invite/${encodeURIComponent(token)}`);
    }
    // La contraseña es de las comunes o se arma con el correo o el nombre: se dice cuál.
    const password = passwordErrorKey(error);
    if (password) return { name, errors: { password } };
    createLogger().error("invitation.accept_failed", { error });
    return { name, errors: { form: "unexpected" } };
  }

  if (!current) await startSession(result.userId);
  redirect(workspaceHref(result.workspaceSlug));
}
