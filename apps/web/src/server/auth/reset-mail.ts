/**
 * Los correos de la recuperación de contraseña. El texto sale de las claves de idioma, en el
 * idioma de la persona, y va en texto plano: sin imágenes ni colores que mantener.
 */
import type { MailMessage } from "@mixto/platform";
import { createTranslator } from "next-intl";
import { pickLocale } from "@/i18n/locales";
import { loadMessages } from "@/i18n/messages";
import { PASSWORD_RESET_TTL_MS } from "./policy";

interface Recipient {
  to: string;
  name: string;
  /** Idioma de la cuenta o de su espacio. Sin ninguno, el primero de la lista de idiomas. */
  locale: string | null;
}

async function translator(locale: string | null) {
  const picked = pickLocale({ user: locale });
  const messages = await loadMessages(picked);
  return {
    t: createTranslator({ locale: picked, messages, namespace: "mail" }),
    app: messages.app.name,
  };
}

/** El correo con el enlace para elegir una contraseña nueva. */
export async function renderResetMail(
  mail: Recipient & { link: string },
  appUrl: string,
): Promise<MailMessage> {
  const { t, app } = await translator(mail.locale);
  const minutes = Math.round(PASSWORD_RESET_TTL_MS / 60_000);
  return {
    to: mail.to,
    fromName: app,
    subject: t("passwordReset.subject", { app }),
    text: t("passwordReset.body", { app, name: mail.name, link: mail.link, minutes, url: appUrl }),
  };
}

/**
 * El aviso de que la contraseña cambió, para que la persona se entere si no fue ella. `via` dice
 * por dónde: con un enlace (se cerraron todas las sesiones) o desde la pantalla de la cuenta (se
 * cerraron las demás).
 */
export async function renderPasswordChangedMail(
  mail: Recipient,
  appUrl: string,
  via: "link" | "account" = "link",
): Promise<MailMessage> {
  const { t, app } = await translator(mail.locale);
  const key = via === "account" ? "passwordChangedFromAccount" : "passwordChanged";
  return {
    to: mail.to,
    fromName: app,
    subject: t(`${key}.subject`, { app }),
    text: t(`${key}.body`, { app, name: mail.name, url: appUrl }),
  };
}
