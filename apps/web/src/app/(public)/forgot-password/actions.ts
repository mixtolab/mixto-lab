"use server";

import { createLogger } from "@mixto/core";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { clientAddress } from "@/server/auth/address";
import { requestPasswordReset } from "@/server/auth/password-reset";
import { renderResetMail } from "@/server/auth/reset-mail";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getMailer } from "@/server/mail";
import type { ForgotState } from "./types";

const emailSchema = z.string().trim().max(254).email();

/**
 * Pide el enlace para elegir otra contraseña. Responde lo mismo exista o no una cuenta con ese
 * correo, y tarda lo mismo: buscar la cuenta y mandar el correo ocurre después de responder.
 */
export async function requestPasswordResetAction(
  _previous: ForgotState,
  form: FormData,
): Promise<ForgotState> {
  const raw = form.get("email");
  const parsed = emailSchema.safeParse(typeof raw === "string" ? raw : "");
  if (!parsed.success) return { status: "invalid" };

  const config = getConfig();
  const mailer = getMailer();
  const result = await requestPasswordReset(
    {
      db: getDb(),
      logger: createLogger({ level: config.LOG_LEVEL }),
      appUrl: config.APP_URL,
      sendResetMail: mailer
        ? async (mail) => mailer.send(await renderResetMail(mail, config.APP_URL))
        : null,
    },
    { email: parsed.data, address: clientAddress(await headers(), config) },
  );
  if (result.status === "unavailable") return { status: "unavailable" };
  if (result.status === "blocked") {
    return { status: "blocked", minutes: Math.ceil(result.retryAfterSeconds / 60) };
  }
  after(result.deliver);
  return { status: "sent" };
}
