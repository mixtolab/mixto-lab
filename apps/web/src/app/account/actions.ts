"use server";

/**
 * Acciones de la cuenta (ADR 0060). Cada una vuelve a leer la sesión de la cookie: la persona y
 * su sesión salen de ahí, nunca del formulario. Sin sesión, a entrar. Ver y cerrar sesiones pide
 * haber vuelto a identificarse hace poco (ADR 0117): con la contraseña aquí (`identifyAction`) o
 * con el proveedor, por la ruta que empieza su entrada.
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
import {
  changeOwnPassword,
  closeOwnSessions,
  reidentifyWithPassword,
  type SessionRef,
} from "@/server/auth/account";
import { clientAddress } from "@/server/auth/address";
import { ACCOUNT_PATH, LOGIN_PATH } from "@/server/auth/paths";
import { renderPasswordChangedMail } from "@/server/auth/reset-mail";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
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
 * La sesión de quien pide, con el token que trajo su cookie: ver, cerrar y la marca comprueban que
 * la sesión siga teniendo ese token (ADR 0117). Si ya no tiene sesión, vuelve a entrar y después
 * llega aquí de nuevo.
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
 * Cambia la contraseña de quien pide, con la actual. Deja abierta esta sesión, con un token nuevo
 * y su cookie en la respuesta, y cierra las demás. Con correo configurado, avisa a la casilla de la cuenta por si no fue su dueño.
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
    // Aviso a la casilla de la cuenta, por si no fue su dueño. Si falla, el cambio ya quedó.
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
 * Vuelve a identificarse con la contraseña, para ver y cerrar las sesiones por unos minutos (SA-15,
 * ADR 0117). Esta sesión estrena token: la cookie nueva va en la respuesta. Los fallos cuentan en
 * esta sesión, junto con los del cambio de contraseña.
 */
export async function identifyAction(
  _previous: IdentifyState,
  form: FormData,
): Promise<IdentifyState> {
  const current = await sessionOrSignIn();
  const currentPassword = text(form, "currentPassword");
  if (currentPassword === "") return { errors: { currentPassword: "required" } };
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let result: Awaited<ReturnType<typeof reidentifyWithPassword>>;
  try {
    result = await reidentifyWithPassword(
      { db: getDb(), logger, issueSessionCookie },
      { ...current, currentPassword },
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
  // La pantalla se vuelve a armar, ya con la lista: lee la cookie nueva (ADR 0112, punto 3).
  revalidatePath(ACCOUNT_PATH);
  return { errors: {} };
}

/**
 * Cierra una de las demás sesiones de quien pide (`only`) o todas las demás (`others`). La
 * propia no: para eso está salir. Antes esta sesión tiene que haber vuelto a identificarse hace
 * poco (SA-15, ADR 0117); si no, no cierra nada y la pantalla vuelve a pedirlo.
 */
export async function closeSessionsAction(
  _previous: SessionsState,
  form: FormData,
): Promise<SessionsState> {
  const current = await sessionOrSignIn();
  const only = text(form, "only");
  // El envío no trae ninguno de los botones de cierre: no se cierra nada.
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
      // La sesión que pidió ya estaba cerrada, o su cookie ya no es la de la sesión: no cerró
      // nada. Va a entrar; si su navegador ya tiene la cookie nueva, de ahí vuelve a la cuenta.
      case "session_closed":
        return signInAgain();
      case "identify_first":
        // Pasó el plazo: la pantalla se vuelve a armar y pide volver a identificarse.
        revalidatePath(ACCOUNT_PATH);
        return { errors: {} };
    }
  }
  revalidatePath(ACCOUNT_PATH);
  return { errors: {}, closed: result.closed };
}
